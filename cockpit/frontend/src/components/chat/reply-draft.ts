// The reply being collected in a session: answers to the agent's questions, comments on passages and requests to explain
// them, the open comment editor, and whether the tray is folded. One store per session, kept in localStorage like the
// composer's draft.
import { useSyncExternalStore } from 'react';

import type { AnswerKind, OpenQuestion, ReplyLine } from './reply-format';

/** A collected answer, with where its passage is: the message, the block in it and the passage's offset in the block. */
export interface ReplyItem extends ReplyLine { id: string; messageId: string; block: number; offset: number }

/** The comment editor open on a passage; itemId names the item it changes, null for a new one. */
export interface Editing { messageId: string; block: number; offset: number; quote: string; question: number | null; itemId: string | null; text: string }

export interface ReplyDraft {
  items: ReplyItem[];
  editing: Editing | null;
  folded: boolean;
  /** Text typed into an editor that was closed without saving, by passage, offered again when it reopens there. */
  drafts: Record<string, string>;
}

/** Where a passage is, and the question it is (null for any other passage). */
export interface Passage { messageId: string; block: number; offset: number; quote: string; question: number | null }

export type ReplyAction =
  // text: the label of the option picked (kind option).
  | { type: 'answer'; messageId: string; block: number; offset?: number; quote: string; question: number; kind: Exclude<AnswerKind, 'comment' | 'explain'>; text?: string }
  // Explain the passage: an item of its own beside any comment on it, on no question.
  | { type: 'explain'; messageId: string; block: number; offset: number; quote: string }
  | { type: 'startEdit'; at: Passage; itemId?: string | null }
  | { type: 'typeEdit'; text: string }
  | { type: 'saveEdit' }
  | { type: 'cancelEdit' }
  | { type: 'remove'; id: string }
  | { type: 'fold' }
  | { type: 'clear' };

export const EMPTY_REPLY: ReplyDraft = { items: [], editing: null, folded: false, drafts: {} };

/** A passage's key, which is also its item's id: a question by its number (one answer each), any other passage by place. */
function keyOf(at: { messageId: string; block: number; offset: number; question: number | null }): string {
  return at.question === null ? `${at.messageId}/${at.block}/${at.offset}` : `${at.messageId}/q${at.question}`;
}

/** A short hash of a text, the same on every load: djb2, in base 36. */
function hashOf(text: string): string {
  let hash = 5381;
  for (let at = 0; at < text.length; at++) hash = ((hash * 33) ^ text.charCodeAt(at)) >>> 0;
  return hash.toString(36);
}

/**
 * An Explain's id: its passage's place and words, so a selection at a block's start and the whole block are two items,
 * and never the id of a comment on the same passage.
 */
export function explainId(at: { messageId: string; block: number; offset: number; quote: string }): string {
  return `${keyOf({ ...at, question: null })}/explain/${hashOf(at.quote)}`;
}

function withoutKey(drafts: Record<string, string>, key: string): Record<string, string> {
  if (!(key in drafts)) return drafts;
  const rest = { ...drafts };
  delete rest[key];
  return rest;
}

/** The items with this one in place of any item it answers again. */
function put(items: ReplyItem[], item: ReplyItem, replaces: string | null = null): ReplyItem[] {
  return [...items.filter((one) => one.id !== item.id && one.id !== replaces), item];
}

export function reduceReply(draft: ReplyDraft, action: ReplyAction): ReplyDraft {
  switch (action.type) {
    case 'answer': {
      const { messageId, block, offset = 0, quote, question, kind } = action;
      const at = { messageId, block, offset, quote, question };
      return { ...draft, items: put(draft.items, { id: keyOf(at), ...at, kind, text: kind === 'option' ? action.text ?? '' : '' }) };
    }
    case 'explain': {
      const { messageId, block, offset, quote } = action;
      const at = { messageId, block, offset, quote, question: null };
      // Added again on the same passage, it changes nothing.
      const id = explainId(at);
      if (draft.items.some((one) => one.id === id)) return draft;
      return { ...draft, items: put(draft.items, { id, ...at, kind: 'explain', text: '' }) };
    }
    case 'startEdit': {
      const key = keyOf(action.at);
      const itemId = action.itemId ?? (draft.items.some((one) => one.id === key) ? key : null);
      const saved = draft.items.find((one) => one.id === itemId && one.kind === 'comment')?.text ?? '';
      return { ...draft, editing: { ...action.at, itemId, text: draft.drafts[key] ?? saved } };
    }
    case 'typeEdit':
      return draft.editing ? { ...draft, editing: { ...draft.editing, text: action.text } } : draft;
    case 'saveEdit': {
      const { editing } = draft;
      const text = editing?.text.trim() ?? '';
      if (!editing || !text) return draft;
      const { messageId, block, offset, quote, question } = editing;
      const id = keyOf(editing);
      const item: ReplyItem = { id, messageId, block, offset, quote, question, kind: 'comment', text };
      return { ...draft, items: put(draft.items, item, editing.itemId), editing: null, drafts: withoutKey(draft.drafts, id) };
    }
    case 'cancelEdit': {
      const { editing } = draft;
      if (!editing) return draft;
      const key = keyOf(editing);
      const drafts = editing.text.trim() ? { ...draft.drafts, [key]: editing.text } : withoutKey(draft.drafts, key);
      return { ...draft, editing: null, drafts };
    }
    case 'remove':
      return { ...draft, items: draft.items.filter((one) => one.id !== action.id) };
    case 'fold':
      return { ...draft, folded: !draft.folded };
    case 'clear':
      return { ...EMPTY_REPLY, folded: draft.folded };
  }
}

