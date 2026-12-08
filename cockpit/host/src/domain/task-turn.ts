import type { RunnerBlock } from './runner-gate.js'
import { isParked } from './task-waits.js'

/**
 * Whose turn a task is, derived and never stored (decision whose-turn-derived-in-cockpit-host).
 * The brain holds the inputs (status, owner in assignee_ids, agent, mode, checkpoint, waiting_on);
 * the host knows the rest (a session working on it, a job's next run, the runner). Every view
 * and count reads turnOf, so "Needs you" means the same thing everywhere.
 *
 * Also here: coverage, which tells Plan whether an important task has a concrete next trigger,
 * and urgency, which orders Plan.
 */

export type Turn = 'needs_you' | 'review' | 'agent_working' | 'agent_scheduled' | 'waiting_on_others' | 'parked' | 'done'

/** v0.25: do is a step the person takes themselves (an agent asked for it, "Your move"): it is Needs you, asked. */
export type WaitKind = 'question' | 'go' | 'review' | 'stopped' | 'do' | 'outside'
export const WAIT_KINDS: readonly WaitKind[] = ['question', 'go', 'review', 'stopped', 'do', 'outside']

/**
 * Groups inside a turn, in the order the board shows them. Needs you: asked, failed, own, nobody. Waiting on
 * others, for what it waits on when no person is named: steps (its own open steps), depends (a step it depends on),
 * mission (a check-back a session set). Agent scheduled: routine, at_time, runner, blocked, and mission (a task with you
 * whose chat is closed, until its wake-up). Agent working: stale.
 */
export type TurnGroup = 'asked' | 'failed' | 'own' | 'nobody' | 'steps' | 'depends' | 'mission' | 'routine' | 'at_time' | 'runner' | 'blocked' | 'stale'

export type NobodyReason = 'stopped' | 'no_owner' | 'no_project' | 'step_dropped'

export interface WaitingOn {
  who: string
  kind?: string
  why?: string
  since?: string
  session_id?: string
  /** Parked until then (an ISO date) or "open" (domain/task-waits.ts). */
  snoozed_until?: string
  /** v0.25: when the step it asks for is due: a date (YYYY-MM-DD) or an instant. */
  due?: string
}

/** What the brain says about a task, read tolerantly. */
export interface TaskFacts {
  status: string
  /** The person who owns it: the first person in assignee_ids, else its author. */
  owner?: string
  /** Its agent (brain schema 27), in either mode. */
  agent?: string
  /** Its agent works on it on its own (mode autonomous). */
  autonomous?: boolean
  checkpoint?: string
  waitingOn?: WaitingOn
  priority?: string
  due?: string
  /** When it was resolved (its last update), for Done · 24 h. */
  closedAt?: string
  /**
   * One of its open steps was started (is active): a planned task with a step under way is in progress, not "Not
   * started" (decision runner-starts-steps-regardless-of-parent). Derived, never written to the brain.
   */
  stepStarted?: boolean
  /** It is autonomous with an open start request (domain/task-mode.ts): the runner is to start it, whatever its status. */
  requested?: boolean
  /**
   * For a planned autonomous task: why the runner does not start it (domain/runner-gate.ts runnerBlock), null when it
   * would. Left out, the task counts as next in line.
   */
  runner?: RunnerBlock | null
  /**
   * Its open steps (domain/step-cover.ts stepsSummary): how many, and whether every one is covered. While it has open
   * steps a review asked of the viewer is held back; with all of them covered it waits on its steps.
   */
  steps?: { open: number; covered: boolean }
}

/** What the host knows about a task right now. */
export interface LiveFacts {
  /** A session on the task is working. */
  working: boolean
  /** Sessions on the task that are not put away, working or not. */
  sessions: number
  /** The next run of its schedule (domain/task-schedule.ts nextRunOfSchedule), if any. */
  nextRunAt: string | null
  /** A run on it says running but nothing happened in it for an hour (domain/runs.ts STALE_MS): its host may be gone. */
  stale?: boolean
  /** With stale: when the silent run last showed a sign of life (empty when it never said). */
  staleSince?: string
  /** The task's schedule, which nextRunAt comes from: with a repeating time it is a routine, with a wake-up a session set for itself a mission. */
  schedule?: { at?: string; crons?: string[]; by_session?: string } | null
}

/** A routine: its schedule has repeating times. It is Agent scheduled whatever it waits on. */
const isRoutine = (live: LiveFacts): boolean => Boolean(live.schedule?.crons?.length)

