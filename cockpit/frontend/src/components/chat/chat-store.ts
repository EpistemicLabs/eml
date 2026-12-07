// One store per session (never a shared stream buffer): the folded chat state,
// the connection, and the events waiting for the next animation frame.
import { useSyncExternalStore } from 'react';

import type { SentFile } from './attachments';
import type { Restored } from './rewind';
import { EMPTY_CHAT, reduceChat, withoutRefused, type ChatEvent, type ChatState, type ToolServer, type ToolServerSignIn } from './chat-state';

export type Connection = 'connecting' | 'open' | 'closed' | 'superseded';

export interface ChatSnapshot {
  chat: ChatState;
  connection: Connection;
  /** A handoff is under way; the view switch stays blocked and this says why. */
  switching: string | null;
  /** The host refused or failed something outside the conversation. */
  problem: string | null;
  /** The session's terminal is in the middle of this, and this view waits for it. */
  terminalBusy: 'working' | 'waiting' | null;
  /** The session's tool servers as last asked for; null until then. */
  toolServers: ToolServer[] | null;
  toolServersError: string | null;
  /** Sign-ins under way, by server name. */
  toolServerSignIns: Record<string, ToolServerSignIn>;
  /** What the session may not use, as the host last said; null until it did. */
  limits: SessionLimits | null;
  /** Messages the host refused, or that never went out, taken back out of the chat in order; the box takes them once (takeRefused). */
  refused: Array<{ id: string; text: string }>;
  /** What a rewind gave back for the box; it takes it once (takeRestored). */
  restored: Restored | null;
}

/** A session's limits: tools it may not use, MCP servers it is held to, and whether the user can lift them here. */
export interface SessionLimits {
  deniedTools: string[];
  mcpServers: string[] | null;
  job: { id: string; name: string } | null;
  liftable: boolean;
}

interface SessionStore {
  snapshot: ChatSnapshot;
  epoch: number | null;
  seq: number;
  pending: Array<{ seq: number; event: ChatEvent }>;
  frame: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  listeners: Set<() => void>;
}

const NO_REFUSALS: Array<{ id: string; text: string }> = [];
const INITIAL: ChatSnapshot = { chat: EMPTY_CHAT, connection: 'connecting', switching: null, problem: null, terminalBusy: null, toolServers: null, toolServersError: null, toolServerSignIns: {}, limits: null, refused: NO_REFUSALS, restored: null };
// requestAnimationFrame stops in a hidden tab; the events must still arrive.
const HIDDEN_FLUSH_MS = 250;

const stores = new Map<string, SessionStore>();

function storeOf(sessionId: string): SessionStore {
  let store = stores.get(sessionId);
  if (!store) {
    store = { snapshot: INITIAL, epoch: null, seq: 0, pending: [], frame: null, timer: null, listeners: new Set() };
    stores.set(sessionId, store);
  }
  return store;
}

function publish(store: SessionStore, patch: Partial<ChatSnapshot>): void {
  store.snapshot = { ...store.snapshot, ...patch };
  store.listeners.forEach((listener) => listener());
}

function flush(store: SessionStore): void {
  if (store.frame !== null) cancelAnimationFrame(store.frame);
  if (store.timer !== null) clearTimeout(store.timer);
  store.frame = null;
  store.timer = null;
  if (store.pending.length === 0) return;
  let { chat } = store.snapshot;
  for (const { seq, event } of store.pending) chat = reduceChat(chat, event, seq);
  store.pending = [];
  publish(store, { chat });
}

export function receiveEvent(sessionId: string, seq: number, event: ChatEvent): void {
  const store = storeOf(sessionId);
  if (seq <= store.seq) return; // a replay overlapping what is already here
  store.seq = seq;
  store.pending.push({ seq, event });
  if (store.frame === null) {
    store.frame = requestAnimationFrame(() => flush(store));
    store.timer = setTimeout(() => flush(store), HIDDEN_FLUSH_MS);
  }
}

/** The host starts the numbers over: drop the view, the log follows. */
export function resetChat(sessionId: string, epoch: number): void {
  const store = storeOf(sessionId);
  flush(store);
  store.epoch = epoch;
  store.seq = 0;
  publish(store, { chat: EMPTY_CHAT, switching: null, problem: null });
}

