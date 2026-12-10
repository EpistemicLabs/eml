// The task board (Inbox · Now · Plan): the host's read model (cockpit/host/src/application/task-board.ts),
// the commands it takes, and the pure helpers the views share. Whose turn a task is comes from the
// host; the page never works it out again, so every count agrees.
import { autonomyLabel } from '@/lib/autonomy';
import { useEffect } from 'react';
import { keepPreviousData, type QueryClient, type QueryKey, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { runLabel, type RunOutcome, type RunTone } from '@/lib/job-run-label';
import { age, DAY_MS } from '@/lib/time';
import { clock, dayNumber, formatInZone, userTimeZone, wallClock, zonedTime } from '@/lib/time-zone';
import { LEFT_OUT_NOTE, NO_ROOM_NOTE, WAITS_FOR_SESSION_NOTE, placeShort, placeText, type LinePlace } from '@/lib/waiting-line';
import type { Hue } from '@/shared/view/ui/hue';
import type { RunningCommand } from '@/stores/useTurnStateStore';

export type Turn = 'needs_you' | 'review' | 'agent_working' | 'agent_scheduled' | 'waiting_on_others' | 'parked' | 'done';
/** Host domain/task-turn.ts TurnGroup. Under Waiting on others: steps, depends, mission; under Agent scheduled: routine, at_time, runner, blocked, mission (a task with you whose chat is closed, until its wake-up). */
export type TurnGroup = 'asked' | 'failed' | 'own' | 'nobody' | 'steps' | 'depends' | 'mission' | 'routine' | 'at_time' | 'runner' | 'blocked' | 'stale';
/**
 * The viewer's turn that nobody asked for (host domain/task-turn.ts placeOf): not started, with you (its chat is open),
 * idle (its chats are closed), autonomous but not running, or nobody can move it as it stands.
 */
export type Place = 'not_started' | 'with_you' | 'idle' | 'not_running' | 'nobody';
export type NobodyReason = 'stopped' | 'no_owner' | 'no_project' | 'step_dropped';
export type CoverageGroup = 'ask' | 'review' | 'due' | 'high' | 'idle' | 'nofollow' | 'stopped' | 'owner' | 'mine';
export type Coverage =
  | { ok: true; how: 'working' | 'at_time' | 'checks_back' | 'runner' | 'parked' | 'steps'; at?: string }
  | { ok: false; group: CoverageGroup; reason?: NobodyReason };

/**
 * Whose move a task waits on (host domain/task-turn.ts WaitingOn). Kinds: question, go, review, stopped, do (a step the
 * person takes themselves, "Your move") and outside. `due`: when the step is due, a date (YYYY-MM-DD) or an instant.
 */
export interface WaitingOn { who: string; kind?: string; why?: string; since?: string; session_id?: string; due?: string }

/**
 * Someone else has the next move (kind outside), but the wait names the person keeping an eye on it: the owner (the
 * task-state migration's blockers) or the viewer. Then the texts say its why, which names the outsider, instead of who.
 *
 * The who of an outside wait has two meanings (host domain/task-turn.ts isViewersMove): that keeper, on older waits,
 * or the name or handle of the one being waited on, on waits an end_turn call wrote (someone outside the space,
 * another member or agent). Those are not kept: the texts name their who, "waiting on <who>".
 */
const keptOutside = (w: WaitingOn | undefined, keeper: Array<string | undefined>): boolean => w?.kind === 'outside' && keeper.includes(w.who);

/** A text as the start of a sentence: its first letter capital, no full stop at the end. */
const sentence = (text: string) => (text.charAt(0).toUpperCase() + text.slice(1)).replace(/\.$/, '');

/** What a task waits on, in words: an outside wait its owner keeps an eye on says its why, else "waiting on <who>". */
function waitText(task: Pick<BoardTask, 'waitingOn' | 'owner'>, fallback = 'someone'): string {
  const w = task.waitingOn;
  if (keptOutside(w, [task.owner])) return w?.why?.replace(/\.$/, '') || 'waiting on someone outside';
  return `waiting on ${w?.who ?? fallback}`;
}

/**
 * One open step of a main task and what covers it (host domain/step-cover.ts StepCover): an agent works on it, it
 * checks back at a time, the runner starts it, it waits on someone, its wait is parked, the owner has a row on it, or
 * it waits on steps of its own. `how` null: nothing covers it, or it stalled.
 */
export interface StepCover {
  id: string;
  name: string;
  how: 'working' | 'checks_back' | 'runner' | 'waits' | 'parked' | 'asked' | 'steps' | null;
  at?: string;
  who?: string;
}

/** Where a step another task waits for stands (host StepState). */
export interface StepState { turn: Turn | null; group?: TurnGroup; reason?: NobodyReason; owner?: string; agent?: string; mode?: TaskMode; waitingOn?: WaitingOn }

/** Why the runner does not start a planned autonomous task: the runner's own check (host domain/runner-gate.ts). */
export type RunnerBlock =
  | { kind: 'parked' }
  | { kind: 'waiting'; who: string }
  | { kind: 'scheduled' }
  | { kind: 'held' }
  | { kind: 'busy' }
  | { kind: 'depends'; stepId: string; title: string | null; status: string | null; more: number; step?: StepState }
  | { kind: 'cap'; running: number; max: number; standalone: boolean }
  | { kind: 'no_project'; scope: string }
  | { kind: 'other_member'; owner: string | null };

export interface BoardTask {
  id: string;
  spaceId: string;
  spaceName: string;
  project: string | null;
  title: string;
  /** The name a person reads (display_title); missing until the agent gave one, or from an older host. */
  displayTitle?: string;
  /** Where it stands: the first sentence of its newest handoff's Result (with its Next), else of its newest note. */
  statusLine?: StatusLine;
  /** An open task's latest result: what its last turn left. Missing when it has none, or from an older host. */
  latest?: { text: string; at: string };
  /** How many steps below it its agent reads with its next message; missing for none. */
  reads?: number;
  status: string;
  /** Its owner, a person: always set by the host. */
  owner?: string;
  /** The agent that works on it, one of its owner's agents; missing when none is known yet. */
  agent?: string;
  /** autonomous: its agent works on it on its own (the runner starts it, it stops at the checkpoint); with_you: with its owner. */
  mode?: TaskMode;
  /** Where an autonomous agent stops for its owner: before · after · none. */
  checkpoint?: string;
  /** The agent CLI the task's runs use (claude · codex · qwen); missing: the cockpit's default. */
  provider?: string;
  priority?: string;
  due?: string;
  parentId: string | null;
  /** The task it was spun off from; missing from an older host. */
  originId?: string | null;
  /** How it hangs in its tree: a sub-task, spun off, or a root. */
  rel?: 'sub' | 'spun' | null;
  waitingOn?: WaitingOn;
  /** Its waits on someone outside, by id: what its owner can remove. Missing when none, or from an older host. */
  outsideWaits?: Array<{ id: string; who: string; why?: string; since?: string }>;
  updatedAt: string | null;
  turn: Turn | null;
  /** Its place when it is the viewer's turn without an ask (host domain/task-turn.ts placeOf); missing from an older host. */
  place?: Place;
  /** Planned, with one of its open steps started: in progress all the same. Missing from an older host. */
  stepStarted?: true;
  group?: TurnGroup;
  reason?: NobodyReason;
  /** A planned autonomous task the runner does not start: why. Missing when it is next in line, or from an older host. */
  runner?: RunnerBlock;
  coverage: Coverage;
  urgency: number;
  important: boolean;
  sessionIds: string[];
  working: boolean;
  /** Its next run, worked out by the host. A time in the past is a run that is due and has not started yet (isDue). */
  nextRunAt: string | null;
  /** The next of its repeating times alone, when it also has a wake-up (nextRunAt is the earlier). Missing otherwise, or from an older host. */
  nextTimeAt?: string;
  /** It waits for a free place in the cockpit's waiting line. Missing when it does not, or from an older host. */
  line?: LinePlace;
  /**
   * It has a schedule (the host decides: the task holds one, also a paused one, or one another member's cockpit
   * fires). Not the same as a next run: a paused schedule has none.
   */
  hasSchedule: boolean;
  /** New channel addresses of the task wait for the user's OK on this cockpit; given in the panel's Schedule section. */
  needsOk?: boolean;
  /**
   * The task's own open session (host domain/own-session.ts): Switch to with you opens it, and Switch to autonomous continues it when
   * `continues` (else, or with Start fresh, a new session starts). Missing when it has none, or from an older host.
   */
  ownSession?: { sessionId: string; continues: boolean; why?: 'terminal' | 'long_context' };
  /** What has to be true for it to be done; missing when it has none. */
  goal?: string;
  /** Its schedule (repeating times, a wake-up, paused or not); only on an open task that has one. */
  schedule?: TaskSchedule;
  /** Its open runs, on this cockpit and the other members'; missing when none, or from an older host. */
  runs?: BoardRun[];
  /** Its ended sessions, newest first (at most ten), on every member's cockpit; missing when none. */
  earlierRuns?: EarlierRun[];
  pending?: { opId: string; kind: string; undoUntil: string };
  /** Reopened on the board: decisions and notes that closed with it and come back only through the chat. */
  reopenedWith?: ReopenItem[];
  /** Background commands its sessions here still run, oldest first; missing when none, or from an older host. */
  commands?: RunningCommand[];
  /** Only on a closed task (from Board.closed): when it closed, how it ended, and why Reopen would be refused. */
  closedAt?: string | null;
  outcome?: string;
  stage?: string;
  blocked?: 'superseded' | 'parent_closed';
  /** A replaced task: the task that replaced it, where its work and its sessions go on. */
  replacedBy?: string;
  /**
   * Its open steps, covered first, and whether every one is covered: then it waits on them (group steps). While any is
   * open, the review's main button (Approve / Close task) is not offered. Missing when it has none, or from an older host.
   */
  steps?: { open: StepCover[]; covered: boolean };
  /** Its wait is a review the host holds back until the last step closes: nobody's move yet. Missing from an older host. */
  heldReview?: boolean;
}

/** A decision or note that closed with a task (host task-commands ReopenItem). */
export interface ReopenItem { id: string; type: string; title: string | null }

/** A closed task (resolved, dropped or replaced) the panel can reopen and ⌘K finds (host Board.closed). */
export interface ClosedTask {
  id: string;
  spaceId: string;
  spaceName: string;
  project: string | null;
  title: string;
  displayTitle?: string;
  status: string;
  closedAt: string | null;
  outcome?: string;
  owner?: string;
  agent?: string;
  mode?: TaskMode;
  checkpoint?: string;
  stage?: string;
  parentId: string | null;
  originId: string | null;
  sessionIds: string[];
  blocked?: 'superseded' | 'parent_closed';
  /** A replaced task: the task that replaced it, where its work and its sessions go on. */
  replacedBy?: string;
  pending?: { opId: string; kind: string; undoUntil: string };
}

export const CLOSED_STATUSES: ReadonlySet<string> = new Set(['resolved', 'invalidated', 'superseded']);

/**
 * An open task that has a schedule (repeating times, a wake-up that has not fired, also a paused one): it is not
 * closed by approving one run or by Close, only by ending its schedule. The host decides it (hasSchedule); a closed
 * task has none.
 */
export const isScheduled = (task: Pick<BoardTask, 'status' | 'hasSchedule'>): boolean =>
  task.hasSchedule && !CLOSED_STATUSES.has(task.status);

/**
 * An open task with repeating times (a routine): the review's Approve approves one run and it closes only by ending its
 * schedule. A wake-up alone does not hold a task open: Close as done and Not needed end it with the task. A schedule the board does not spell out (another member's cockpit fires it)
 * counts as repeating, the careful reading.
 */
export const repeats = (task: Pick<BoardTask, 'status' | 'hasSchedule' | 'schedule'>): boolean =>
  isScheduled(task) && (!task.schedule || (task.schedule.crons?.length ?? 0) > 0);

/**
 * What accepting a review does to the task (host application/task-commands.ts, a review's wait with keepCheck): a routine's
 * run is approved and the routine goes on, a check that is coming stays with the task, else the task closes.
 */
export type ReviewOutcome = 'run' | 'check' | 'close';
export const reviewOutcome = (task: Pick<BoardTask, 'status' | 'hasSchedule' | 'schedule'>): ReviewOutcome =>
  repeats(task) ? 'run' : task.schedule?.at ? 'check' : 'close';

/** A closed task in the shape the panel takes: no turn, nothing covering it. */
export function closedAsTask(c: ClosedTask): BoardTask {
  return {
    ...c,
    rel: c.parentId ? 'sub' : c.originId ? 'spun' : null,
    updatedAt: c.closedAt,
    turn: null,
    coverage: { ok: false, group: 'idle' },
    urgency: 0,
    important: false,
    working: false,
    nextRunAt: null,
    hasSchedule: false,
  };
}

/** A task's wake-up as an Inbox item carries it: when, and who it is for (an agent checks back; the viewer: a reminder). */
export interface CheckBack { at: string; by: string | null }

export interface InboxItem {
  key: string;
  /**
   * `stopped`: an agent failed or went silent, and only the viewer can get it going again. `do`: a step the viewer
   * takes themselves ("Your move"): an agent asked for it, or a reminder they set fired. `stalled`: a step of one of
   * the viewer's main tasks that nothing moves (taskId is the step, parentId its main task); it clears when it moves.
   * `contact`: messages on WhatsApp from a number no open task holds; it has no task (contact names the chat).
   */
  kind: 'question' | 'review' | 'stopped' | 'do' | 'stalled' | 'contact';
  space: string;
  title: string;
  text: string;
  since: string;
  taskId?: string;
  sessionId?: string;
  /** The wait's id: what Done names. Missing from an older host. */
  waitId?: string;
  until?: string;
  /** When the step is due: a date (YYYY-MM-DD) or an instant. */
  due?: string;
  /** The task's wake-up: who checks back, and when. The owner's move and the agent's check-back stand side by side. */
  checkBack?: CheckBack;
  /** The task has repeating times: the review's Approve approves one run instead of closing the task. */
  repeating?: true;
  /** A stalled step: its main task. */
  parentId?: string;
  /** A step below the task has news since it asked: shown, and in nobody's way. */
  news?: { taskId: string; name: string; text: string; at: string };
  /** A new contact: the chat (`<accountId>:<chatId>`), how many messages wait, and the task that held it before. */
  contact?: { ref: string; count: number; earlierTaskId?: string };
}

/** A closed ancestor of a task with a session, which the board's lists leave out (host Board.lineage). */
export interface LineageTask {
  id: string;
  spaceId: string;
  project: string | null;
  title: string;
  displayTitle?: string;
  status: string;
  parentId: string | null;
  originId: string | null;
}

/** A task's status line (host domain/status-line.ts). */
export interface StatusLine { now: string; next: string | null; at: string }

export interface BoardEvent { at: string; taskId: string; spaceId: string; from: Turn | null; to: Turn | null }

export interface Board {
  at: string;
  viewer: string;
  /**
   * `agents`: every agent of the space's brain, in brain order: in a shared space also other members' agents, which a
   * task can be handed to. `agent`: the one this home binds in the space, null while none is bound; missing from an
   * older host. Which agent a fallback means: ownAgent().
   */
  spaces: Array<{ id: string; name: string; agents: string[]; agent?: string | null }>;
  projects: Array<{ spaceId: string; id: string; name: string; goal: string | null }>;
  tasks: BoardTask[];
  /** Closed tasks for Reopen and ⌘K; missing from an older host. */
  closed?: ClosedTask[];
  /** Missing from an older host. */
  lineage?: LineageTask[];
  inbox: InboxItem[];
  snoozed: InboxItem[];
  events: BoardEvent[];
  counts: { inbox: number };
}

// ---- data ----

export const BOARD_KEY = ['task-board'] as const;
/**
 * How often the page asks again when no change arrived over the event stream: only a safety net, since the host
 * sends the `tasks` event within about a second of any change (it watches the brains' log heads).
 */
const BOARD_POLL_MS = 60_000;

/** `signal`: React Query's, so a fetch it gives up on stops downloading instead of competing with the next one. */
export async function fetchBoard(signal?: AbortSignal): Promise<Board> {
  const res = await fetch('/api/v1/tasks/board', { headers: { Accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(`The task board did not load (HTTP ${res.status}).`);
  return res.json() as Promise<Board>;
}

/**
 * Load a query again after a change, without throwing away a load already under way. That load may have read the
 * host before the change, so exactly one more runs when it ends, however many changes came meanwhile. A change never
 * cancels a load under way: while sessions work, changes come faster than a slow link loads the board.
 *
 * `inFlight`: per query, whether one more load is owed; shared by every change of one query client.
 */
function refreshAfterChange(client: QueryClient, queryKey: QueryKey, inFlight: Map<string, boolean>): void {
  const id = JSON.stringify(queryKey);
  if (inFlight.has(id)) { inFlight.set(id, true); return; }
  inFlight.set(id, client.isFetching({ queryKey }) > 0);
  void client.invalidateQueries({ queryKey }, { cancelRefetch: false }).finally(() => {
    const again = inFlight.get(id);
    inFlight.delete(id);
    if (again) refreshAfterChange(client, queryKey, inFlight);
  });
}

/** Per query client: how many hooks want the change events, and how to stop listening. */
const changeWatches = new WeakMap<QueryClient, { users: number; stop: () => void }>();

/**
 * One `cockpit:tasks` listener per query client, however many components read the board, so one change starts one
 * load.
 */
function watchTaskChanges(client: QueryClient): () => void {
  let watch = changeWatches.get(client);
  if (!watch) {
    const inFlight = new Map<string, boolean>();
    const changed = () => {
      refreshAfterChange(client, BOARD_KEY, inFlight);
      refreshAfterChange(client, CLOSED_KEY, inFlight);
    };
    window.addEventListener('cockpit:tasks', changed);
    watch = { users: 0, stop: () => window.removeEventListener('cockpit:tasks', changed) };
    changeWatches.set(client, watch);
  }
  const current = watch;
  current.users += 1;
  return () => {
    current.users -= 1;
    if (current.users === 0) { current.stop(); changeWatches.delete(client); }
  };
}

/** The board, refreshed when the host reports a change (the `tasks` event), on reconnect, and every 60 s. */
export function useTaskBoard() {
  const client = useQueryClient();
  useEffect(() => watchTaskChanges(client), [client]);
  return useQuery({ queryKey: BOARD_KEY, queryFn: ({ signal }) => fetchBoard(signal), refetchInterval: BOARD_POLL_MS,
    // The cockpit may run on this machine: a browser that says it is offline still reaches it.
    networkMode: 'always' });
}

/**
 * What the session list takes from the board, as one string: every task's name, status and the session its most urgent
 * wait came from. A session with a task is called by its task (the host's session summary), and whether it waits for
 * you follows its task (host domain/session-attention.ts attentionShown): when this changes, AppContent reloads the list.
 */
export function taskSessionsKey(board: Pick<Board, 'tasks' | 'closed' | 'lineage'>): string {
  const waitOf = (t: object) => ('waitingOn' in t ? (t as Pick<BoardTask, 'waitingOn'>).waitingOn?.session_id ?? '' : '')
  return [...board.tasks, ...(board.closed ?? []), ...(board.lineage ?? [])]
    .map((t) => `${t.id}\u0000${t.displayTitle ?? t.title}\u0000${t.status}\u0000${waitOf(t)}`).sort().join('\u0001');
}

/** A project's newest closed tasks (host GET /api/v1/tasks/closed), done, dropped and replaced; `more` when older ones are left. */
export interface ClosedPage {
  tasks: ClosedTask[];
  more: boolean;
}

export const CLOSED_KEY = ['closed-tasks'] as const;

export async function fetchClosedTasks(spaceId: string, project: string, limit: number, signal?: AbortSignal): Promise<ClosedPage> {
  const query = new URLSearchParams({ spaceId, project, limit: String(limit) });
  const res = await fetch(`/api/v1/tasks/closed?${query}`, { headers: { Accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(`The closed tasks did not load (HTTP ${res.status}).`);
  return res.json() as Promise<ClosedPage>;
}

/** The closed tasks of each project, up to its limit, while `enabled`; asked again when the board moves. */
export function useClosedTasks(projects: Array<{ spaceId: string; project: string; limit: number }>, enabled: boolean) {
  const client = useQueryClient();
  useEffect(() => (enabled ? watchTaskChanges(client) : undefined), [client, enabled]);
  return useQueries({
    queries: projects.map((p) => ({
      queryKey: [...CLOSED_KEY, p.spaceId, p.project, p.limit] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchClosedTasks(p.spaceId, p.project, p.limit, signal),
      enabled,
      // A bigger page keeps the smaller one on screen while it loads.
      placeholderData: keepPreviousData,
    })),
  });
}

export type CommandAnswer =
  /** sessionId: the task's own session a Switch to with you opens. */
  | { ok: true; opId: string; state: string; undoUntil: string; carriedQuestion?: string; brief?: string; sessionId?: string; taskId?: string }
  | { ok: false; code: string; message: string; retry: boolean };

export const newOpId = (): string => crypto.randomUUID();

async function post(path: string, body: unknown): Promise<CommandAnswer> {
  try {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (res.ok) return { ok: true, ...(data as { opId: string; state: string; undoUntil: string }) };
    const error = (data.error ?? {}) as { code?: string; message?: string; retry?: boolean };
    return { ok: false, code: error.code ?? `http_${res.status}`, message: error.message ?? `The cockpit refused (HTTP ${res.status}).`, retry: error.retry ?? res.status >= 500 };
  } catch {
    return { ok: false, code: 'offline', message: 'The cockpit did not answer.', retry: true };
  }
}

/**
 * A task's schedule (the host's task schedule field): repeating times (crons, read in time_zone) and at
 * most one wake-up (at) with its reason (why) and the session that set it (by_session). paused holds for the whole
 * schedule; ends_at ends the repeating times only, a wake-up still fires at its time. The next run is worked out by the host (BoardTask.nextRunAt), never stored. A repeating time
 * starts a new session; a wake-up continues the session that set it.
 */
export interface TaskSchedule {
  crons?: string[];
  at?: string;
  why?: string;
  /** Who the wake-up is for: an agent's handle (it checks back), or the user's own (a reminder). */
  by?: string;
  by_session?: string;
  time_zone?: string;
  paused?: boolean;
  ends_at?: string;
}

/** A session working on a task, as its member's cockpit wrote it (host BoardRun). */
export interface BoardRun {
  id: string;
  member: string;
  agent: string | null;
  state: 'running' | 'idle' | 'stale';
  lastActivityAt: string | null;
  /** This cockpit's own session: it can be opened here. */
  here: boolean;
}

/** An ended session on a task (host EarlierRun): this cockpit's can be reopened, another member's is shown only. */
export interface EarlierRun {
  id: string;
  member: string;
  agent: string | null;
  startedAt: string | null;
  endedAt: string | null;
  endReason: string | null;
  result: string | null;
  here: boolean;
}

/** How a session ended, in words. */
const ENDED_HOW: Record<string, string> = { finished: 'finished', put_away: 'put away', failed: 'failed', crashed: 'stopped with the cockpit' };

/** An earlier session in one line: agent · when · how it ended · its result line. */
export function earlierRunLine(run: EarlierRun, now: number): string {
  return [agentName(run.agent ?? undefined), when(run.startedAt, now), ENDED_HOW[run.endReason ?? ''] ?? 'ended', run.result].filter(Boolean).join(' · ');
}

/**
 * A switch of the task's mode (POST /api/v1/tasks/<id>/mode, decision task-agent-and-mode-fields). autonomous without a
 * schedule: the runner starts the agent now (in the task's own session when it can, a new one with fresh); with a
 * schedule: at that time or on that rhythm. with_you: the agent works with its owner; the task's own session becomes
 * theirs after the turn it is in (the answer names it), else with a desk a session starts there.
 */
export interface ModeInput {
  mode: TaskMode;
  /** The agent, one of the owner's agents; missing keeps the task's (the host fills in the space's when it has none). */
  agent?: string;
  checkpoint?: 'before' | 'after' | 'none';
  /** at: the task's wake-up (it replaces the one it has); cron: one more repeating time. */
  schedule?: { at?: string; cron?: string; timeZone: string };
  desk?: string;
  /** autonomous now: start a new session even when the task has its own session to continue (Start fresh). */
  fresh?: boolean;
  /** Set with the switch on a task that has none: an agent on its own needs to know what done means. */
  goal?: string;
  name?: string;
  /** The agent CLI the task's runs use; null: the cockpit's default. Sent only when it changes. */
  provider?: string | null;
}

/** The agent CLIs a task can name for its runs (brain schema 26), as the Autonomous dialog offers them. */
export const TASK_PROVIDERS: ReadonlyArray<[string, string]> = [['claude', 'Claude Code'], ['codex', 'Codex'], ['qwen', 'Qwen Code']];

/** How the board opens the New task window on a task: Switch to autonomous… now, autonomous at a time, or with you. */
export type ModeStart = 'autonomous' | 'schedule' | 'with_you';
export const setMode = (task: Pick<BoardTask, 'id' | 'spaceId'>, input: ModeInput, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/mode`, { opId, spaceId: task.spaceId, ...input });
/**
 * Make a task in the New task window (POST /api/v1/tasks, host tasks-api.ts readCreate): only, alone (autonomous) or with_me (with you).
 * Answers with the new task's id, and for with_me the session the host started (it opens in the desk named).
 * The same opId again resumes a create that failed part-way.
 */
export const createTask = (body: Record<string, unknown>) => post('/api/v1/tasks', body);
/**
 * Switch to with you: the agent works on it with its owner, and its own session is the owner's from the end of the turn
 * it is in. It opens where it is shown (the panel's chat, its pane), so no desk is named.
 */
export const withYou = (task: Pick<BoardTask, 'id' | 'spaceId'>, opId = newOpId()) => setMode(task, { mode: 'with_you' }, opId);
/** What the page says once a switch went through. */
export const withYouDone = (agent: string | undefined): string => `With you: ${agentName(agent)} finishes the turn it is in, then the session is yours.`;
export const autonomousDone = (agent: string | undefined, checkpoint: string): string =>
  `Autonomous: ${agentName(agent)} works on it on its own (autonomy ${autonomyLabel(checkpoint).toLowerCase()}). You stay the owner.`;
export const autonomousLaterDone = (agent: string | undefined, at: string): string => `Autonomous from ${at}: ${agentName(agent)} starts then.`;
/** Close as done (the ⋯ menu): closes the task as done, after the undo window. On a scheduled task it approves that run only and the task stays open. */
export const reviewDone = (task: Pick<BoardTask, 'id' | 'spaceId'>, keep?: Keep, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/review`, { opId, spaceId: task.spaceId, ...keep });
/**
 * Accept a review's result (the review's main button, host route approve), after the undo window: with a check coming
 * the review goes and the check and the task stay, with repeating times it approves that run, with nothing coming the
 * task closes (reviewOutcome). `keep`: the bound decisions and notes that stay valid when it closes; without it the host
 * refuses a task that has any (code bound_items), and the page asks.
 */
export const acceptReview = (task: Pick<BoardTask, 'id' | 'spaceId'>, waitId: string | undefined, keep?: Keep, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/approve`, { opId, spaceId: task.spaceId, ...(waitId ? { waitId } : {}), ...keep });
/** What the owner tells the agent: you decide (a question), try again (a stop), or a message on a task without a session. At once. */
export type Telling = { how: 'decide' | 'again'; waitId: string } | { how: 'message'; message: string };
export const tell = (task: Pick<BoardTask, 'id' | 'spaceId'>, telling: Telling, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/tell`, { opId, spaceId: task.spaceId, ...telling });
/** The viewer becomes the owner of a task nobody owns. At once. */
export const takeTask = (task: Pick<BoardTask, 'id' | 'spaceId'>, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/take`, { opId, spaceId: task.spaceId });
/** A new planned step of the task, the viewer's, with no agent. At once. */
export const addStep = (task: Pick<BoardTask, 'id' | 'spaceId'>, title: string, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/add-step`, { opId, spaceId: task.spaceId, title });
/** The longest name a person gives a task here (host task-commands.ts TASK_NAME_MAX). */
export const TASK_NAME_MAX = 80;
/** The longest goal a mode switch sets (host task-commands.ts TASK_GOAL_MAX). */
export const TASK_GOAL_MAX = 500;

/** The decisions and notes bound to a task: they close with it, except those the owner keeps. */
export async function fetchBound(task: Pick<BoardTask, 'id' | 'spaceId'>, signal?: AbortSignal): Promise<ReopenItem[]> {
  const res = await fetch(`/api/v1/tasks/${encodeURIComponent(task.id)}/bound?${new URLSearchParams({ spaceId: task.spaceId })}`, { headers: { Accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(`What is tied to the task did not load (HTTP ${res.status}).`);
  return ((await res.json()) as { items: ReopenItem[] }).items;
}
/** What is bound to the task, while `enabled` (a review shown in the panel). `fresh`: read again when it is asked for. */
export function useBound(task: Pick<BoardTask, 'id' | 'spaceId'>, enabled: boolean, fresh = false) {
  return useQuery({ ...(fresh ? { refetchOnMount: 'always' as const } : {}), queryKey: ['task-bound', task.spaceId, task.id] as const, queryFn: ({ signal }) => fetchBound(task, signal), enabled });
}
/** The id of the step parking a task without waits adds (host domain/task-waits.ts PARK_WAIT_ID). */
export const PARK_WAIT_ID = 'parked';
/** Parks the whole task (every wait on it; one without waits gets a parked "Pick this up again" step) until an instant or 'open'; 'now' brings it back. */
export const parkTask = (task: Pick<BoardTask, 'id' | 'spaceId'>, until: string, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/park`, { opId, spaceId: task.spaceId, until });
/** Takes a wait on someone outside off the task. At once. */
export const removeWait = (task: Pick<BoardTask, 'id' | 'spaceId'>, waitId: string, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/remove-wait`, { opId, spaceId: task.spaceId, waitId });
export const snooze = (item: InboxItem, until: string, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(item.taskId ?? '')}/snooze`, { opId, spaceId: item.space, key: item.key, until, ...(item.waitId ? { waitId: item.waitId } : {}) });
/** A close's answer to what is tied to the task: the ids that stay, of those the viewer was asked about. */
export interface Keep { keep: string[]; asked: string[] }
/** Drops a task that is not needed (invalidated), after the undo window. The host refuses it on a scheduled task (code scheduled). */
export const closeTask = (task: Pick<BoardTask, 'id' | 'spaceId'>, opts: Partial<Keep> & { endSchedule?: boolean } = {}, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/close`, { opId, spaceId: task.spaceId, ...opts });
/** Ends a task's schedule and closes the task as done, after the undo window. */
export const endSchedule = (task: Pick<BoardTask, 'id' | 'spaceId'>, keep?: Keep, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/end-schedule`, { opId, spaceId: task.spaceId, ...keep });
/**
 * The schedule's controls (host application/task-commands.ts). They act at once and cannot be undone: the answer's
 * undoUntil is the moment they were made, so the page offers no Undo. Resume undoes Pause.
 */
export const pauseSchedule = (task: Pick<BoardTask, 'id' | 'spaceId'>, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/pause-schedule`, { opId, spaceId: task.spaceId });
export const resumeSchedule = (task: Pick<BoardTask, 'id' | 'spaceId'>, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/resume-schedule`, { opId, spaceId: task.spaceId });
/** A run now, whatever its times say. Refused while its last run is open, a session of it works, or its channel waits for the user's OK. */
export const runNow = (task: Pick<BoardTask, 'id' | 'spaceId'>, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/run-now`, { opId, spaceId: task.spaceId });
/** Removes one repeating time, named as the schedule lists it. Removing the only time of a task without a wake-up ends its schedule; the task stays open. */
export const removeTime = (task: Pick<BoardTask, 'id' | 'spaceId'>, cron: string, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/remove-time`, { opId, spaceId: task.spaceId, cron });
/**
 * The wake-up's controls and Done on a step that is the owner's to take: they act at once, no undo window.
 * Remove takes the wake-up off the task; Reschedule moves it to `at` (an instant), keeping who it is for and why.
 */
export const removeWake = (task: Pick<BoardTask, 'id' | 'spaceId'>, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/remove-wake`, { opId, spaceId: task.spaceId });
export const rescheduleWake = (task: Pick<BoardTask, 'id' | 'spaceId'>, at: string, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/reschedule-wake`, { opId, spaceId: task.spaceId, at });
/** A check-back on a task that has none: its agent, else the space's, checks back then. At once. */
export const setWake = (task: Pick<BoardTask, 'id' | 'spaceId'>, at: string, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/set-wake`, { opId, spaceId: task.spaceId, at });
/** The owner did the step a do wait asks for: the wait goes and the task's agent is woken; its check-back stays. */
export const markDone = (item: Pick<InboxItem, 'taskId' | 'space' | 'waitId'>, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(item.taskId ?? '')}/done`, { opId, spaceId: item.space, waitId: item.waitId ?? '' });
/** The owner saw a review or a question: the ask goes, the task stays open and nobody is woken. Acts at once. */
export const gotIt = (item: Pick<InboxItem, 'taskId' | 'space' | 'waitId'>, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(item.taskId ?? '')}/got-it`, { opId, spaceId: item.space, waitId: item.waitId ?? '' });
/** Removing this repeating time would end the task's schedule: it is the only one and no wake-up is set. */
export const isLastTime = (schedule: TaskSchedule | undefined, cron: string): boolean =>
  !schedule?.at && (schedule?.crons ?? []).every((c) => c === cron);
/** Reopens a closed task (active, starts nothing), after the undo window; owner only. */
export const reopenTask = (task: Pick<BoardTask, 'id' | 'spaceId'>, reason?: string, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/reopen`, { opId, spaceId: task.spaceId, ...(reason?.trim() ? { reason: reason.trim() } : {}) });
/** Reopens a closed task from its chat: once the undo window is over, its newest session gets the message. */
export const continueTask = (task: Pick<BoardTask, 'id' | 'spaceId'>, message: string, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/reopen`, { opId, spaceId: task.spaceId, message });
/** Starts a follow-up of a task: a new task spun off from it with the message as its brief, after the undo window. */
export const followUpTask = (task: Pick<BoardTask, 'id' | 'spaceId'>, message: string, opId = newOpId()) =>
  post(`/api/v1/tasks/${encodeURIComponent(task.id)}/follow-up`, { opId, spaceId: task.spaceId, message });

/** How writing in a closed task's chat goes on: reopen it, or start a follow-up. */
export type ContinueHow = 'reopen' | 'follow_up';
/** The main way, whether reopening is offered at all, and why not or why the main way is a follow-up. */
export interface ContinueMode { primary: ContinueHow; reopen: boolean; note?: string }

/** A task closed longer ago than this gets a follow-up as the main way: the work it held has moved on. */
export const REOPEN_DAYS = 7;

/**
 * How a closed task's chat goes on (decision task-closing-and-continuation-rules): closed within
 * REOPEN_DAYS and reopenable → Send reopens; older → Start follow-up first; replaced or under a closed
 * parent → follow-up only. Null: not the viewer's task, so neither (both are the owner's).
 */
export function continueMode(task: Pick<BoardTask, 'closedAt' | 'owner'> & { blocked?: 'superseded' | 'parent_closed' }, viewer: string | undefined, now: number): ContinueMode | null {
  if (task.owner && viewer && task.owner !== viewer) return null;
  if (task.blocked === 'superseded') return { primary: 'follow_up', reopen: false, note: 'Another task replaced this one, so it can\'t be reopened: a follow-up starts a new task.' };
  if (task.blocked === 'parent_closed') return { primary: 'follow_up', reopen: false, note: 'Its parent is closed, so it can\'t be reopened here: a follow-up starts a new task.' };
  const closed = task.closedAt ? Date.parse(task.closedAt) : NaN;
  if (Number.isFinite(closed) && now - closed > REOPEN_DAYS * DAY_MS) {
    return { primary: 'follow_up', reopen: true, note: `Closed more than ${REOPEN_DAYS} days ago: a follow-up starts a new task. Reopen & send goes on in this one.` };
  }
  return { primary: 'reopen', reopen: true };
}
export const undo = (opId: string) => post(`/api/v1/commands/${encodeURIComponent(opId)}/undo`, {});

// ---- what this cockpit keeps for a task with a schedule ----

export type ReplyChannel = 'mail' | 'slack' | 'whatsapp';
export const REPLY_CHANNELS: readonly ReplyChannel[] = ['mail', 'slack', 'whatsapp'];
export type GrantTool = 'chrome' | 'SendMessage';
export const GRANT_TOOLS: readonly GrantTool[] = ['chrome', 'SendMessage'];

/**
 * The record this cockpit keeps for one task (host domain/job.ts Job, its id is the task's): what only this machine
 * needs. The schedule itself is the task's (BoardTask.schedule), so pause, the times and the next run are not here.
 */
export interface TaskRecord {
  id: string;
  /** The channels that wake the task besides its schedule. */
  triggers: Array<{ type: ReplyChannel }>;
  /** New channel addresses wait for the user's OK: until then the channel does not wake the task. */
  pendingApproval?: boolean;
  /** Per channel: send freely or draft for review. */
  reply: Partial<Record<ReplyChannel, 'send' | 'draft'>>;
  /** Its sessions get no shell, no messages to other sessions and only the brain's tools, unless a tool is lent. */
  limited?: boolean;
  /** Its repeating times continue the session of the last run; absent: each starts a new one. */
  sameSession?: boolean;
  grants?: Array<{ tool: GrantTool; until: string; reason: string | null }>;
  /** Why the cockpit paused the schedule (failures in a row); the pause itself is the schedule's. */
  pausedReason: string | null;
  runCount?: number;
  lastRunAt?: string | null;
}

/** A run of the task's schedule (host RunView). number 0: a time that was missed or skipped. */
export interface TaskRun {
  id: string;
  number: number;
  trigger: 'schedule' | 'manual' | ReplyChannel;
  dueAt: string;
  status: 'waiting' | 'starting' | 'started' | 'finished' | 'failed' | 'missed' | 'skipped';
  sessionId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  outcome: RunOutcome | null;
  note: string | null;
  session: { projectId: string | null; chat: boolean; attention: RunOutcome | null } | null;
}

/** GET /api/v1/tasks/<id>/record: `record` null when this cockpit keeps nothing for the task. Runs newest first. */
export interface TaskRecordView { record: TaskRecord | null; runs: TaskRun[]; held: boolean; running: boolean; /** Runs that never ran, of those kept. Absent: an older host. */ unrun?: { skipped: number; missed: number } }

export const RECORD_KEY = ['task-record'] as const;
/** Runs start and end on the host's clock: the panel asks again this often while a task is open in it. */
const RECORD_POLL_MS = 15_000;

export async function fetchTaskRecord(task: Pick<BoardTask, 'id' | 'spaceId'>, signal?: AbortSignal): Promise<TaskRecordView> {
  const res = await fetch(`/api/v1/tasks/${encodeURIComponent(task.id)}/record?${new URLSearchParams({ spaceId: task.spaceId })}`, { headers: { Accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(`The task's schedule settings did not load (HTTP ${res.status}).`);
  return res.json() as Promise<TaskRecordView>;
}

/** What this cockpit keeps for the task, while `enabled` (an open task shown in the panel). */
export function useTaskRecord(task: Pick<BoardTask, 'id' | 'spaceId'>, enabled: boolean) {
  return useQuery({
    queryKey: [...RECORD_KEY, task.spaceId, task.id] as const,
    queryFn: ({ signal }) => fetchTaskRecord(task, signal),
    enabled,
    refetchInterval: RECORD_POLL_MS,
  });
}

/** A change to the record's settings: done, or why the host refused (no_record: this cockpit keeps none for the task). */
export type RecordAnswer = { ok: true } | { ok: false; code: string; message: string };
export type RecordChange =
  | { kind: 'approve' }
  | { kind: 'reply'; channel: ReplyChannel; mode: 'send' | 'draft' }
  | { kind: 'limited'; limited: boolean }
  | { kind: 'same-session'; same: boolean }
  | { kind: 'grant'; tool: GrantTool }
  | { kind: 'revoke'; tool: GrantTool };

/** POST /api/v1/tasks/<id>/record/<kind>. They apply at once. */
export async function changeRecord(task: Pick<BoardTask, 'id' | 'spaceId'>, change: RecordChange): Promise<RecordAnswer> {
  const { kind, ...body } = change;
  try {
    const res = await fetch(`/api/v1/tasks/${encodeURIComponent(task.id)}/record/${kind}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spaceId: task.spaceId, ...body }),
    });
    if (res.ok) return { ok: true };
    const data = await res.json().catch(() => ({})) as { error?: { code?: string; message?: string } };
    return { ok: false, code: data.error?.code ?? `http_${res.status}`, message: data.error?.message ?? `The cockpit refused (HTTP ${res.status}).` };
  } catch {
    return { ok: false, code: 'offline', message: 'The cockpit did not answer.' };
  }
}

/** What the panel's schedule section asks for: a control of the schedule, or a change to the record. Each applies at once. */
export type ScheduleAction =
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'run_now' }
  | { kind: 'remove_time'; cron: string }
  | { kind: 'remove_wake' }
  | { kind: 'reschedule_wake'; at: string }
  | { kind: 'set_wake'; at: string }
  | { kind: 'record'; change: RecordChange };

/** What the page says once a schedule control or a setting of the task's record went through. */
export function scheduleDone(task: Pick<BoardTask, 'schedule'>, action: ScheduleAction): string {
  if (action.kind === 'pause') return 'Schedule paused: nothing runs until you resume it.';
  if (action.kind === 'resume') return 'Schedule resumed.';
  if (action.kind === 'run_now') return 'Run started: how it goes shows under its last runs.';
  if (action.kind === 'remove_time') return isLastTime(task.schedule, action.cron) ? 'Time removed and schedule ended. The task stays open.' : 'Time removed.';
  if (action.kind === 'remove_wake') return 'Wake-up removed.';
  if (action.kind === 'set_wake') return `Check-back set: ${when(action.at, Date.now())}.`;
  if (action.kind === 'reschedule_wake') return `Wake-up moved to ${when(action.at, Date.now())}.`;
  const c = action.change;
  if (c.kind === 'approve') return 'Approved: its messages wake the task from now.';
  if (c.kind === 'reply') return c.mode === 'send' ? `Its ${c.channel} replies are sent without asking.` : `Its ${c.channel} replies are drafts you approve.`;
  if (c.kind === 'limited') return c.limited ? 'Its sessions are limited.' : 'Its sessions are no longer limited.';
  if (c.kind === 'same-session') return c.same ? 'Its runs continue the same session.' : 'Each run starts a new session.';
  const tool = c.tool === 'chrome' ? 'Chrome' : 'Messages';
  return c.kind === 'grant' ? `${tool} lent for 1 h.` : `${tool} taken back.`;
}

/** The tools lent to a limited task that are still lent now. */
export const activeGrants = (record: TaskRecord | null | undefined, now: number) =>
  (record?.grants ?? []).filter((g) => Date.parse(g.until) > now);

/**
 * The record has something to show in the panel: a channel that wakes the task, addresses waiting for the user's OK,
 * the Limited switch on, or a tool lent. A record that only counts runs shows nothing.
 */
export const recordShows = (record: TaskRecord | null | undefined, now: number): boolean =>
  Boolean(record && (record.triggers.length > 0 || record.pendingApproval || record.limited || activeGrants(record, now).length > 0));

/** The run waits until the session that works on the task is done (host domain/job.ts WAITS_FOR_SESSION). */
export const waitsForSession = (run: Pick<TaskRun, 'status' | 'note'>): boolean => run.status === 'waiting' && run.note === WAITS_FOR_SESSION_NOTE;

/** How many runs never ran, of those kept; null when every one ran. */
export function unrunText(unrun: TaskRecordView['unrun']): string | null {
  const parts = [unrun?.skipped ? `${unrun.skipped} skipped` : null, unrun?.missed ? `${unrun.missed} missed` : null].filter(Boolean);
  return parts.length > 0 ? `${parts.join(', ')} of the runs kept` : null;
}

/** A run in one line: when, how it went (the newest as its session stands now), and why it did not run. */
export function runLine(run: TaskRun, now: number, current = false): { text: string; tone: RunTone } {
  const label = runLabel({ status: run.status, outcome: run.outcome, attention: run.session?.attention ?? null, sessionKnown: Boolean(run.session) }, current);
  const by = run.trigger === 'manual' ? 'run by hand' : run.trigger === 'schedule' ? null : `on ${run.trigger}`;
  // Only a run that waits for a place is in the line; any other waiting one says what it waits for.
  const inLine = run.status === 'waiting' && run.note === NO_ROOM_NOTE;
  // These notes say it all.
  const said = waitsForSession(run) || (run.status === 'skipped' && run.note?.startsWith(LEFT_OUT_NOTE));
  return { text: [when(run.startedAt ?? run.finishedAt ?? run.dueAt, now), by, inLine ? 'waiting for a free place' : said ? null : label.text, inLine ? null : run.note].filter(Boolean).join(' · '), tone: label.tone };
}

/** What a task whose channel waits for the user's OK says on its card, its Plan row and in its panel. */
export const NEEDS_OK = 'waiting for your OK';

// ---- names and colours ----

export const TURN_META: Record<Turn, { name: string; rule: string; hue: Hue }> = {
  needs_you: { name: 'Your move', rule: 'You have the next move: answer an agent, do your own task, or decide what happens.', hue: 'you' },
  review: { name: 'Review', rule: 'An agent finished. Stays until you looked at it.', hue: 'review' },
  agent_working: { name: 'Agent working', rule: 'An agent session works on it right now.', hue: 'agent' },
  agent_scheduled: { name: 'Agent scheduled', rule: 'Waiting on nothing: its agent picks it up at a set time or when the runner has a free slot, or a task with you whose chat is closed comes back at its wake-up.', hue: 'scheduled' },
  waiting_on_others: { name: 'Waiting', rule: 'Someone or something else has the next move: a person, its own sub-tasks, a sub-task it depends on, or what an agent checks back on. It says on what, and when an agent checks back.', hue: 'waiting' },
  parked: { name: 'Parked', rule: 'Its wait is snoozed: it comes back by itself at the date, on every device. Nothing runs meanwhile.', hue: 'waiting' },
  done: { name: 'Done · 24 h', rule: 'Reviewed by you, or closed in the last 24 hours.', hue: 'done' },
};

/** Where a task stands: whose turn it is, and the places of the viewer's turn that nobody asked for. */
export type ColumnKey = Turn | Place;
const PLACE_META: Record<Place, { name: string; rule: string; hue: Hue }> = {
  with_you: { name: 'With you', rule: 'Its agent waits for you in the chat.', hue: 'you' },
  idle: { name: 'Idle', rule: 'Nobody is on it. Open its chat, or switch it to autonomous.', hue: 'waiting' },
  not_running: { name: 'Autonomous, not running', rule: 'Its agent works alone but nothing starts it. Start it, or set a time.', hue: 'waiting' },
  not_started: { name: 'Not started', rule: 'Planned. Nobody started it yet.', hue: 'waiting' },
  nobody: { name: 'Nobody on it', rule: 'Nobody can move it as it stands: it has no owner, its agent has no project to start in, or it waits for a sub-task that will never finish.', hue: 'stopped' },
};
export const COLUMN_META: Record<ColumnKey, { name: string; rule: string; hue: Hue }> = { ...TURN_META, ...PLACE_META };
/** The column a task is in; null: none (it has no turn). */
export const columnOf = (task: Pick<BoardTask, 'turn' | 'place'>): ColumnKey | null => task.place ?? task.turn;
/** What a "Your move" is about, after the term (decision cockpit-term-your-move); null: the term alone. */
function moveKind(task: Pick<BoardTask, 'turn' | 'place' | 'group' | 'waitingOn'>): string | null {
  if (task.turn === 'review') return 'review';
  if (task.place === 'with_you') return 'with you';
  if (task.place === 'idle') return 'idle';
  if (task.group === 'failed') return 'failed';
  const kind = task.group === 'asked' ? task.waitingOn?.kind : undefined;
  return kind === 'go' ? 'go' : kind === 'question' || kind === 'review' ? kind : null;
}

/**
 * Whose turn it is, in words, as the panel, the trees and Plan say it. The viewer's turn is "Your move", with what it is
 * about after it ("Your move · review"); a place of its own keeps its name (Not started, Autonomous, not running).
 */
export const stateName = (task: Pick<BoardTask, 'turn' | 'place' | 'status'> & Partial<Pick<BoardTask, 'group' | 'waitingOn'>>): string => {
  const key = columnOf(task);
  if (!key) return task.status;
  if (key === 'needs_you' || key === 'review' || key === 'with_you' || key === 'idle') {
    const kind = moveKind(task);
    return kind ? `Your move · ${kind}` : 'Your move';
  }
  return COLUMN_META[key].name;
};

/**
 * The viewer has the next move and something calls for it: an ask, a failed run, a review, or its agent waits for them
 * in the chat (with you). Not a task that is only theirs to pick up (not started, idle, not running): the trees and the
 * open-task list highlight these first.
 */
export const isYourMove = (t: { turn?: Turn | null; place?: Place }): boolean => (t.turn === 'needs_you' && (!t.place || t.place === 'with_you')) || t.turn === 'review';

/** The hue of a task: its turn's, except a stopped or stuck one is red. */
export function hueOf(task: Pick<BoardTask, 'turn' | 'group' | 'status'> & { place?: Place }): Hue {
  // Nobody started it, its chat is closed, nothing starts it: nothing went wrong. Its chat waits for the viewer: theirs.
  if (task.place === 'with_you') return 'you';
  if (task.place === 'not_started' || task.place === 'idle' || task.place === 'not_running') return 'waiting';
  if (task.group === 'nobody' || task.group === 'stale') return 'stopped';
  if (task.turn) return TURN_META[task.turn].hue;
  return task.status === 'active' ? 'mark' : 'waiting';
}

/** An agent's handle as a name: atlas → Atlas. */
export const agentName = (handle: string | undefined): string =>
  handle ? handle.charAt(0).toUpperCase() + handle.slice(1) : 'The agent';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A brain anchor as a title a person reads: a kebab anchor becomes words, a session's placeholder
 * task (session-2026-11-18-fa1d29c3) its date and short id; anything else stays as written.
 */
/** The name of a task as people read it: its display title, else its anchor as words. */
export function taskName(task: { title: string; displayTitle?: string }): string {
  return task.displayTitle?.trim() || readable(task.title);
}

/** The name of the task a task was spun off from, when the board knows it (open, or a closed ancestor in lineage). */
export function originName(task: Pick<BoardTask, 'originId' | 'spaceId'>, board: Pick<Board, 'tasks' | 'lineage'>): string | null {
  if (!task.originId) return null;
  const origin = board.tasks.find((t) => t.id === task.originId && t.spaceId === task.spaceId)
    ?? (board.lineage ?? []).find((t) => t.id === task.originId && t.spaceId === task.spaceId);
  return origin ? taskName(origin) : null;
}

export function readable(title: string): string {
  const placeholder = /^session-(\d{4})-(\d{2})-(\d{2})-([0-9a-f]{8})$/.exec(title);
  if (placeholder) return `Session ${Number(placeholder[3])} ${MONTHS[Number(placeholder[2]) - 1] ?? placeholder[2]} · ${placeholder[4]}`;
  if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)+$/.test(title)) return title;
  const words = title.split(/[-_]/).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// ---- times ----

/**
 * A point in time (decision ui-time-formats): "10:27" today, any other day its date and time, "4 Dec 09:00", with
 * the year only when it is not this one ("4 Jan 2027 09:00"). Never "tomorrow", "yesterday" or a weekday. In the
 * user's time zone (lib/time-zone.ts), whatever zone the browser runs in.
 */
export function when(iso: string | null | undefined, now: number, zone: string = userTimeZone()): string {
  if (!iso) return '';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const hhmm = clock(at, zone);
  // Today is its time; any other day, past or ahead, its date with the month cut short, never "tomorrow" or a
  // weekday (Dominik 2026-12-03); the year only when it is not this one.
  if (dayNumber(at, zone) === dayNumber(now, zone)) return hhmm;
  const year = (t: number) => formatInZone(t, { year: 'numeric' }, zone);
  return `${formatInZone(at, { day: 'numeric', month: 'short', ...(year(at) === year(now) ? {} : { year: 'numeric' }) }, zone)} ${hhmm}`;
}

/**
 * The day of a moment, for an Inbox row's time column: today its time ("09:00"), any other day only its date with the
 * month cut short ("3 Dec"), the year only when it is not this one ("3 Dec 2025"). when() keeps the time on other days.
 */
export function whenDay(iso: string | null | undefined, now: number, zone: string = userTimeZone()): string {
  if (!iso) return '';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  if (dayNumber(at, zone) === dayNumber(now, zone)) return clock(at, zone);
  const year = (t: number) => formatInZone(t, { year: 'numeric' }, zone);
  return formatInZone(at, { day: 'numeric', month: 'short', ...(year(at) === year(now) ? {} : { year: 'numeric' }) }, zone);
}

/** The date and time of a choice in a menu (decision ui-time-formats): "4 Dec 09:00"; snoozeLabel() puts the day word before it. */
export const dayTime = (iso: string, zone: string = userTimeZone(), now: number = Date.now()): string => {
  const at = Date.parse(iso);
  const year = (t: number) => formatInZone(t, { year: 'numeric' }, zone);
  return `${formatInZone(at, { day: 'numeric', month: 'short', ...(year(at) === year(now) ? {} : { year: 'numeric' }) }, zone)} ${clock(at, zone)}`;
};

/**
 * A snooze choice in a menu (Park, Check back, Autonomous): the day word, then the date and time, "Tomorrow · 6 Dec 09:00",
 * "Monday · 8 Dec 09:00" (Lasse 2026-12-05, refining decision ui-time-formats rule 5). Only these menu choices carry a word.
 */
export const snoozeLabel = (which: 'tomorrow' | 'monday', iso: string, zone: string = userTimeZone(), now: number = Date.now()): string =>
  `${which === 'tomorrow' ? 'Tomorrow' : 'Monday'} · ${dayTime(iso, zone, now)}`;

/**
 * A due date (decision ui-time-formats): always with the word, "due 4 Dec" ("due 4 Jan 2027" in another year), never
 * "today", "tomorrow" or "in 3 days"; `overdue` (shown red) once its day is over. A calendar day has no zone of its
 * own; today is the user's. A due instant reads as a point in time: "due 17:00" today, "due 23 Nov 09:00".
 */
export function dueLabel(due: string, now: number, zone: string = userTimeZone()): { text: string; overdue: boolean } {
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) {
    const day = Date.parse(`${due}T00:00:00Z`);
    const days = Math.round(day / DAY_MS) - dayNumber(now, zone);
    const year = (t: number, z: string) => formatInZone(t, { year: 'numeric' }, z);
    const date = formatInZone(day, { day: 'numeric', month: 'short', ...(year(day, 'UTC') === year(now, zone) ? {} : { year: 'numeric' }) }, 'UTC');
    return { text: `due ${date}`, overdue: days < 0 };
  }
  const at = Date.parse(due);
  if (!Number.isFinite(at)) return { text: `due ${due}`, overdue: false };
  return { text: `due ${when(due, now, zone)}`, overdue: at <= now };
}

/** When a step the owner takes is due, for its Inbox item: the same as any due date (dueLabel). */
export const askDueLabel = dueLabel;

/**
 * Who a wake-up is for, in words: "Nova checks back", or `own` when it is the viewer's (a reminder: "Reminder", "Reminder
 * for you" in the panel); "Wake-up" when it names nobody. `short`: the agent's name alone, for a chip ("Nova").
 */
export function checkBackWho(by: string | null | undefined, viewer: string | undefined, opts: { own?: string; short?: boolean } = {}): string {
  if (!by) return 'Wake-up';
  if (viewer && by === viewer) return opts.own ?? 'Reminder';
  return opts.short ? agentName(by) : `${agentName(by)} checks back`;
}

/** Who a wake-up is for and when, in words: "Nova checks back tomorrow 09:00", "Reminder 09:00", "Wake-up 09:00". */
export function checkBackText(check: CheckBack, viewer: string | undefined, now: number, own?: string): string {
  return `${checkBackWho(check.by, viewer, own ? { own } : {})} ${when(check.at, now)}`;
}

/** A next run whose time has come: the host holds it as due until it starts (a run waiting for room, a time not fired yet). */
export const isDue = (iso: string | null | undefined, now: number): boolean => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) && at <= now;
};

/** A task's next run after a word of its own: "next Mon 09:00", or "due since 10:27" once its time has come. */
export function nextRunText(iso: string | null | undefined, now: number, word = 'next'): string {
  if (!iso) return '';
  return isDue(iso, now) ? `due since ${when(iso, now)}` : `${word} ${when(iso, now)}`;
}

// ---- what a card says ----

const NOBODY: Record<NobodyReason, string> = {
  stopped: 'Agent stopped without a next step: continue or close.',
  no_owner: 'Nobody owns it: claim it or drop it.',
  no_project: 'Autonomous outside a project, so the runner has nowhere to start it: move it into a project.',
  step_dropped: 'Waits for a sub-task that will never finish: change the plan.',
};

const quoted = (title: string | null) => (title ? `“${readable(title)}”` : 'a sub-task');

/** Where the step a task waits for stands, after "Waits for …". */
function stepLine(block: Extract<RunnerBlock, { kind: 'depends' }>): string {
  const name = quoted(block.title);
  const step = block.step;
  if (block.status === 'invalidated') return `${name}, which was dropped. Remove the dependency or drop this sub-task`;
  if (block.status === 'superseded') return `${name}, which was replaced. Point it at the new sub-task`;
  if (block.status === null) return `a sub-task the brain no longer has. Remove the dependency`;
  if (!step) return `${name} (${block.status})`;
  if (step.turn === 'review') {
    const pr = /\bPR #\d+/.exec(step.waitingOn?.why ?? '')?.[0];
    return `your review of ${pr ?? name}`;
  }
  if (step.group === 'asked') return `your ${step.waitingOn?.kind === 'go' ? 'go' : step.waitingOn?.kind === 'do' ? 'move' : 'answer'} on ${name}`;
  if (step.group === 'own') return `your task ${name}`;
  if (step.group === 'nobody') return `${name}, which nobody is on`;
  if (step.turn === 'agent_working') return `${name}, which ${agentName(step.agent)} is working on`;
  if (step.group === 'at_time') return `${name}, which starts at a set time`;
  if (step.group === 'runner') return `${name}, next in line for the runner`;
  if (step.group === 'blocked') return `${name}, which waits itself`;
  if (step.group === 'depends') return `${name}, which waits for another sub-task`;
  if (step.group === 'steps') return `${name}, which waits on its own steps`;
  if (step.group === 'mission') return `${name}, which ${agentName(step.agent)} checks back on`;
  if (step.turn === 'waiting_on_others') return keptOutside(step.waitingOn, [step.owner]) && step.waitingOn?.why
    ? `${name}, which waits: ${step.waitingOn.why.replace(/\.$/, '')}`
    : `${name}, which waits on ${keptOutside(step.waitingOn, [step.owner]) ? 'someone outside' : step.waitingOn?.who ?? step.owner ?? 'someone'}`;
  return name;
}

/** Why the runner does not start the task, in words; null when nothing holds it. */
export function runnerLine(task: Pick<BoardTask, 'runner' | 'agent'>): string | null {
  const b = task.runner;
  const agent = agentName(task.agent);
  if (!b) return null;
  if (b.kind === 'depends') return `Waits for ${stepLine(b)}${b.more > 0 ? ` (and ${b.more} more sub-task${b.more === 1 ? '' : 's'})` : ''}.`;
  if (b.kind === 'cap') return `Waits for a free slot: ${b.running} of ${b.max} ${b.standalone ? 'autonomous tasks' : 'sub-tasks of its parent'} run.`;
  if (b.kind === 'busy') return 'A session is open on it, so the runner leaves it to that session.';
  if (b.kind === 'held') return `Just switched to autonomous, or you work on it with ${agent}: the runner leaves it for now.`;
  if (b.kind === 'no_project') return NOBODY.no_project;
  if (b.kind === 'other_member') return `${agent} is next in line on ${b.owner ? `${agentName(b.owner)}'s` : 'its owner\'s'} cockpit.`;
  if (b.kind === 'waiting') return `Waiting on ${b.who}.`;
  if (b.kind === 'parked') return 'Parked: the runner starts it once it comes back.';
  return null;
}

/** What covers one open step, in words: "Atlas working", "checks back Fri 4 Dec 10:00", "waits on Kim". */
export function stepCoverText(step: StepCover, now: number): string {
  if (step.how === 'working') return `${agentName(step.who)} working`;
  if (step.how === 'checks_back') return step.at ? `${isDue(step.at, now) ? `due since ${when(step.at, now)}` : `checks back ${when(step.at, now)}`}` : 'checks back later';
  if (step.how === 'runner') return `${agentName(step.who)} next in line`;
  if (step.how === 'waits') return `waits on ${step.who?.replace(/^outside:/i, '') ?? 'someone'}`;
  if (step.how === 'parked') return 'parked';
  if (step.how === 'asked') return 'waits for you';
  if (step.how === 'steps') return 'waits on its own steps';
  return 'nobody on it';
}

/** A main task's open steps, in words: "Waiting on step “X” · Atlas working", "Waiting on 2 steps · Atlas working on “X”". */
export function stepsLine(task: Pick<BoardTask, 'steps'>, now: number): string {
  const first = task.steps?.open[0];
  if (!first) return 'Waiting on its sub-tasks';
  const n = task.steps?.open.length ?? 1;
  if (n === 1) return `Waiting on sub-task “${first.name}” · ${stepCoverText(first, now)}`;
  // What covers it comes before the name, so a card that cuts the line off still says it.
  return `Waiting on ${n} sub-tasks · ${stepCoverText(first, now)}${first.how === 'working' ? ' on' : ':'} “${first.name}”`;
}

/** The task has open steps: it cannot be closed, so the review's main button (Approve / Close task) is not offered. */
export const hasOpenSteps = (task: Pick<BoardTask, 'steps'> | undefined): boolean => (task?.steps?.open.length ?? 0) > 0;

/**
 * How a task says that something of it waits in the line. `first`: a free place is what it waits for. `also`: something
 * else comes first (a step, a person, its own steps), and the place is added. Null: nothing waits, or it needs the
 * person, is in review, worked on or closed and says only that.
 */
export function waitsInLine(task: BoardTask): 'first' | 'also' | null {
  if (!task.line || task.pending || task.turn === 'agent_working' || task.turn === 'review' || task.turn === 'done' || task.turn === 'parked') return null;
  if (task.reason === 'stopped' || task.place === 'not_running') return 'first';
  if (task.group === 'asked' || task.reason) return null;
  if (task.turn === 'agent_scheduled' && task.waitingOn?.kind !== 'outside') {
    const starts = task.group === 'runner' || task.group === 'routine' || task.group === 'mission' || task.group === 'at_time';
    const kind = task.runner?.kind;
    if (starts ? kind !== 'other_member' : task.group === 'blocked' && (kind === 'busy' || kind === 'held')) return 'first';
  }
  return 'also';
}

/** The line under a card's title: what is going on, in words, and where it stands in the waiting line. */
export function cardLine(task: BoardTask, now: number): string {
  const waits = waitsInLine(task);
  if (waits === 'first') return `${placeText(task.line!)}.`;
  const text = cardText(task, now);
  return waits === 'also' ? `${text.replace(/\.$/, '')}; ${placeShort(task.line!)}.` : text;
}

const CHECK_WHY_MAX = 160;

/**
 * What a session's check-back is to look at: its wake-up's why as the agent wrote it (end_turn check.why, or the
 * schedule tool's prompt). Null when it has none, or only the sentence the cockpit writes for a check without a why
 * (host domain/turn-end.ts checkPrompt), which says nothing about the task.
 */
export function checkWhy(schedule: Pick<TaskSchedule, 'at' | 'why'> | undefined): string | null {
  const why = schedule?.at ? schedule.why?.trim() : '';
  if (!why || /^The check you set with \w+ is due\./.test(why)) return null;
  // A schedule tool prompt can run long: its first line, cut at a word.
  const line = why.split('\n')[0].trim();
  return line.length <= CHECK_WHY_MAX ? line : `${line.slice(0, CHECK_WHY_MAX).replace(/\s+\S*$/, '')}…`;
}

function cardText(task: BoardTask, now: number): string {
  const agent = agentName(task.agent);
  // A run whose time has come is due, not a time in the past the agent "starts" at.
  const runs = (verb: string) => (isDue(task.nextRunAt, now) ? `${agent}'s run is due since ${when(task.nextRunAt, now)}` : `${agent} ${verb} ${when(task.nextRunAt, now)}`);
  if (task.pending?.kind === 'mode') return `${task.mode === 'autonomous' ? `Autonomous: ${agent} works on it on its own` : `With you: ${agent} works on it with you`}. You can undo this for a few seconds.`;
  // A review of a task whose schedule is on closes nothing: the host shows the task as still open.
  if (task.pending?.kind === 'review') return `${CLOSED_STATUSES.has(task.status) ? 'Closing as reviewed.' : 'Run approved.'} You can undo this for a few seconds.`;
  if (task.pending?.kind === 'end_schedule') return 'Ending its schedule and closing. You can undo this for a few seconds.';
  if (task.turn === 'agent_working') return workingLine(task, now);
  if (task.turn === 'review') return task.waitingOn?.why?.replace(/^Review:\s*/, '') || 'The result is ready for your review.';
  if (task.reason === 'step_dropped' || task.reason === 'no_project') return runnerLine(task) ?? NOBODY[task.reason];
  if (task.reason) return NOBODY[task.reason];
  if (task.place && task.place !== 'not_started' && task.place !== 'nobody') return PLACE_META[task.place].rule;
  if (task.group === 'asked' && task.waitingOn?.kind === 'do') return task.waitingOn.why ? `Your move: ${task.waitingOn.why.replace(/\.$/, '')}.` : 'Your move.';
  if (task.group === 'asked') return task.waitingOn?.why || `${agent} asked you something.`;
  if (task.group === 'blocked') return runnerLine(task) ?? `${agent} waits before it starts.`;
  // Waiting (decision task-waiting-column-means-waiting): on what, and when someone checks back.
  const checks = task.nextRunAt ? `; ${runs('checks back')}.` : '.';
  if (task.group === 'depends') return `${(runnerLine(task) ?? 'Waits for a sub-task it depends on.').replace(/\.$/, '')}${checks}`;
  if (task.group === 'steps') return `${stepsLine(task, now)}${checks}`;
  if (task.group === 'mission') {
    const why = checkWhy(task.schedule);
    const by = agentName(task.schedule?.by ?? task.agent);
    const at = isDue(task.nextRunAt, now) ? `${by}'s check is due since ${when(task.nextRunAt, now)}` : `${by} checks back ${when(task.nextRunAt, now)}`;
    return why ? `${at}: ${why.replace(/\.$/, '')}.` : `${at}.`;
  }
  if (task.turn === 'waiting_on_others') {
    const waits = sentence(waitText(task, task.owner));
    return task.nextRunAt ? `${waits}; ${runs('checks back')}.` : `${waits}.`;
  }
  if (task.turn === 'agent_scheduled' && task.waitingOn?.kind === 'outside') return `${sentence(waitText(task))}; ${runs('checks again')}.`;
  // Past its end (ends_at) the repeating times repeat no more; what is next then is its wake-up.
  if (task.group === 'routine') return `${isDue(task.schedule?.ends_at, now) ? 'Its repeating times have ended' : repeatsText(task.schedule)}. ${sentence(nextRunText(task.nextRunAt, now))}.`;
  if (task.group === 'at_time') return `${sentence(runs('starts'))}.`;
  if (task.group === 'runner') return runnerLine(task) ?? `${agent} is next in line for the runner.`;
  if (task.turn === 'done') return 'Closed.';
  return task.status === 'active' ? 'Your task, in progress.' : 'Your task.';
}

/** How a closed task ended, in a word. */
export const ENDED: Record<string, string> = { resolved: 'Done', invalidated: 'Dropped', superseded: 'Replaced' };

/**
 * The "now" point of a task's activity box (decision f2e826a6): who · state in `text`, the one time that goes with it
 * in `time`, a sentence the state needs besides (`note`), and when someone looks again where `text` does not say it
 * (`look`). A run says who works on it and where, a wait whom it waits on and since when, a parked task when it comes
 * back, a closed one how it ended; everything else says the board's sentence (cardLine). `parkedAt`: parkedUntil.
 */
export interface NowLine { text: string; time: string | null; note?: string; look?: string; blocking?: BoardTask }

/**
 * The open task a wait's why names by its title (an old blocker kept as an outside wait on the owner, note a357b885):
 * the longest title that stands in the why, not the task itself.
 */
export function blockingTask(why: string | undefined, self: Pick<BoardTask, 'id'>, tasks: readonly BoardTask[]): BoardTask | undefined {
  if (!why) return undefined;
  return tasks
    .filter((t) => t.id !== self.id && t.title.length > 6 && why.includes(t.title))
    .sort((a, b) => b.title.length - a.title.length)[0];
}

export function nowLine(task: BoardTask, viewer: string, now: number, parkedAt: string | null = null, tasks: readonly BoardTask[] = []): NowLine {
  const ended = ENDED[task.status];
  if (ended) return { text: ended, time: task.closedAt ? when(task.closedAt, now) : null };
  const agent = agentName(task.agent);
  // A wake-up said beside the state; the sentences of some groups already say their next run.
  const wake = task.schedule?.at ? checkBackText({ at: task.schedule.at, by: task.schedule.by ?? null }, viewer, now) : undefined;
  if (task.pending) return { text: sentence(cardText(task, now)), time: null };
  if (task.turn === 'agent_working') {
    const run = task.runs?.find((r) => r.state === 'running') ?? task.runs?.[0];
    const who = agentName(run?.agent ?? task.agent);
    if (task.group === 'stale' && run) return { text: `${who} has gone silent`, time: `since ${when(run.lastActivityAt, now)}`, note: 'It may have crashed: open it or run it again.', look: wake };
    if (run && !run.here) return { text: `${who} is working on it`, time: `on ${agentName(run.member)}'s cockpit`, look: wake };
    return { text: `${who} is working on it`, time: null, look: wake };
  }
  if (task.turn === 'parked') {
    const by = task.waitingOn && task.waitingOn.who !== viewer ? ` by ${task.waitingOn.who}` : '';
    return { text: `Parked${by}`, time: parkedAt === 'open' ? 'no date' : parkedAt ? `back ${when(parkedAt, now)}` : null };
  }
  const w = task.waitingOn;
  const waits = task.turn === 'waiting_on_others' || (task.turn === 'agent_scheduled' && w?.kind === 'outside');
  if (waits && w && !task.heldReview && waitsInLine(task) !== 'first') {
    const kept = keptOutside(w, [viewer, task.owner]);
    const whom = w.who === viewer ? 'you' : w.who;
    const place = waitsInLine(task) === 'also' ? sentence(placeShort(task.line!)) : '';
    // A wait its owner keeps (an old blocker): its why is what it waits for, so it is the headline, never "someone
    // outside" (Dominik 2026-12-04); a task the why names is a link, the why stays under it.
    const blocking = kept ? blockingTask(w.why, task, tasks) : undefined;
    const why = w.why ? sentence(w.why.replace(/^Review:\s*/, '')) : '';
    const note = [kept && !blocking ? '' : why, place].filter(Boolean).join('; ');
    const checks = task.nextRunAt
      ? (isDue(task.nextRunAt, now) ? `${agent}'s check is due since ${when(task.nextRunAt, now)}` : `${agent} checks back ${when(task.nextRunAt, now)}`)
      : undefined;
    return {
      text: blocking ? 'Waits on' : kept ? (why ? `Waits: ${why}` : 'Waiting on someone outside') : task.mode === 'autonomous' ? `${agent} waits on ${whom}` : `Waiting on ${whom}`,
      ...(blocking ? { blocking } : {}),
      time: w.since ? `since ${when(w.since, now)}` : null,
      ...(note ? { note: `${note}.` } : {}),
      ...(checks ?? wake ? { look: checks ?? wake } : {}),
    };
  }
  if (task.group === 'mission' && task.nextRunAt) {
    const why = checkWhy(task.schedule);
    const by = agentName(task.schedule?.by ?? task.agent);
    return {
      text: isDue(task.nextRunAt, now) ? `${by}'s check is due` : `${by} checks back`,
      time: isDue(task.nextRunAt, now) ? `since ${when(task.nextRunAt, now)}` : when(task.nextRunAt, now),
      ...(why ? { note: `${sentence(why)}.` } : {}),
    };
  }
  const saysNextRun = waits || task.group === 'mission' || task.group === 'routine' || task.group === 'at_time';
  return { text: sentence(cardLine(task, now)), time: null, ...(wake && !saysNextRun ? { look: wake } : {}) };
}

/** The "next" point of the activity box: the agent's next step (statusLine.next) and when someone looks again. */
export function nextLine(task: Pick<BoardTask, 'statusLine'>, look: string | undefined): string | null {
  const parts = [task.statusLine?.next, look].filter((p): p is string => Boolean(p?.trim()));
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Who works on it and where: this cockpit's session, another member's, or one gone silent. */
function workingLine(task: BoardTask, now: number): string {
  const run = task.runs?.find((r) => r.state === 'running') ?? task.runs?.[0];
  const who = agentName(run?.agent ?? task.agent);
  if (task.group === 'stale' && run) return `${who} has been silent since ${when(run.lastActivityAt, now)}. It may have crashed: open it or run it again.`;
  if (run && !run.here) return `${who} is working on it, on ${agentName(run.member)}'s cockpit.`;
  return `${who} is working on it.`;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const two = (n: number) => String(n).padStart(2, '0');
const listed = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

const CRON_DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

/**
 * The values one cron field names (numbers, lists, ranges, steps), sorted; null when it is not such a field.
 * `names`: the field also takes these words for 0, 1, … (the weekday's SUN to SAT), as the host's parser does.
 */
function cronField(field: string, min: number, max: number, names: string[] | null = null): number[] | null {
  const value = (part: string): number => {
    const index = names ? names.indexOf(part.toUpperCase()) : -1;
    return index >= 0 ? index : /^\d+$/.test(part) ? Number(part) : NaN;
  };
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const pieces = part.split('/');
    if (pieces.length > 2) return null;
    const [range, stepText] = pieces;
    const step = stepText === undefined ? 1 : /^\d+$/.test(stepText) ? Number(stepText) : NaN;
    const ends = range.split('-');
    if (ends.length > 2) return null;
    const [from, to] = range === '*' ? [min, max] : ends.length === 2 ? [value(ends[0]), value(ends[1])] : [value(range), stepText === undefined ? value(range) : max];
    if (!(from >= min && to <= max && from <= to && step >= 1)) return null;
    for (let v = from; v <= to; v += step) values.add(v);
  }
  return [...values].sort((a, b) => a - b);
}

/** The step of minutes that go evenly through the whole hour from :00 (0, 5, 10 …); null for any others. */
function minuteStep(minutes: number[]): number | null {
  const step = 60 / minutes.length;
  return minutes.length > 1 && step > 1 && minutes.every((m, i) => m === i * step) ? step : null;
}

/**
 * A repeating time in words, as the host says it to a session (host domain/run-text.ts cronInWords): "on weekdays at
 * 08:00", "every day at 18:00 and 22:00", "every Monday and Thursday at 09:30", "on day 1 of every month at 07:00",
 * "every hour at :15". Null for a rule none of these fit: the caller shows the rule itself.
 */
export function cronWords(cron: string): string | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, day, month, weekday] = fields;
  const minutes = cronField(minute, 0, 59), hours = cronField(hour, 0, 23), days = cronField(day, 1, 31);
  // Sunday is 0 or 7.
  const weekdays = cronField(weekday, 0, 7, CRON_DAYS)?.map((d) => d % 7);
  if (!minutes || !hours || !days || !weekdays || month !== '*') return null;
  const step = minuteStep(minutes);
  if (step === null && minutes.length !== 1) return null;
  if (step !== null && hours.length < 24 && hours[hours.length - 1] - hours[0] !== hours.length - 1) return null;
  const everyHour = step !== null || hour === '*';
  if (!everyHour && hours.length > 6) return null;
  const at = step !== null
    ? `every ${step} minutes${hours.length < 24 ? ` between ${two(hours[0])}:00 and ${two(hours[hours.length - 1])}:${two(minutes[minutes.length - 1])}` : ''}`
    : everyHour ? `every hour at :${two(minutes[0])}` : `at ${listed(hours.map((h) => `${two(h)}:${two(minutes[0])}`))}`;
  let on: string;
  if (day === '*' && weekday === '*') on = everyHour ? '' : 'every day';
  else if (day === '*') {
    const set = [...new Set(weekdays)].sort((a, b) => a - b);
    if (set.length === 7) on = everyHour ? '' : 'every day';
    else if (set.join() === '1,2,3,4,5') on = 'on weekdays';
    else if (set.join() === '0,6') on = 'at the weekend';
    else on = `${everyHour ? 'on' : 'every'} ${listed(set.map((d) => WEEKDAYS[d]))}`;
  } else if (weekday === '*') {
    if (days.length > 4) return null;
    on = `on day ${listed(days.map(String))} of every month`;
  } else return null;
  return everyHour ? [at, on].filter(Boolean).join(' ') : `${on} ${at}`;
}

/** One repeating time as a line of its own: in words, else the rule itself. */
export const timeText = (cron: string): string => { const words = cronWords(cron); return words ? sentence(words) : cron; };

/**
 * The zone a schedule's repeating times are read in, named only when it is not the user's own (Settings): the times
 * are said as the schedule holds them, so in another zone the reader has to know which.
 */
export const scheduleZone = (schedule: TaskSchedule | undefined, zone: string = userTimeZone()): string | null =>
  schedule?.time_zone && schedule.time_zone !== zone ? schedule.time_zone : null;

/**
 * A repeating time's clock times in the user's zone ("21:00", "18:00 and 21:00"), as they are on the day of `day` (its
 * next run), when the schedule is read in another zone (UTC when it names none) and the rule has fixed times; null
 * otherwise, and for a zone this browser does not know. A time that falls on another day here says so.
 */
export function yourTimes(cron: string, schedule: TaskSchedule | undefined, day: number, zone: string = userTimeZone()): string | null {
  const other = schedule?.time_zone ?? 'UTC';
  const [minute, hour] = cron.trim().split(/\s+/);
  const minutes = cronField(minute ?? '', 0, 59), hours = cronField(hour ?? '', 0, 23);
  if (other === zone || !minutes || !hours || hour === '*' || minutes.length !== 1 || hours.length > 6) return null;
  try {
    const on = wallClock(day, other), after = wallClock(day + DAY_MS, other);
    return listed([...hours].sort((a, b) => a - b).map((h) => {
      // An hour the clocks skip that day is said as it is the day after.
      const at = zonedTime({ ...on, hour: h, minute: minutes[0] }, other) ?? zonedTime({ ...after, hour: h, minute: minutes[0] }, other)!;
      const shift = dayNumber(at, zone) - dayNumber(at, other);
      return `${clock(at, zone)}${shift === 0 ? '' : shift > 0 ? ' the next day' : ' the day before'}`;
    }));
  } catch {
    return null;
  }
}

/** A schedule's repeating times in words, one after the other; a rule the words do not fit shows as itself. */
export function repeatsText(schedule: TaskSchedule | undefined, zone: string = userTimeZone()): string {
  const crons = schedule?.crons ?? [];
  if (crons.length === 0) return 'Repeats';
  const other = scheduleZone(schedule, zone);
  return `Repeats ${crons.map((cron) => cronWords(cron) ?? `(${cron})`).join('; ')}${other ? ` (${other})` : ''}`;
}

// ---- Tasks page (Mine · Team · Routines) ----

export type TasksTab = 'mine' | 'team' | 'routines';
export type TasksLayout = 'board' | 'list';

/**
 * The Tasks page's picks (decisions 32f29f95, 3cf12fbc): the space (shared with the Inbox), the people Team and
 * Routines show (null: everyone), and board or list. Done is no column: it is a panel (doneOf, decision 7a67113b).
 */
export interface TaskFilter { spaceId: string | null; people: string[] | null; layout: TasksLayout }

/** The filter as the board can use it: a space the board no longer has falls back to All. */
export const resolveFilter = (f: TaskFilter, spaces: Board['spaces']): TaskFilter =>
  f.spaceId && !spaces.some((s) => s.id === f.spaceId) ? { ...f, spaceId: null } : f;

/** Mine: the viewer's own tasks and those nobody owns (they carry "No owner"). */
export const isMine = (task: Pick<BoardTask, 'owner'>, viewer: string): boolean => !task.owner || task.owner === viewer;

/** Who a task involves: its owner, its agent, and whoever runs a session on it (member and agent). */
const peopleOn = (task: Pick<BoardTask, 'owner' | 'agent' | 'runs'>): string[] =>
  [task.owner, task.agent, ...(task.runs ?? []).flatMap((r) => [r.member, r.agent ?? undefined])].filter((p): p is string => Boolean(p));

/** The people filter: everyone (null), or a task that involves one of the picked. */
export const inPeople = (task: Pick<BoardTask, 'owner' | 'agent' | 'runs'>, people: string[] | null): boolean =>
  people === null || peopleOn(task).some((p) => people.includes(p));

/** A task the tab and the filter keep: Mine by owner, Team and Routines by the people picked; in one space or all. */
export const inFilter = (task: BoardTask, viewer: string, f: TaskFilter, tab: TasksTab = 'mine'): boolean =>
  (tab === 'mine' ? isMine(task, viewer) : inPeople(task, f.people)) && (!f.spaceId || task.spaceId === f.spaceId);

/** Everyone the people filter can pick, people first, then agents, by name; the viewer is "You". */
export function peopleOf(board: Pick<Board, 'tasks' | 'spaces' | 'viewer'>): Array<{ id: string; kind: 'person' | 'agent' }> {
  const agents = new Set(board.spaces.flatMap((s) => s.agents));
  for (const t of board.tasks) { if (t.agent) agents.add(t.agent); for (const r of t.runs ?? []) if (r.agent) agents.add(r.agent); }
  const people = new Set<string>([board.viewer]);
  for (const t of board.tasks) { if (t.owner && !agents.has(t.owner)) people.add(t.owner); for (const r of t.runs ?? []) if (!agents.has(r.member)) people.add(r.member); }
  const byName = (a: string, b: string) => a.localeCompare(b);
  return [...[...people].sort(byName).map((id) => ({ id, kind: 'person' as const })), ...[...agents].sort(byName).map((id) => ({ id, kind: 'agent' as const }))];
}

/** The board's columns (decision 6430c890). */
export type BoardColumn = 'waiting' | 'running' | 'scheduled' | 'open' | 'parked' | 'done';
export const BOARD_COLUMNS: ReadonlyArray<{ key: BoardColumn; name: string; tip: string }> = [
  { key: 'waiting', name: 'Waiting', tip: 'Someone or something has the next move: you (an answer, a review, your OK, your own move, its agent waiting for you in the chat), someone else, its own sub-tasks, a sub-task it depends on, or what an agent checks back on. The card says on what, and when an agent checks back.' },
  { key: 'running', name: 'Running', tip: 'An agent session works on it right now, or a command it started still runs.' },
  { key: 'scheduled', name: 'Scheduled', tip: 'Waits on nothing: it starts at a time someone set, an agent picks it up when the runner has a free slot, or a task with you whose chat is closed comes back at its wake-up.' },
  { key: 'open', name: 'Open', tip: 'Not started yet, idle (its chats are closed), or autonomous with nothing to start it. A red ! says what is missing.' },
  { key: 'parked', name: 'Parked', tip: 'Its wait is snoozed: it comes back by itself at the date, on every device. Nothing runs meanwhile.' },
  { key: 'done', name: 'Done', tip: 'Closed as done in the last 7 days.' },
];
/** The board's columns; Done is not one of them, it slides in as a panel (decision 7a67113b). */
const BOARD_KEYS = BOARD_COLUMNS.map((c) => c.key).filter((k) => k !== 'done');
export const boardColumnName = (key: BoardColumn): string => BOARD_COLUMNS.find((c) => c.key === key)!.name;

/** An open task nobody touched for this long folds into Open's Backlog. */
export const BACKLOG_DAYS = 28;
/** Done reaches back this far. */
export const DONE_DAYS = 7;

/** When anything last happened on a task: its last change, a session's last activity, or its close. */
export function lastActive(task: Pick<BoardTask, 'updatedAt' | 'runs' | 'closedAt'>): number | null {
  const times = [task.updatedAt, task.closedAt, ...(task.runs ?? []).map((r) => r.lastActivityAt)]
    .map((t) => (t ? Date.parse(t) : NaN)).filter((t) => Number.isFinite(t));
  return times.length ? Math.max(...times) : null;
}

/** How long ago, in the UI's one form (lib/time age): "now", "5m ago", "3h ago" … */
export const agoShort = (at: number | null, now: number): string => age(at, now);

/**
 * A start time still to come: its next run or wake-up lies ahead, or what covers it is a time (a wake-up the agent
 * checks back at, or a set time). A task the viewer owns with a wake-up is Scheduled, not Open (Dominik's dev check
 * 2026-12-03).
 */
function startsLater(task: BoardTask, now: number): boolean {
  const ahead = (at: string | undefined | null) => Boolean(at) && Date.parse(at!) > now;
  return ahead(task.nextRunAt) || ahead(task.schedule?.at) || (task.coverage.ok && (task.coverage.how === 'at_time' || task.coverage.how === 'checks_back'));
}

/**
 * The column a task sits in, checked in this order: Done; a routine is on no board (only in Routines); Waiting
 * (a question, a review, your OK, a stop, someone else's move, its steps, a check-back: before a command that still
 * runs); Running; Scheduled (the runner's, or a start time still to come); Parked; Open. Null: on no board.
 */
export function boardColumnOf(task: BoardTask, now: number): BoardColumn | null {
  if (task.status === 'invalidated' || task.status === 'superseded') return null;
  if (task.turn === 'done' || task.status === 'resolved') return 'done';
  if (repeats(task)) return null;
  const turn = task.turn;
  // The viewer's turn that asks nothing (not started, idle, not running, nobody on it) is Open; its chat waiting for the
  // viewer (with you) is Waiting. An older host leaves out its place.
  const asks = turn === 'needs_you' && (task.place === 'with_you' || (!task.place && task.group !== 'own' && task.group !== 'nobody'));
  // Waiting means waiting: on a person, its own steps, a step it depends on, or a check-back (decision
  // task-waiting-column-means-waiting), also another member's task with no wait of its own.
  if (turn === 'review' || asks || turn === 'waiting_on_others') return 'waiting';
  if (turn === 'agent_working' || (task.commands?.length ?? 0) > 0) return 'running';
  if (turn === 'agent_scheduled') return 'scheduled';
  if (turn === 'parked') return 'parked';
  if (startsLater(task, now)) return 'scheduled';
  return 'open';
}

/**
 * A stalled step the viewer put off (Later on its Inbox item): when it comes back, 'open' for no date; null when it is
 * not put off. The host keeps that snooze on this cockpit, not on a wait, so the task's turn never says parked
 * (decision redesign-slice-3-inplace-build-choices): the Tasks page shows it under Parked all the same.
 */
export function putOffUntil(task: Pick<BoardTask, 'id' | 'spaceId'>, snoozed: readonly InboxItem[] | undefined): string | null {
  const item = (snoozed ?? []).find((i) => i.kind === 'stalled' && i.taskId === task.id && i.space === task.spaceId);
  return item?.until ?? null;
}

/**
 * When a card in Parked comes back (Dominik 2026-12-03: every Parked card says "back <date>" or "no date"): the
 * viewer's own put-off item of the task first (its until: a parked wait, a put-off stalled step), else what the host
 * says covers a parked task (coverage parked, at its snoozed_until; without a date it is parked with no date).
 * 'open' for no date; null when the board does not say (an older host, a task that is not parked).
 */
export function parkedUntil(task: Pick<BoardTask, 'id' | 'spaceId' | 'turn' | 'coverage'>, snoozed: readonly InboxItem[] | undefined): string | null {
  const own = (snoozed ?? []).find((i) => i.taskId === task.id && i.space === task.spaceId && i.until)?.until;
  if (own) return own;
  if (task.turn === 'parked' && task.coverage.ok && task.coverage.how === 'parked') return task.coverage.at ?? 'open';
  return null;
}

/** An open task nobody touched for BACKLOG_DAYS: folded at the end of Open, the Backlog (Dominik 2026-12-03). */
export function isBacklog(task: BoardTask, now: number): boolean {
  const at = lastActive(task);
  return at !== null && now - at > BACKLOG_DAYS * DAY_MS && boardColumnOf(task, now) === 'open';
}

/** Done in the last DONE_DAYS: the board's done tasks and the closed ones it keeps (resolved only), newest first. */
export function doneTasks(board: Pick<Board, 'tasks' | 'closed'>, now: number): BoardTask[] {
  const since = now - DONE_DAYS * DAY_MS;
  const seen = new Set<string>();
  const out: BoardTask[] = [];
  const add = (t: BoardTask) => { const key = `${t.spaceId}/${t.id}`; if (!seen.has(key)) { seen.add(key); out.push(t); } };
  for (const t of board.tasks) if (boardColumnOf(t, now) === 'done') add(t);
  for (const c of board.closed ?? []) {
    if (c.status !== 'resolved' || !c.closedAt || Date.parse(c.closedAt) < since) continue;
    add(closedAsTask(c));
  }
  return out.sort((a, b) => (lastActive(b) ?? 0) - (lastActive(a) ?? 0));
}

/** A column's tasks; Open also holds its Backlog, folded at its end and counted on its own. */
export interface BoardCol { key: BoardColumn; tasks: BoardTask[]; backlog: BoardTask[] }

/**
 * A tab's columns, as the filter keeps them: Waiting · Running · Scheduled · Open · Parked. Newest first; Scheduled
 * by when it starts. Done is the panel's (doneOf).
 */
export function boardColumns(board: Pick<Board, 'tasks' | 'closed' | 'viewer' | 'spaces'> & Partial<Pick<Board, 'snoozed'>>, f: TaskFilter, tab: TasksTab, now: number): BoardCol[] {
  const keep = (t: BoardTask) => inFilter(t, board.viewer, f, tab);
  const keys = BOARD_KEYS;
  const byColumn = new Map<BoardColumn, BoardTask[]>(keys.map((k) => [k, []]));
  for (const t of board.tasks) {
    const own = boardColumnOf(t, now);
    // A put-off stalled step is Parked unless an agent works on it.
    const key = own && own !== 'done' && own !== 'running' && putOffUntil(t, board.snoozed) ? 'parked' : own;
    if (key && key !== 'done' && keep(t)) byColumn.get(key)?.push(t);
  }
  const newest = (a: BoardTask, b: BoardTask) => (lastActive(b) ?? 0) - (lastActive(a) ?? 0);
  const starts = (t: BoardTask) => (t.nextRunAt ? Date.parse(t.nextRunAt) : Infinity);
  return keys.map((key) => {
    const all = byColumn.get(key) ?? [];
    if (key === 'scheduled') all.sort((a, b) => starts(a) - starts(b) || newest(a, b));
    else all.sort(newest);
    if (key !== 'open') return { key, tasks: all, backlog: [] };
    return { key, tasks: all.filter((t) => !isBacklog(t, now)), backlog: all.filter((t) => isBacklog(t, now)) };
  });
}

/** The Done panel of a tab (decision 7a67113b): done in the last DONE_DAYS, as the tab and the filter keep them, newest first. */
export const doneOf = (board: Pick<Board, 'tasks' | 'closed' | 'viewer'>, f: TaskFilter, tab: TasksTab, now: number): BoardTask[] =>
  doneTasks(board, now).filter((t) => inFilter(t, board.viewer, f, tab));

const WAIT_KIND: Record<string, string> = { question: 'Question', review: 'Review', do: 'Your move', stopped: 'Agent stopped' };

/**
 * The card's wait line in the Waiting column (decision a3aeda5f, note 961bcf1c): only what is to do, since the column
 * already says Waiting (Dominik 2026-12-04): "Your OK", "Question", "Review", "Your move" when it is the viewer's move,
 * "<Name>'s move" (" · review") when it is someone else's, an outside wait's why. `you`: green, it waits on the
 * viewer (or a review of the viewer's own task). Without a wait of a person (decision task-waiting-column-means-waiting):
 * its steps and what covers the first, the step it depends on, what a session checks back on, another member's move.
 * Null outside Waiting.
 */
export function cardWaiting(task: BoardTask, viewer: string, now: number = Date.now()): { text: string; you: boolean } | null {
  const w = task.waitingOn;
  if (task.group === 'steps' && (!w || task.heldReview)) return { text: sentence(stepsLine(task, now).replace(/^Waiting on /, '')), you: false };
  if (!w) {
    if (task.turn === 'review') return { text: 'Review', you: isMine(task, viewer) };
    if (task.group === 'depends') return { text: task.runner?.kind === 'depends' ? `Sub-task ${quoted(task.runner.title)}` : 'A sub-task it depends on', you: false };
    if (task.group === 'mission') return { text: checkWhy(task.schedule) ?? `${agentName(task.schedule?.by ?? task.agent)}'s check`, you: false };
    if (task.turn === 'waiting_on_others' && task.owner && task.owner !== viewer) return { text: `${agentName(task.owner)}'s move`, you: false };
    // Its chat is open and its agent waits for the viewer there (place with_you).
    if (task.place === 'with_you') return { text: 'With you', you: true };
    return null;
  }
  if (keptOutside(w, [viewer, task.owner])) return { text: w.why ? sentence(w.why) : 'Someone outside', you: false };
  if (w.who === viewer) return { text: w.kind === 'go' ? 'Your OK' : WAIT_KIND[w.kind ?? ''] ?? 'Your move', you: true };
  const review = w.kind === 'review';
  return { text: `${agentName(w.who)}'s move${review ? ' · review' : ''}`, you: review && task.owner === viewer };
}

/**
 * The red "!" on a card (decisions 7e319142, b4bcdaad): nobody owns it ("No owner"), its agent stopped, or nobody can
 * move it as it stands ("Nobody on it": no project for its agent, a step it waits for was dropped).
 * Never on the viewer's own task that is not started, idle or not running. stuckHelp says what each means.
 */
const STUCK = {
  no_owner: { note: 'No owner', help: 'No person owns this task (its assignee_ids are empty): open it and set an owner, or drop it.' },
  failed: { note: 'Agent stopped', help: NOBODY.stopped },
  nobody: { note: 'Nobody on it', help: PLACE_META.nobody.rule },
} as const;
type Stuck = { note: string; help: string };

function stuckOf(task: BoardTask): Stuck | null {
  if (CLOSED_STATUSES.has(task.status) || task.turn === 'done') return null;
  if (!task.owner) return STUCK.no_owner;
  if (task.group === 'failed') return STUCK.failed;
  if (task.group === 'nobody') return task.reason && task.reason !== 'stopped' ? { note: STUCK.nobody.note, help: NOBODY[task.reason] } : STUCK.nobody;
  return null;
}

export const stuckNote = (task: BoardTask): string | null => stuckOf(task)?.note ?? null;

/** What a card's red "!" note means, for its tooltip; null when it has none. */
export const stuckHelp = (task: BoardTask): string | null => stuckOf(task)?.help ?? null;

/** The card's status line: the task's own (no sentence made up), or "Command still running" (decision ac617fee). */
export function cardStatus(task: BoardTask, column: BoardColumn | null, now: number): string | null {
  if (column === 'running' && task.turn !== 'agent_working' && (task.commands?.length ?? 0) > 0) return 'Command still running';
  return task.statusLine ? readableTimes(task.statusLine.now, now) : null;
}

/** A text with the instants written into it (a journal note's "until 2026-12-07T02:00:00Z") said as a person does. */
export const readableTimes = (text: string, now: number): string =>
  text.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g, (iso) => when(iso, now) || iso);

/**
 * Who works on it, on a card (decisions ac617fee, 7e319142): another person first (its owner or whoever runs a
 * session on it), else its agent; never the viewer. Null: the viewer's own work, or nobody.
 */
export function workerOf(task: Pick<BoardTask, 'owner' | 'agent' | 'runs'>, viewer: string, agents: ReadonlySet<string>): { id: string; kind: 'person' | 'agent' } | null {
  const person = [task.owner, ...(task.runs ?? []).map((r) => r.member)].find((p) => p && p !== viewer && !agents.has(p));
  if (person) return { id: person, kind: 'person' };
  const agent = task.agent ?? (task.runs ?? []).find((r) => r.agent)?.agent ?? (task.owner && agents.has(task.owner) ? task.owner : undefined);
  return agent ? { id: agent, kind: 'agent' } : null;
}

/** The agents a board knows: every space's, and every task's agent. */
export const agentsOf = (board: Pick<Board, 'spaces' | 'tasks'>): ReadonlySet<string> =>
  new Set([...board.spaces.flatMap((s) => s.agents), ...board.tasks.map((t) => t.agent).filter((d): d is string => Boolean(d))]);

/**
 * The time on a card (decision 4da160c0): when anything last happened, as one short word; on a Scheduled card when
 * it starts, marked as ahead, or nothing when no time is known.
 */
export function boardTime(task: BoardTask, column: BoardColumn | null, now: number, putOff: string | null = null): { label: string; future: boolean; title: string } | null {
  // In Parked: when it comes back (parkedUntil), else its last activity when the board does not say.
  if (column === 'parked' && putOff) return putOff === 'open' ? { label: 'no date', future: false, title: 'Parked with no date' } : { label: `back ${when(putOff, now)}`, future: true, title: 'When it comes back' };
  if (column === 'scheduled') {
    // Never last activity here: when it starts (its next run, else its wake-up), or no time when the runner or its
    // steps start it.
    const at = task.nextRunAt ?? task.schedule?.at ?? (task.coverage.ok ? task.coverage.at : undefined);
    return at ? { label: when(at, now), future: true, title: 'When the agent starts' } : null;
  }
  // In Waiting with a check-back: when someone looks again (decision task-waiting-column-means-waiting).
  if (column === 'waiting' && task.nextRunAt && !repeats(task)) {
    return { label: isDue(task.nextRunAt, now) ? `due ${when(task.nextRunAt, now)}` : when(task.nextRunAt, now), future: !isDue(task.nextRunAt, now), title: 'When it checks back' };
  }
  const at = column === 'done' && task.closedAt ? Date.parse(task.closedAt) : lastActive(task);
  const label = agoShort(at, now);
  return label ? { label, future: false, title: column === 'done' ? 'When it closed' : 'Last activity' } : null;
}

/** A routine's row (decision e02ee820): next run, its rhythm, its last run in short, and whether that failed. */
export interface RoutineRow { task: BoardTask; next: string; running: boolean; at: number; repeats: string; last: string; failed: boolean }

/** The routines (tasks with repeating times) the filter keeps, by their next run: running first, paused and unknown last. */
export function routineRows(board: Pick<Board, 'tasks' | 'viewer'>, f: TaskFilter, now: number): RoutineRow[] {
  return board.tasks.filter((t) => repeats(t) && t.turn !== 'done' && inFilter(t, board.viewer, f, 'routines')).map((task) => {
    const running = task.turn === 'agent_working';
    const paused = Boolean(task.schedule?.paused);
    const next = running ? 'Running' : paused ? 'Paused' : task.nextRunAt ? when(task.nextRunAt, now) : '–';
    const at = running ? -Infinity : !paused && task.nextRunAt ? Date.parse(task.nextRunAt) : Infinity;
    const run = task.earlierRuns?.[0];
    const last = run ? (readableTimes(run.result?.trim() ?? '', now) || `${ENDED_HOW[run.endReason ?? ''] ?? 'ended'} ${when(run.endedAt ?? run.startedAt, now)}`.trim()) : '';
    const rhythm = repeatsText(task.schedule).replace(/^Repeats ?/, '');
    return { task, next, running, at, repeats: rhythm ? sentence(rhythm) : '', last, failed: task.group === 'failed' || run?.endReason === 'failed' || run?.endReason === 'crashed' };
  }).sort((a, b) => a.at - b.at || taskName(a.task).localeCompare(taskName(b.task)));
}

/** Results that needed nobody: done in the last day, autonomous with checkpoint none. */
export const fyi = (tasks: BoardTask[]) => tasks.filter((t) => t.turn === 'done' && t.mode === 'autonomous' && t.checkpoint === 'none');

/** Snooze times the Inbox offers: tomorrow 09:00 and next Monday 09:00, in the user's time zone. */
export function snoozeTimes(now: number, zone: string = userTimeZone()): { tomorrow: string; monday: string } {
  const today = wallClock(now, zone);
  const at9 = (days: number) => {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + days));
    const at = { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), minute: 0 };
    // 09:00 is never in a daylight-saving gap anywhere; 10:00 covers it all the same.
    return new Date(zonedTime({ ...at, hour: 9 }, zone) ?? zonedTime({ ...at, hour: 10 }, zone) ?? now).toISOString();
  };
  return { tomorrow: at9(1), monday: at9(((8 - today.weekday) % 7) || 7) };
}

/** The statuses of a task that is still open. */
export const OPEN_STATUSES: ReadonlySet<string> = new Set(['planned', 'active']);

/**
 * Start a session of the user's own on a task (POST /api/v1/tasks/<id>/start): the host binds the task and
 * queues the session; this page claims it and opens the pane, in the chat.
 * A refusal starts nothing; unknown (no answer, a server error, an unreadable answer) means the host may have
 * started the session, so the caller must not start another one.
 */
export type StartOutcome = { kind: 'started'; sessionId: string | null } | { kind: 'refused'; message: string } | { kind: 'unknown' };
export async function startTaskSession(task: { id: string; spaceId: string }, opts: { projectId?: string; prompt?: string; promptByUser?: boolean; title?: string; deskId?: string } = {}): Promise<StartOutcome> {
  try {
    const res = await fetch(`/api/v1/tasks/${encodeURIComponent(task.id)}/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spaceId: task.spaceId, ...opts }),
    });
    const body = await res.json().catch(() => null) as { sessionId?: string; error?: { code?: string; message?: string } } | null;
    if (res.ok) return { kind: 'started', sessionId: body?.sessionId ?? null };
    if (res.status < 500 && body?.error?.code) return { kind: 'refused', message: body.error.message ?? 'The cockpit host refused to start it.' };
    return { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

// ---- the task panel ----

/** A session's state as its tab names it, most in need of the viewer first (decision task-sessions-listed-by-attention). */
export type SessionState = 'needs input' | 'review' | 'silent' | 'working' | 'idle' | 'done';
export const SESSION_ORDER: Record<SessionState, number> = { 'needs input': 0, review: 1, silent: 2, working: 3, idle: 4, done: 5 };

/** What a session on the task is doing, from the task's wait on it, its run, and whether it is put away. */
export function sessionState(task: BoardTask, sessionId: string, archived: boolean, run: BoardRun | undefined): SessionState {
  if (task.waitingOn?.session_id === sessionId && !task.heldReview) return task.waitingOn.kind === 'review' ? 'review' : 'needs input';
  if (archived) return 'done';
  if (run?.state === 'stale') return 'silent';
  if (run?.state === 'running') return 'working';
  return 'idle';
}

/** "Waiting on" in one short line: whose move it is, a question count when the agent asked several, and since when. */
export function waitingLine(task: BoardTask, viewer: string): string {
  const w = task.waitingOn;
  if (!w) return '';
  if (keptOutside(w, [viewer, task.owner])) return w.why ? `Outside · ${w.why}` : 'Outside';
  const who = w.who === viewer ? 'You' : w.who;
  const parts = (w.why ?? '').split(' · ').filter(Boolean);
  if (w.who === viewer && w.kind === 'question' && parts.length > 1) return `${who} · ${parts.length} questions from ${agentName(task.agent)}`;
  if (w.who === viewer && w.kind === 'review') return `${who} · a result to review`;
  if (w.who === viewer && w.kind === 'do') return w.why ? `Your move · ${w.why}` : 'Your move';
  return w.why ? `${who} · ${w.why}` : who;
}

/**
 * A task's mode (decisions task-mode-term-autonomous-with-you, task-agent-and-mode-fields): autonomous, its agent works on
 * it on its own (the runner starts it and it stops at the checkpoint); with you, the agent works on it with its owner.
 * One action switches it: Switch to autonomous… or Switch to with you.
 */
export type TaskMode = 'autonomous' | 'with_you';
export const taskMode = (task: Pick<BoardTask, 'mode'>): TaskMode => (task.mode === 'autonomous' ? 'autonomous' : 'with_you');

/** The mode in words, for the chip next to who works on it: "autonomous" or "with you". */
export const modeWords = (task: Pick<BoardTask, 'mode'>): string => (taskMode(task) === 'autonomous' ? 'autonomous' : 'with you');

/** The name a session's task has until the work is clear (host domain/task-title.ts PLACEHOLDER_TITLE). */
const PLACEHOLDER_TITLE = /^session-\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/;

/** Switch to autonomous is offered on a task with a name; a goal it lacks is given in the Autonomous dialog. */
export const canGoAutonomous = (task: Pick<BoardTask, 'title' | 'displayTitle'>): boolean => hasName(task);
/** The task has a name of its own, not the one a session's task starts with. */
export function hasName(task: Pick<BoardTask, 'title' | 'displayTitle'>): boolean {
  return !PLACEHOLDER_TITLE.test(task.title) || Boolean(task.displayTitle?.trim());
}

/** The one filled button of a task's panel, by what the task needs of the viewer. */
export type MainAction = 'done' | 'accept_review' | 'again' | 'start' | 'bring_back' | 'allow';
/** The main buttons with a fixed name. A review's is named by what it does (reviewButton): Approve or Close task. */
type FixedMain = Exclude<MainAction, 'accept_review'>;
const MAIN_LABEL: Record<FixedMain, string> = { done: 'Done', again: 'Try again', start: 'Start', bring_back: 'Resume', allow: 'Allow' };

/** What the panel offers right under Now: at most one filled button, the quiet ones beside it, and what they do in a line. */
export interface PanelBar {
  main: MainAction | null;
  label: string;
  decide: boolean;
  /** The decide button's name: Let <the task's agent> decide. */
  decideLabel: string;
  gotIt: boolean;
  /** Later, and whether it may be without a date. */
  later: boolean;
  noDate: boolean;
  effect: string;
}

/** What names one Inbox row among a task's: its wait, or a stalled step's key. */
export const askKey = (item: Pick<InboxItem, 'waitId' | 'key'>): string => item.waitId ?? item.key;

/**
 * The viewer's own Inbox item of a task, live or parked: the row it was opened from (`ask`, its wait's id), the one of the
 * session it was opened on, else the first of the list (the host's order) that is still live.
 */
export function ownItem(task: Pick<BoardTask, 'id' | 'spaceId' | 'turn'>, board: Pick<Board, 'inbox' | 'snoozed'>, opened: { ask?: string; sessionId?: string } = {}): { item: InboxItem; parked: boolean } | null {
  const of = (items: InboxItem[], parked: boolean) => items.filter((i) => i.taskId === task.id && i.space === task.spaceId).map((item) => ({ item, parked }));
  const all = [...of(board.inbox, false), ...of(board.snoozed, true)];
  return (opened.ask && all.find((o) => askKey(o.item) === opened.ask))
    || (opened.sessionId && all.find((o) => !o.parked && o.item.sessionId === opened.sessionId))
    // A parked ask stands for the task only when the task is parked: else its live state is the one to act on. A
    // put-off stalled step has no wait to park, so its put-off item stands for it: opened anywhere, it offers Resume.
    || all.find((o) => !o.parked || task.turn === 'parked' || o.item.kind === 'stalled') || null;
}

/** Nobody started it: the panel offers Start. An older host does not say where Now shows it. */
export const notStarted = (task: BoardTask): boolean => task.place === 'not_started' || (!task.place && task.status === 'planned' && task.turn === 'needs_you' && task.group !== 'asked' && task.group !== 'failed');

/**
 * A review's main button: its name and what it does in a line, both from what accepting the review does to the task.
 * `bound`: how many decisions and notes are tied to it; `others`: the viewer's other live asks on it.
 */
function reviewButton(task: BoardTask, viewer: string, now: number, bound: number, others: number): { label: string; effect: string } {
  switch (reviewOutcome(task)) {
    case 'run':
      return { label: 'Approve', effect: `Approves this run. The routine goes on${task.nextRunAt ? `: ${nextRunText(task.nextRunAt, now, 'next run')}` : ''}.` };
    case 'check': {
      const by = task.schedule?.by;
      return { label: 'Approve', effect: `Clears the review. ${by && by !== viewer ? `${agentName(by)} still checks back` : 'The task still comes back'} ${when(task.schedule?.at, now)}.` };
    }
    case 'close': {
      const rest = others > 0 ? ` Its ${others} other open ask${others === 1 ? '' : 's'} to you end${others === 1 ? 's' : ''} with it.` : '';
      return { label: 'Close task', effect: bound > 0 ? `Closes the task, and asks first which of the ${bound} decisions and notes tied to it stay valid.${rest}` : `Closes the task as done. You can undo for a few seconds.${rest}` };
    }
  }
}

/**
 * The panel's buttons for an open task. `bound`: how many decisions and notes are tied to it; `others`: the viewer's other
 * live asks on it; `elsewhere`: its session runs on another member's cockpit, so nothing here can speak to it.
 */
export function panelBar(task: BoardTask, own: { item: InboxItem; parked: boolean } | null, viewer: string, now: number, facts: { bound?: number; others?: number; elsewhere?: boolean; spaceAgent?: string } = {}): PanelBar {
  const agent = agentName(task.agent);
  // The agent told to decide: the task's, else the one this home binds in its space (as tellAgent does).
  const decider = task.agent ?? facts.spaceAgent;
  const decideLabel = `Let ${decider ? agentName(decider) : 'the agent'} decide`;
  const bar = (main: FixedMain | null, effect: string, rest: Partial<PanelBar> = {}): PanelBar =>
    ({ main, label: main ? MAIN_LABEL[main] : '', decide: false, decideLabel, gotIt: false, later: false, noDate: false, effect, ...rest });
  if (own?.parked) return bar('bring_back', 'Puts it back into your Inbox.');
  if (own) {
    const { item } = own;
    const asks = { gotIt: Boolean(item.waitId), later: true, noDate: true };
    if (facts.elsewhere && item.kind !== 'review' && item.kind !== 'stalled') return bar(null, 'Its session runs on another cockpit: answer it there.', item.kind === 'stopped' ? { later: true } : asks);
    if (item.kind === 'do') return bar(item.waitId ? 'done' : null, item.sessionId || task.mode === 'autonomous' ? `Tells ${agent} you did it, and ${task.mode === 'autonomous' ? agent : 'the agent'} goes on. The task stays open.` : 'Clears the reminder. No agent is on this task, so it stays with you.', asks);
    if (item.kind === 'review') {
      if (hasOpenSteps(task)) return bar(null, 'The review waits for its open sub-tasks.', asks);
      const { label, effect } = reviewButton(task, viewer, now, facts.bound ?? 0, facts.others ?? 0);
      return { ...bar(null, effect, asks), main: 'accept_review', label };
    }
    // A run that went silent (host domain/inbox.ts): no wait behind it, it clears once the run moves or ends.
    if (item.kind === 'stopped' && item.key.startsWith('silent:')) return bar(null, `Its run shows no sign of life: the cockpit it ran on may be gone. Write in its chat, or put it off.`, { later: true });
    if (item.kind === 'stopped') return bar(item.waitId ? 'again' : null, `${agent} continues and is told what failed.`, { later: true });
    if (item.kind === 'stalled') return bar('start', 'Opens the start window: the goal first, then who works on it.', { later: true });
    return bar(null, 'Write your answer in the chat.', { ...asks, decide: Boolean(item.waitId) });
  }
  // Another member's parked ask is theirs to end; a wait on someone outside is nobody's move, so its owner brings the task back.
  if (task.turn === 'parked') return task.waitingOn && task.waitingOn.who !== viewer && task.waitingOn.kind !== 'outside' ? bar(null, `Parked by ${task.waitingOn.who}.`) : bar('bring_back', 'Puts it back on the board.');
  // No ask of the viewer's: Later parks the whole task, its owner's call; not while its agent works on it.
  const park = task.owner === viewer && task.turn !== 'agent_working' ? { later: true, noDate: true } : {};
  if (notStarted(task)) return bar('start', 'Asks for the goal, then who works on it.', park);
  if (task.place === 'not_running') return bar('start', `${agent} works alone but nothing starts it. Start it, or set a time.`, park);
  if (task.place === 'with_you') return bar(null, `${agent} waits for you in the chat.`, park);
  if (task.place === 'idle') return bar(null, PLACE_META.idle.rule, park);
  if (task.place === 'nobody') return bar(null, PLACE_META.nobody.rule, park);
  // New channel addresses wait for the OK: given where the box says so, not under Schedule (same order as neededOf).
  if (task.needsOk) return bar('allow', 'Its messages wake the task from now on, and its repeating times and Run now go on.', park);
  // Park alone is no next step: the activity box keeps its own Next line.
  return bar(null, park.later ? '' : 'Nothing to do.', park);
}

/**
 * The agent meant when a task names none: the one this home binds in the space, else the space's first agent (a private
 * space holds one). Never another member's agent by brain order: in a shared space the first one may be theirs.
 */
export function ownAgent(space: Pick<Board['spaces'][number], 'agents' | 'agent'> | undefined): string | undefined {
  return space ? space.agent ?? space.agents[0] : undefined;
}

/** What the message box next to an open task says, by what the task needs of the viewer. */
export function messageHint(task: Pick<BoardTask, 'agent'>, own: { item: InboxItem; parked: boolean } | null, spaceAgent?: string): string {
  const agent = agentName(task.agent ?? spaceAgent);
  const kind = own && !own.parked ? own.item.kind : null;
  if (kind === 'question') return `Answer ${agent}…`;
  if (kind === 'review') return 'Ask for changes…';
  if (kind === 'stopped') return `Tell ${agent} what to do differently…`;
  if (kind === 'stalled') return `Write to start ${agent}…`;
  return `Message ${agent}…`;
}