/** A session set a wake-up to check back on it (a check), as against a start time someone set for it. */
const checksBack = (live: LiveFacts): boolean => Boolean(live.nextRunAt && live.schedule?.at && live.schedule.by_session)

export interface TurnResult {
  turn: Turn
  group?: TurnGroup
  reason?: NobodyReason
}

export const DONE_WINDOW_MS = 24 * 60 * 60 * 1000

/** A waiting_on without a kind (written before kinds existed) reads as a review when its why says so. */
export function waitKind(w: WaitingOn): WaitKind {
  if (w.kind && (WAIT_KINDS as readonly string[]).includes(w.kind)) return w.kind as WaitKind
  return /^review\b/i.test(w.why ?? '') ? 'review' : 'question'
}

/**
 * The wait is the viewer's move: it names them and is not of kind outside. An outside wait is never the viewer's
 * move, and its `who` has one of two meanings:
 *   - the person keeping an eye on it, while someone its why names has the next move (waits the task-state migration
 *     wrote: it put the task's owner there);
 *   - the one being waited on, by name or handle: someone outside the space, or another member or agent (waits an
 *     end_turn call wrote, domain/turn-end.ts deriveTurn).
 * Readers tell them apart by the task's owner: a who that is the owner is the keeper.
 */
export function isViewersMove(w: WaitingOn | undefined, viewer: string): boolean {
  return !!w && w.who === viewer && waitKind(w) !== 'outside'
}

/** Its most urgent wait is a review asked of the viewer, held back while steps are open. */
export const isHeldReview = (task: Pick<TaskFacts, 'steps' | 'waitingOn'>, viewer: string): boolean =>
  (task.steps?.open ?? 0) > 0 && task.waitingOn?.who === viewer && waitKind(task.waitingOn) === 'review'

/**
 * The task's turn for `viewer` (the person looking), or null when it is off the board: closed
 * longer than a day ago, or dropped.
 */
export function turnOf(task: TaskFacts, live: LiveFacts, viewer: string, now: number): TurnResult | null {
  if (task.status === 'invalidated') return null
  if (task.status === 'resolved') {
    const at = task.closedAt ? Date.parse(task.closedAt) : NaN
    return Number.isFinite(at) && now - at <= DONE_WINDOW_MS ? { turn: 'done' } : null
  }
  const w = task.waitingOn
  // Parked (decision task-parking-is-a-snoozed-wait): its wait is snoozed, and the most urgent wait is only parked when
  // every wait is. It is parked for every viewer, until its date; nothing runs meanwhile. Past the date it comes back.
  if (w?.snoozed_until && isParked(w, now)) return { turn: 'parked' }
  const openSteps = (task.steps?.open ?? 0) > 0
  // A review asked while steps are open is held back: the task comes back for review once the last step closes
  // (application/steps-done.ts).
  const held = isHeldReview(task, viewer)
  const wait = held ? undefined : w
  const kind = wait ? waitKind(wait) : null
  if (wait && wait.who === viewer && kind === 'review') return { turn: 'review' }
  if (live.working) return { turn: 'agent_working' }
  const mine = isViewersMove(wait, viewer)
  if (live.stale && !mine) return { turn: 'agent_working', group: 'stale' }
  // A failed run is its own group in Needs you: the agent stopped and someone has to run it again or change the plan.
  if (mine) return kind === 'stopped' ? { turn: 'needs_you', group: 'failed', reason: 'stopped' } : { turn: 'needs_you', group: 'asked' }
  // Decision task-waiting-column-means-waiting: a task that waits is Waiting on others and says on what, also when a
  // check-back is set (its card adds when). Agent scheduled keeps routines, start times someone set, and the runner.
  // Nothing on it waits on the viewer, and every open step is covered: it waits on its steps.
  if (openSteps && task.steps!.covered) return { turn: 'waiting_on_others', group: 'steps' }
  const routine = Boolean(task.autonomous && live.nextRunAt && isRoutine(live))
  // Someone outside has the next move, whether or not someone checks back on it.
  if (kind === 'outside') {
    if (routine) return { turn: 'agent_scheduled', group: 'routine' }
    // Autonomous, to start (an open request, no check-back): an outside wait does not hold the runner back
    // (domain/runner-gate.ts), so the runner starts the agent to work on it.
    if (task.autonomous && !live.nextRunAt && task.requested) return runnerTurn(task.runner ?? null)
    return { turn: 'waiting_on_others' }
  }
  if (wait && wait.who) return { turn: 'waiting_on_others' }
  if (routine) return { turn: 'agent_scheduled', group: 'routine' }
  // A session set a check-back on it and nothing else waits: it waits for what that session checks then. A task of the
  // viewer's own that nobody is on is theirs to move otherwise; no owner comes first.
  // A task with you comes back at any wake-up, whoever set it: its agent or its owner checks back then (C1 of the
  // task-system review). While its chat is open it is in progress and waits for that check; with its chat closed nothing
  // runs until then, so it is scheduled (Dominik 2026-12-08: Waiting is for what is in progress). For an autonomous one a
  // check-back a session set waits; a time someone set is when it starts (below).
  if (!task.autonomous && live.nextRunAt && task.owner === viewer) return live.sessions > 0 ? { turn: 'waiting_on_others', group: 'mission' } : { turn: 'agent_scheduled', group: 'mission' }
  if (task.autonomous && checksBack(live)) return { turn: 'waiting_on_others', group: 'mission' }
  if (task.autonomous) {
    if (live.nextRunAt) return { turn: 'agent_scheduled', group: 'at_time' }
    // The runner starts a task once per request. Without one (it ran, it was reopened, its schedule ended) and with no
    // session working, nothing starts it: it is its owner's to start again (placeOf: not_running). Sessions are only
    // known on this machine: in a shared space the agent may work on the owner's machine, so for anyone else it is the
    // owner's.
    if (!task.requested) {
      if (!task.owner) return { turn: 'needs_you', group: 'nobody', reason: 'no_owner' }
      return task.owner !== viewer ? { turn: 'waiting_on_others' } : { turn: 'needs_you', group: 'own' }
    }
    return runnerTurn(task.runner ?? null)
  }
  if (!task.owner) return { turn: 'needs_you', group: 'nobody', reason: 'no_owner' }
  if (task.owner !== viewer) return { turn: 'waiting_on_others' }
  return { turn: 'needs_you', group: 'own' }
}