/** A message goes on screen when it is sent; the host's copy under the same id takes its place. */
export function showSentMessage(sessionId: string, id: string, text: string, files: SentFile[] = []): void {
  const store = storeOf(sessionId);
  flush(store);
  // Where a file is, the host's copy brings.
  const shown = files.length > 0 ? { files: files.map(({ name, size }) => ({ name, size, path: null })) } : {};
  let chat = reduceChat(store.snapshot.chat, { kind: 'user_message', id, text, queued: store.snapshot.chat.activity !== 'idle', ...shown }, store.seq);
  if (chat.process !== 'ready') chat = reduceChat(chat, { kind: 'process', state: 'starting' }, store.seq);
  publish(store, { chat });
}

/** The host refused a message shown as sent, or it never went out: it leaves the chat, and its text is kept for the box. */
export function refuseSentMessage(sessionId: string, id: string): void {
  const store = storeOf(sessionId);
  flush(store);
  const taken = withoutRefused(store.snapshot.chat, id);
  if (taken) publish(store, { chat: taken.state, refused: [...store.snapshot.refused, { id, text: taken.text }] });
}

/** The session's refused messages, handed over once: whoever takes them decides, and they are gone from here. */
export function takeRefused(sessionId: string): Array<{ id: string; text: string }> {
  const store = storeOf(sessionId);
  const { refused } = store.snapshot;
  if (refused.length > 0) publish(store, { refused: NO_REFUSALS });
  return refused;
}

/** A rewind gave a message back: the session's box takes it. */
export function restoreToBox(sessionId: string, restored: Restored): void {
  publish(storeOf(sessionId), { restored });
}

/** What a rewind gave back, handed over once. */
export function takeRestored(sessionId: string): Restored | null {
  const store = storeOf(sessionId);
  const { restored } = store.snapshot;
  if (restored) publish(store, { restored: null });
  return restored;
}

export function setConnection(sessionId: string, connection: Connection): void {
  const store = storeOf(sessionId);
  flush(store);
  publish(store, { connection, ...(connection === 'open' ? {} : { switching: null }) });
}

export function setTerminalBusy(sessionId: string, terminalBusy: 'working' | 'waiting' | null): void {
  publish(storeOf(sessionId), { terminalBusy });
}

export function setSwitching(sessionId: string, switching: string | null): void {
  publish(storeOf(sessionId), { switching });
}

export function setLimits(sessionId: string, limits: SessionLimits): void {
  publish(storeOf(sessionId), { limits });
}

export function setToolServers(sessionId: string, toolServers: ToolServer[], toolServersError: string | null): void {
  const store = storeOf(sessionId);
  // A server that no longer wants a sign-in has had it.
  const signIns = Object.fromEntries(Object.entries(store.snapshot.toolServerSignIns)
    .filter(([name]) => toolServers.some((server) => server.name === name && server.status === 'needs-auth')));
  publish(store, { toolServers, toolServersError, toolServerSignIns: signIns });
}

export function setToolServerSignIn(sessionId: string, name: string, signIn: ToolServerSignIn): void {
  const store = storeOf(sessionId);
  publish(store, { toolServerSignIns: { ...store.snapshot.toolServerSignIns, [name]: signIn } });
}

export function setProblem(sessionId: string, problem: string | null): void {
  publish(storeOf(sessionId), { problem, switching: null });
}

/** Where a reconnect picks up. */
export function resumePoint(sessionId: string): { epoch: number | null; after: number } {
  const store = storeOf(sessionId);
  return { epoch: store.epoch, after: store.seq };
}

export function useChatSession(sessionId: string): ChatSnapshot {
  const store = storeOf(sessionId);
  return useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    () => store.snapshot,
  );
}

/** Why this session's view can't be switched right now; null when it can. */
export function useSwitchBlocked(sessionId: string | null): string | null {
  const store = sessionId ? stores.get(sessionId) ?? null : null;
  return useSyncExternalStore(
    (listener) => {
      store?.listeners.add(listener);
      return () => store?.listeners.delete(listener);
    },
    () => store?.snapshot.switching ?? null,
  );
}

// ── Drafts ───────────────────────────────────────────────────────────
const DRAFT_PREFIX = 'cockpit-chat-draft:';

export function readDraft(sessionId: string): string {
  try {
    return localStorage.getItem(DRAFT_PREFIX + sessionId) ?? '';
  } catch {
    return '';
  }
}

export function writeDraft(sessionId: string, text: string): void {
  try {
    if (text) localStorage.setItem(DRAFT_PREFIX + sessionId, text);
    else localStorage.removeItem(DRAFT_PREFIX + sessionId);
  } catch { /* drafts are a convenience */ }
}