/** The items in the order of the conversation: by message, block and offset; items on messages not shown go last. */
export function orderedItems(items: ReplyItem[], messageOrder: string[]): ReplyItem[] {
  const rank = new Map(messageOrder.map((id, index) => [id, index]));
  const place = (item: ReplyItem) => rank.get(item.messageId) ?? messageOrder.length;
  return [...items].sort((a, b) => place(a) - place(b) || (rank.has(a.messageId) ? a.block - b.block || a.offset - b.offset : 0));
}

/** The latest message, in the conversation's order, whose questions the reply answers; null when it answers none. */
export function answeredMessage(items: ReplyItem[], messageOrder: string[]): string | null {
  return orderedItems(items, messageOrder).filter((item) => item.question !== null).at(-1)?.messageId ?? null;
}

/** The waiting message's questions the reply has no answer for yet. */
export function openQuestions(waiting: OpenQuestion[], items: ReplyItem[], messageId: string): OpenQuestion[] {
  const answered = new Set(items.filter((item) => item.messageId === messageId && item.question !== null).map((item) => item.question));
  return waiting.filter((question) => !answered.has(question.n));
}

/** The tray's head in two parts, so the open count can stand out; a part that would say zero is left out. */
export function trayHead(count: number, open: number): { count: string; open: string | null } {
  return {
    count: count > 0 ? `${count} in your reply` : '',
    open: open > 0 ? `${open} question${open === 1 ? '' : 's'} open` : null,
  };
}

// ── Storage ──────────────────────────────────────────────────────────
const REPLY_PREFIX = 'cockpit-chat-reply:';
const KINDS: ReadonlySet<unknown> = new Set<AnswerKind>(['yes', 'no', 'decide', 'ignore', 'option', 'comment', 'explain']);

type Loose = Record<string, unknown>;
const isObject = (value: unknown): value is Loose => typeof value === 'object' && value !== null && !Array.isArray(value);
const isPlace = (value: Loose): boolean =>
  typeof value.messageId === 'string' && typeof value.block === 'number' && typeof value.offset === 'number'
  && typeof value.quote === 'string' && (value.question === null || typeof value.question === 'number');

function isItem(value: unknown): value is ReplyItem {
  return isObject(value) && typeof value.id === 'string' && isPlace(value) && KINDS.has(value.kind) && typeof value.text === 'string';
}

function isEditing(value: unknown): value is Editing {
  return isObject(value) && isPlace(value) && (value.itemId === null || typeof value.itemId === 'string') && typeof value.text === 'string';
}

/**
 * The session's stored reply; whatever in it is not a valid part reads as empty. A comment box left open reads as
 * closed, what was typed in it kept for its passage like a box closed with Esc: a page that loads opens no box.
 */
export function readReply(sessionId: string): ReplyDraft {
  let stored: unknown;
  try {
    stored = JSON.parse(localStorage.getItem(REPLY_PREFIX + sessionId) ?? 'null');
  } catch {
    return EMPTY_REPLY;
  }
  if (!isObject(stored)) return EMPTY_REPLY;
  const drafts = isObject(stored.drafts) ? stored.drafts : {};
  const read: ReplyDraft = {
    items: Array.isArray(stored.items) ? stored.items.filter(isItem) : [],
    editing: isEditing(stored.editing) ? stored.editing : null,
    folded: stored.folded === true,
    drafts: Object.fromEntries(Object.entries(drafts).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
  };
  return reduceReply(read, { type: 'cancelEdit' });
}

function writeReply(sessionId: string, draft: ReplyDraft): void {
  const empty = draft.items.length === 0 && !draft.editing && !draft.folded && Object.keys(draft.drafts).length === 0;
  try {
    if (empty) localStorage.removeItem(REPLY_PREFIX + sessionId);
    else localStorage.setItem(REPLY_PREFIX + sessionId, JSON.stringify(draft));
  } catch { /* a collected reply is a convenience, like the composer's draft */ }
}

interface ReplyStore { draft: ReplyDraft; listeners: Set<() => void>; opened: boolean }

const stores = new Map<string, ReplyStore>();

function storeOf(sessionId: string): ReplyStore {
  let store = stores.get(sessionId);
  if (!store) {
    store = { draft: readReply(sessionId), listeners: new Set(), opened: false };
    stores.set(sessionId, store);
  }
  return store;
}

/**
 * Whether a comment box opened since the last call: the box takes the focus once, when it is opened, and never when it
 * only shows again (its pane opened again, its message rendered anew).
 */
export function takeEditorFocus(sessionId: string): boolean {
  const store = storeOf(sessionId);
  const opened = store.opened;
  store.opened = false;
  return opened;
}

export function dispatchReply(sessionId: string, action: ReplyAction): void {
  const store = storeOf(sessionId);
  if (action.type === 'startEdit') store.opened = true;
  const next = reduceReply(store.draft, action);
  if (next === store.draft) return;
  store.draft = next;
  writeReply(sessionId, next);
  store.listeners.forEach((listener) => listener());
}

export function useReplyDraft(sessionId: string): ReplyDraft {
  const store = storeOf(sessionId);
  return useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    () => store.draft,
  );
}
