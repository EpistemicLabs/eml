// The brain spaces this cockpit works with (host: brain-space.ts, GET
// /api/spaces). The ACTIVE space lives in the pane store with the desks (a
// desk belongs to a space); this store holds the list — names, which one is
// main, which are shared — and the actions: switch, create (a local brain, a
// shared brain, a join by invite link), rename, move to another agent, remove. Same module-store +
// useSyncExternalStore pattern as the other stores.
import { useSyncExternalStore } from 'react';
import * as paneStore from './usePaneStore';
import type { SpaceUse } from '@/lib/subscriptions';
import { errorText, removeSpace as removeOnHost } from '@/lib/team';

/** What a space's sessions start with and may do (host domain/space-run.ts). */
export interface SpaceRun {
  start: 'claude' | 'codex' | 'qwen';
  ask: boolean;
  chrome: boolean;
  codex: { sandboxNetwork: boolean; reasoningEffort: string };
}

/** A change of a part of it (PATCH /api/spaces/<id> { run }). */
export type SpaceRunChange = Partial<Omit<SpaceRun, 'codex'>> & { codex?: Partial<SpaceRun['codex']> };

/** What a space without its own has (the host's defaults). */
export const DEFAULT_SPACE_RUN: SpaceRun = { start: 'claude', ask: true, chrome: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' } };

const CLIS = ['claude', 'codex', 'qwen'] as const;

/** The host's run of a space as read, a part missing or wrong taking its default. */
function spaceRunOf(value: unknown): SpaceRun {
  const run = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof SpaceRun, unknown>>;
  const codex = (run.codex && typeof run.codex === 'object' ? run.codex : {}) as Partial<Record<'sandboxNetwork' | 'reasoningEffort', unknown>>;
  return {
    start: CLIS.find((cli) => cli === run.start) ?? DEFAULT_SPACE_RUN.start,
    ask: typeof run.ask === 'boolean' ? run.ask : DEFAULT_SPACE_RUN.ask,
    chrome: typeof run.chrome === 'boolean' ? run.chrome : DEFAULT_SPACE_RUN.chrome,
    codex: {
      sandboxNetwork: typeof codex.sandboxNetwork === 'boolean' ? codex.sandboxNetwork : DEFAULT_SPACE_RUN.codex.sandboxNetwork,
      reasoningEffort: typeof codex.reasoningEffort === 'string' ? codex.reasoningEffort : DEFAULT_SPACE_RUN.codex.reasoningEffort,
    },
  };
}

export interface SpaceInfo {
  id: string;
  name: string;
  main: boolean;
  /** The agent bound to this space (its sessions run as it), null while none is bound. */
  agent: string | null;
  /** Why none is bound: the agent upgrade's reason, its report folder, and what it waits for. */
  upgrade: { reason: string; report: string | null; needs?: 'handle' } | null;
  /** v0.21: a shared brain; null when the host could not ask the brain server. */
  shared: boolean | null;
  /** The name its sessions go by: its agent's, null while none is bound. Never the space's own name. */
  agentName?: string | null;
  use?: SpaceUse;
  /** What tells it apart: a name from the palette (lib/space-color.ts). */
  color?: string;
  /** Why it starts no session at all (no agent with a runtime of its own); absent or null when it can. */
  problem?: string | null;
  /**
   * Per agent CLI whether Claude in Chrome and the claude.ai connectors can work on what it runs on now (host:
   * chromeWorksOn): not on a setup-token or an API. Missing from an older host.
   */
  chrome?: Record<'claude' | 'codex' | 'qwen', boolean>;
  /** What its sessions start with and may do; the defaults where the host says none. */
  run?: SpaceRun;
}

/** Whether a space's sessions can start at all: its agent has a runtime of its own (no problem). */
export const spaceRuns = (space: Pick<SpaceInfo, 'problem'>): boolean => !space.problem;

const spaceChrome = (value: unknown): SpaceInfo['chrome'] => {
  const chrome = value as Partial<Record<'claude' | 'codex' | 'qwen', unknown>> | null | undefined;
  return chrome && typeof chrome === 'object' && typeof chrome.claude === 'boolean'
    ? { claude: chrome.claude, codex: chrome.codex === true, qwen: chrome.qwen === true }
    : undefined;
};

let spaces: SpaceInfo[] = [];
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

const notify = () => { for (const listener of listeners) listener(); };

export function getSpaces(): SpaceInfo[] {
  return spaces;
}

/** The pane store's key for a space: null for main. */
export const paneSpaceKey = (space: SpaceInfo): string | null => (space.main ? null : space.id);

export async function loadSpaces(): Promise<SpaceInfo[]> {
  try {
    const res = await fetch('/api/spaces');
    if (!res.ok) return spaces;
    const body = (await res.json()) as { spaces?: Array<Partial<SpaceInfo>> };
    spaces = (body.spaces ?? [])
      .filter((s): s is SpaceInfo & Partial<SpaceInfo> => typeof s.id === 'string' && typeof s.name === 'string')
      .map((s) => ({
        id: s.id, name: s.name, main: s.main === true,
        agent: typeof s.agent === 'string' ? s.agent : null,
        upgrade: s.upgrade && typeof s.upgrade === 'object' ? s.upgrade : null,
        shared: typeof s.shared === 'boolean' ? s.shared : null,
        agentName: typeof s.agentName === 'string' ? s.agentName : null,
        ...(s.use ? { use: s.use } : {}),
        ...(typeof s.color === 'string' ? { color: s.color } : {}),
        ...(typeof s.problem === 'string' ? { problem: s.problem } : {}),
        ...(spaceChrome(s.chrome) ? { chrome: spaceChrome(s.chrome) } : {}),
        run: spaceRunOf(s.run),
      }));
    // A persisted active space the host no longer knows → back to main.
    const active = paneStore.getActiveSpaceId();
    if (active && !spaces.some((s) => s.id === active)) paneStore.activateSpace(null);
    notify();
  } catch { /* host unreachable — the list stays */ }
  return spaces;
}

/** Fired on window after the active space changed (AppContent); data hooks refetch on it. */
export const SPACE_CHANGED_EVENT = 'cockpit-space-changed';

/** Show a space (its desks). The data refresh follows the active space in AppContent. */
export function switchSpace(space: SpaceInfo): void {
  paneStore.activateSpace(paneSpaceKey(space));
}

async function postSpace(payload: Record<string, unknown>, fallback: (status: number) => string): Promise<{ space: SpaceInfo } | { error: string }> {
  const res = await fetch('/api/spaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = (await res.json().catch(() => ({}))) as { space?: SpaceInfo };
  if (!res.ok || !body.space) return { error: errorText(body, fallback(res.status)) };
  await loadSpaces();
  return { space: body.space };
}

/** Who works in a new space: an agent the home has, or a new one made with it (its name); else the main space's agent. */
export type SpaceAgentPick = { agent?: string; newAgent?: { name: string } };

/** Its sessions run on its agent's subscriptions. */
export function createSpace(name: string, options: SpaceAgentPick = {}): Promise<{ space: SpaceInfo } | { error: string }> {
  const { agent, newAgent } = options;
  return postSpace(
    { name, ...(agent ? { agent } : {}), ...(newAgent ? { newAgent } : {}) },
    (status) => `Could not create the space (${status}).`,
  );
}

/**
 * Move a space to another agent (PATCH /api/spaces/:id { agent }); its chats move along. Refused while sessions run
 * in it (code SESSIONS_RUNNING).
 */
export async function moveSpaceToAgent(space: SpaceInfo, agent: string): Promise<{ space: SpaceInfo } | { error: string; code: string | null }> {
  try {
    const res = await fetch(`/api/spaces/${encodeURIComponent(space.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent }),
    });
    const body = (await res.json().catch(() => ({}))) as { space?: SpaceInfo; error?: { code?: string } };
    if (!res.ok || !body.space) return { error: errorText(body, `Could not move the space (${res.status}).`), code: body.error?.code ?? null };
    await loadSpaces();
    return { space: body.space };
  } catch {
    return { error: 'The cockpit host is not reachable.', code: null };
  }
}

/** v0.21: a new shared brain on the relay, through the EML account's grant (host team-space.ts). */
export function createSharedSpace(name: string): Promise<{ space: SpaceInfo } | { error: string }> {
  return postSpace({ name, shared: {} }, (status) => `Could not create the shared space (${status}).`);
}

/**
 * v0.21: join a shared brain with its invite link. A link for a brain this
 * cockpit has already (a new link after a join that stopped) goes to that
 * space; the name is then the space's own.
 */
export function joinSharedSpace(name: string, link: string): Promise<{ space: SpaceInfo } | { error: string }> {
  return postSpace({ name, join: { link } }, (status) => `Could not join the shared space (${status}).`);
}

/** Remove a shared space that never came to life, or a local one with its name typed (host DELETE /api/spaces/:id). */
export async function removeSpace(space: SpaceInfo, confirm?: string): Promise<{ removed: true } | { error: string }> {
  const answer = await removeOnHost(space.id, confirm);
  if (answer.status !== 204) return { error: errorText(answer.body, `Could not remove the space (${answer.status}).`) };
  if (paneStore.getActiveSpaceId() === space.id) paneStore.activateSpace(null);
  await loadSpaces();
  return { removed: true };
}

/** Change what a space's sessions start with and may do, a part at a time; a running session keeps its own. */
export async function setSpaceRun(space: SpaceInfo, run: SpaceRunChange): Promise<{ ok: true } | { error: string }> {
  let res: Response;
  try {
    res = await fetch(`/api/spaces/${encodeURIComponent(space.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ run }),
    });
  } catch {
    return { error: 'Could not change the space: the cockpit is not reachable.' };
  }
  const body = (await res.json().catch(() => ({}))) as { space?: SpaceInfo };
  if (!res.ok || !body.space) return { error: errorText(body, `Could not change the space (${res.status}).`) };
  await loadSpaces();
  return { ok: true };
}

/** Rename a space (display name; the brain keeps its name). */
export async function renameSpace(space: SpaceInfo, name: string): Promise<{ space: SpaceInfo } | { error: string }> {
  const res = await fetch(`/api/spaces/${encodeURIComponent(space.id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  const body = (await res.json().catch(() => ({}))) as { space?: SpaceInfo };
  if (!res.ok || !body.space) return { error: errorText(body, `Could not rename the space (${res.status}).`) };
  await loadSpaces();
  return { space: body.space };
}

/**
 * Put the spaces in a new order (dragged in the header). The list takes it at
 * once; the host keeps it in the cockpit config (PUT /api/spaces/order), and
 * a refusal brings back the host's order.
 */
export async function reorderSpaces(ids: string[]): Promise<void> {
  const rank = new Map(ids.map((id, index) => [id, index]));
  spaces = [...spaces].sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length));
  notify();
  try {
    const res = await fetch('/api/spaces/order', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) await loadSpaces();
  } catch {
    await loadSpaces();
  }
}

// The sidebar's All view: every space's sessions in one list. Only the sidebar
// changes; the cockpit stays in its active space. Per browser, on by default.
const ALL_VIEW_KEY = 'cockpit-sidebar-all';

function readAllView(): boolean {
  try { return window.localStorage.getItem(ALL_VIEW_KEY) !== '0'; } catch { return true; }
}

let allView: boolean | null = null;
const getAllView = (): boolean => (allView ??= readAllView());

export function setAllView(on: boolean): void {
  allView = on;
  try { window.localStorage.setItem(ALL_VIEW_KEY, on ? '1' : '0'); } catch { /* the in-memory state still applies */ }
  notify();
}

/** Whether the sidebar shows the All view; with a single space there is nothing to combine. */
export function useAllView(): boolean {
  const on = useSyncExternalStore(subscribe, getAllView);
  const list = useSpaces();
  return on && list.length > 1;
}

export function useSpaces(): SpaceInfo[] {
  return useSyncExternalStore(subscribe, getSpaces);
}

/** The active space's info (main while the list has not loaded). */
export function useActiveSpace(): SpaceInfo | null {
  const key = paneStore.useActiveSpaceId();
  const list = useSpaces();
  return (key ? list.find((s) => s.id === key) : list.find((s) => s.main)) ?? null;
}