/**
 * Where the board shows a task that is the viewer's turn without anyone having asked:
 *   - not_started: planned, nobody started it;
 *   - with_you: with you, a session on it is open and between its turns: its agent waits for the viewer in the chat;
 *   - idle: with you, every session on it is closed: nobody is on it until the viewer opens its chat;
 *   - not_running: autonomous, but nothing starts it (no open request, no time);
 *   - nobody: nobody can move it as it stands (no owner, no project for its agent, a step it waits for was dropped).
 * Its turn stays needs_you. A task with a wait or a failed run has no place: it is where its turn puts it.
 */
export type Place = 'not_started' | 'with_you' | 'idle' | 'not_running' | 'nobody'

export function placeOf(task: Pick<TaskFacts, 'status' | 'stepStarted' | 'autonomous'>, turn: TurnResult | null, live: Pick<LiveFacts, 'sessions'>): Place | undefined {
  if (turn?.turn !== 'needs_you') return undefined
  const fresh = task.status === 'planned' && !task.stepStarted
  if (turn.group === 'nobody') return fresh ? 'not_started' : 'nobody'
  if (turn.group !== 'own') return undefined
  if (task.autonomous) return 'not_running'
  if (live.sessions > 0) return 'with_you'
  return fresh ? 'not_started' : 'idle'
}

/** A planned autonomous task's turn from the runner's reason not to start it (or none). */
function runnerTurn(block: RunnerBlock | null): TurnResult {
  if (!block || block.kind === 'other_member') return { turn: 'agent_scheduled', group: 'runner' }
  if (block.kind === 'no_project') return { turn: 'needs_you', group: 'nobody', reason: 'no_project' }
  // A step it depends on that was dropped, replaced or is gone never resolves: someone has to change the plan.
  if (block.kind === 'depends' && (block.status === null || block.status === 'invalidated' || block.status === 'superseded')) {
    return { turn: 'needs_you', group: 'nobody', reason: 'step_dropped' }
  }
  // A step it depends on is still open: it waits on that step.
  if (block.kind === 'depends') return { turn: 'waiting_on_others', group: 'depends' }
  if (block.kind === 'cap' || block.kind === 'held' || block.kind === 'busy') return { turn: 'agent_scheduled', group: 'blocked' }
  // waiting, scheduled and not_runner_work are read before the runner is asked; should one come through, it is next in line.
  return { turn: 'agent_scheduled', group: 'runner' }
}

// ---- Plan: coverage and urgency ----

export type CoverageGroup = 'ask' | 'review' | 'due' | 'high' | 'blocked' | 'idle' | 'nofollow' | 'stopped' | 'owner' | 'mine'

export type Coverage =
  | { ok: true; how: 'working' | 'at_time' | 'checks_back' | 'runner' | 'parked' | 'steps'; at?: string }
  | { ok: false; group: CoverageGroup; reason?: NobodyReason }

export const DUE_SOON_DAYS = 14

const DAY_MS = 24 * 60 * 60 * 1000
export const daysUntil = (due: string, now: number) => Math.floor((Date.parse(`${due.slice(0, 10)}T00:00:00Z`) - now) / DAY_MS)

/**
 * Whether something will move the task without the viewer: a session working, a job's next run,
 * or the runner would start it. Otherwise the group says what has to happen.
 */
export function coverageOf(task: TaskFacts, live: LiveFacts, viewer: string, now: number): Coverage {
  const t = turnOf(task, live, viewer, now)
  if (t?.turn === 'parked') return { ok: true, how: 'parked', ...(task.waitingOn?.snoozed_until && task.waitingOn.snoozed_until !== 'open' ? { at: task.waitingOn.snoozed_until } : {}) }
  if (live.working) return { ok: true, how: 'working' }
  if (t?.group === 'steps') return { ok: true, how: 'steps' }
  if (t?.group === 'asked') return { ok: false, group: 'ask' }
  if (t?.turn === 'review') return { ok: false, group: 'review' }
  if (t?.reason === 'stopped') return { ok: false, group: 'stopped', reason: t.reason }
  const othersMove = Boolean(task.waitingOn?.who) && !isViewersMove(task.waitingOn, viewer)
  // Waits on someone outside but its agent is next in line to start: the runner moves it.
  if (!live.nextRunAt && othersMove && task.autonomous && task.requested && t?.turn === 'agent_scheduled') return { ok: true, how: 'runner' }
  // A wait with a check-back checks back; a time without a wait starts it, unless a session set it to check back.
  if (live.nextRunAt) return othersMove || t?.group === 'mission' ? { ok: true, how: 'checks_back', at: live.nextRunAt } : { ok: true, how: 'at_time', at: live.nextRunAt }
  if (othersMove) return { ok: false, group: 'nofollow' }
  if (task.autonomous) {
    if (t?.group === 'nobody') return { ok: false, group: 'idle', reason: t.reason }
    if (t?.group === 'own') return { ok: false, group: 'mine' }
    return { ok: true, how: 'runner' }
  }
  if (!task.owner) return { ok: false, group: 'owner', reason: 'no_owner' }
  if (task.due && daysUntil(task.due, now) <= DUE_SOON_DAYS) return { ok: false, group: 'due' }
  if (task.priority === 'high') return { ok: false, group: 'high' }
  return { ok: false, group: 'mine' }
}

/** An important task for Plan's two boxes: asked, stopped, the viewer's own, due within two weeks, or high. */
export function isImportant(task: TaskFacts, live: LiveFacts, viewer: string, now: number): boolean {
  const t = turnOf(task, live, viewer, now)
  return t?.group === 'asked' || t?.turn === 'review' || t?.reason === 'stopped' || t?.group === 'own'
    || (Boolean(task.due) && daysUntil(task.due!, now) <= DUE_SOON_DAYS) || task.priority === 'high'
}

export const URGENCY = {
  asked: 1000,
  needsYou: 300,
  dueBase: 400,
  duePerDay: 20,
  high: 150,
  normal: 20,
  active: 10,
} as const

/** How urgent a task is for Plan's order: a question first, then the viewer's turn, a near due date, priority. */
export function urgencyOf(task: TaskFacts, live: LiveFacts, viewer: string, now: number): number {
  const t = turnOf(task, live, viewer, now)
  return (t?.group === 'asked' ? URGENCY.asked : 0)
    + (t?.turn === 'needs_you' ? URGENCY.needsYou : 0)
    + (task.due ? Math.max(0, URGENCY.dueBase - daysUntil(task.due, now) * URGENCY.duePerDay) : 0)
    + (task.priority === 'high' ? URGENCY.high : task.priority === 'normal' ? URGENCY.normal : 0)
    + (task.status === 'active' ? URGENCY.active : 0)
}
