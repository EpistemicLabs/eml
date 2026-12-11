import type { ProviderId } from './agent-provider.js'
import type { WorkerStatus } from './session-attention.js'
import type { DueCron, DueWake, ScheduleFacts } from './task-schedule.js'
import type { ToolProfile } from './tool-profile.js'

/**
 * The local record of a scheduled task, and its runs (jobs.json version 2, job-store.ts).
 *
 * A task holds its schedule in the brain (its schedule field, domain/task-schedule.ts): when it runs, what a run is
 * for and whether it is paused are read from the task. What only this machine needs sits here, ONE record per task
 * with the task's id as its id — so a session's ledger entry (jobId), the channel bridge's routes, push tags, grants
 * and the limited-profile lookup name the task. It keeps:
 *
 *   - where the schedule stands on this cockpit: the cursor the repeating times are due after, the wake-up it fired
 *     last, how many runs it started and how many failed in a row;
 *   - the user's per-machine settings: who hears of a run, the limited switch and lent tools, the tool profile, the
 *     reply mode per channel, where a new session of the task starts;
 *   - the channel triggers (mail, Slack, WhatsApp) the bridge wakes the task for.
 *
 * A record is made when the host first sees a schedule on a task it fires, and when the schedule tool or the user
 * sets one of those settings. It goes when the task has no schedule this cockpit fires, no channel trigger and no open
 * run (recordKeeping below, which also says what stays: a limit set on it). Each wake is a run (JobRun), kept as the
 * task's history under the record's id; it goes with the record.
 */

/** A channel trigger (the bridge's; not fired by the scheduler). `match` is the bridge's to read. */
export type ChannelTrigger = { type: 'mail' | 'slack' | 'whatsapp'; match: unknown[] }

export type ReplyChannel = 'mail' | 'slack' | 'whatsapp'

/** What the user may lend a limited job for a while. */
export type GrantTool = 'chrome' | 'SendMessage'
export const GRANT_TOOLS: readonly GrantTool[] = ['chrome', 'SendMessage']

export interface JobGrant {
  tool: GrantTool
  until: string
  reason: string | null
}

/** The grants still running at `now`. */
export const activeGrants = (job: { grants?: JobGrant[] }, now: number): JobGrant[] =>
  (job.grants ?? []).filter((grant) => Date.parse(grant.until) > now)
export type ReplyMode = 'send' | 'draft'

/** Who hears of a run: only when someone is needed (review, question, failed), always, or never. */
export type JobNotify = 'needs-me' | 'always' | 'never'

export interface Job {
  /** The task's id: one record per task. */
  id: string
  /** The brain space it runs in; null = the main space. */
  spaceId: string | null
  /** The brain task it belongs to: the same as `id`. */
  taskId: string
  /** The session that set it up; null when the user or the cockpit did. */
  createdBy: string | null
  createdAt: string
  updatedAt: string
  /** The channels that wake the task besides its schedule. */
  triggers: ChannelTrigger[]
  /** The project a new session of the task starts in; null: the task's own (its scope's project). */
  projectId: string | null
  /** The provider a new session of the task starts with; absent: the project's default. */
  provider?: ProviderId
  /** What its sessions may use: copied from its maker when it was made, never wider. */
  toolProfile: ToolProfile | null
  /**
   * The MCP servers its runs need, by name (e.g. mixpanel). Before a run starts the cockpit checks their sign-ins
   * (domain/sign-in-gate.ts): with one missing the run does not start and the task's owner is asked to sign in.
   * Absent or empty: nothing is checked.
   */
  needs?: string[]
  /** Per channel: send freely or draft for review (the bridge enforces it). */
  reply: Partial<Record<ReplyChannel, ReplyMode>>
  /**
   * A run limit a stored or migrated record carries; nothing else sets one. The runs it has left are afterRuns less
   * runCount (runsLeft), and no run changes them: afterRuns moves along with runCount. The next pass acts on it and
   * takes it off (application/job-runner.ts dropRunLimit).
   */
  end?: { afterRuns: number } | null
  notify: JobNotify
  /** Why the cockpit paused the task's schedule (failures in a row); null when it did not. The pause itself is on the task. */
  pausedReason: string | null
  /**
   * New channel addresses wait for the user's OK; until then the record holds what it fires from outside the task's
   * sessions: the channel does not wake the task, Run now is refused, and the repeating times do not fire (nothing of
   * them is made up after the OK). The wake-up still fires: a session set it. Only the user clears it, never a session.
   */
  pendingApproval?: boolean
  /**
   * Limited (the user's switch): its sessions get no shell, no messages to other sessions, of the space's MCP servers
   * only the brain, and the schedule tool for their own task only (application/limited-job-scope.ts); web tools stay.
   * A record starts free; only the user limits it, never a session.
   */
  limited?: boolean
  /** Tools the user lent a limited job for a while; a grant ends at `until` or when its session reports done. */
  grants?: JobGrant[]
  /** Repeating times are due after it (ISO); set to "now" when the schedule is first seen, so past times never fire. Null: not seen yet. */
  cursor: string | null
  /** The wake-up (`at`) fired last, set when a run that carries it got to a session: it fires once, also when the brain write that clears it failed. */
  firedWake: string | null
  /**
   * A repeating time continues the session the last run started instead of starting a new one (domain/firing-order.ts).
   * Absent or false, the default: every run starts a new session.
   */
  sameSession?: boolean
  /** The session the last run of a repeating time or Run now started: the one `sameSession` continues. */
  runSession?: string
  /** When its last run started; null before the first. */
  lastRunAt: string | null
  /** Runs started or waiting to start, over its whole life. */
  runCount: number
  /** Failed runs in a row. */
  failures: number
}

/** The runs a record's run limit has left; null: it has none. 0: used up. */
export const runsLeft = (record: Pick<Job, 'end' | 'runCount'> | undefined): number | null =>
  (record?.end ? Math.max(0, record.end.afterRuns - record.runCount) : null)

/** The record with so many runs left on its run limit. */
export const withRunsLeft = (record: Job, left: number): Job => ({ ...record, end: { afterRuns: record.runCount + left } })

/**
 * A record as stored. A run limit without a number is none. `runsLeft` without `end` becomes a limit with runs left, at
 * least one: it cannot say which repeating times it was for, so it never ends any. A record with `end`, also null, keeps
 * it. `runsLeft` is never stored.
 */
export function readRecord(stored: Job & { runsLeft?: unknown }): Job {
  const { runsLeft: left, end, ...rest } = stored
  const record: Job = { ...rest, runCount: rest.runCount ?? 0 }
  if (end === undefined) return Number.isFinite(left) ? withRunsLeft(record, Math.max(1, left as number)) : record
  return { ...record, end: Number.isFinite(end?.afterRuns) ? end : null }
}

/** A new record for a task, with nothing set: every setting at its default, the schedule not seen yet. */
export function newRecord(task: { id: string; spaceId: string | null }, at: string, by: string | null = null): Job {
  return {
    id: task.id, spaceId: task.spaceId, taskId: task.id, createdBy: by, createdAt: at, updatedAt: at,
    triggers: [], projectId: null, toolProfile: null, reply: {}, notify: 'needs-me', pausedReason: null,
    cursor: null, firedWake: null, lastRunAt: null, runCount: 0, failures: 0,
  }
}

export type RunStatus =
  /** Due; starts when there is room (or at nextAttemptAt, after a busy target). */
  | 'waiting'
  /** Being started or delivered; a host restart in this state retries once. */
  | 'starting'
  /** The session has it. */
  | 'started'
  /** Its session ended its turn; `outcome` says how. */
  | 'finished'
  | 'failed'
  /** Due too long ago to still run: the cockpit was down, or there was no room for it. */
  | 'missed'
  /** A repeating time that never ran: its previous run had not started, the next time was close when it could, its schedule was paused or the time taken off, or its task closed. */
  | 'skipped'

export interface JobRun {
  id: string
  /** The record's id: the task's (a run from before schema 24 that ended with its job keeps that job's id). */
  jobId: string
  /** What fired it. */
  trigger: 'schedule' | 'manual' | ReplyChannel
  /** Its run number in the job (1 = the first). */
  number: number
  dueAt: string
  createdAt: string
  status: RunStatus
  attempts: number
  nextAttemptAt: string | null
  /** The session it woke or started. */
  sessionId: string | null
  startedAt: string | null
  finishedAt: string | null
  /** How the session said it stood at the end; null when it said nothing. */
  outcome: WorkerStatus | null
  /** Why it failed, was skipped or missed, or waits. */
  note: string | null
  /** It waits for the task's working session, since when; absent once that is over. */
  heldSince?: string
  /** It waited for a working session and is free to start: times that come due meanwhile still join it. */
  released?: boolean
  /** The last session of the task here that it waited for, kept afterwards: its text names it. Absent when only a session elsewhere worked. */
  waitedFor?: string
  /** Since when something other than room keeps it from starting (a busy session, an unreadable task); absent: nothing does. */
  blockedSince?: string
  /** Its session was started for this run (a new one); absent or false: a session that existed got it as a message. */
  newSession?: boolean
  /** A channel event's key; the same key never wakes the job twice. */
  idempotencyKey?: string
  /** What a channel event says (counts, never content); the woken session reads it after the header. */
  message?: string
  /** For a run the schedule fired: the times that came due, so the run's text names them whenever it starts. */
  fired?: RunFired
  /**
   * The wake-up (its at) the text named that its session was given, set when the text is built for a start. Only that
   * wake-up has fired once the run has started: one that joined the run after the text was built is not in it.
   */
  saidWake?: string
}

/** What of a task's schedule one firing names (domain/task-schedule.ts dueOf): the wake-up and every repeating time due. */
export interface RunFired {
  wake?: DueWake
  crons?: DueCron[]
  /** The zone the schedule's times are read in; absent when it names none. */
  timeZone?: string
}

/** Limits on what sessions may schedule. */
export const JOB_LIMITS = {
  /** Open tasks with a schedule per space. */
  perSpace: 100,
  /** A task's repeating times fire at most this often, all of them together. */
  minGapMs: 5 * 60_000,
  /** A one-time run at most this far ahead. */
  maxAheadMs: 366 * 24 * 60 * 60_000,
  /** A repeating run due longer ago than this (the cockpit was down, or it found no room) is missed instead of run late. */
  lateLimitMs: 6 * 60 * 60_000,
  /** A run that waited for a working session is left out when the next regular time is closer than this. */
  nextCloseMs: 30 * 60_000,
  /** A run that waited for a working session starts once the task's sessions have been quiet this long. */
  quietMs: 2 * 60_000,
  /** A run kept from starting for this long by something other than room fails. Waiting for room never fails it. */
  retryWindowMs: 60 * 60_000,
  /** Failed runs in a row before the job pauses itself. */
  failuresToPause: 3,
  /** Runs the runner starts in one tick, each only with room for it. */
  startsPerTick: 2,
  /** Runs kept per job. */
  history: 100,
  nameChars: 60,
  goalChars: 500,
} as const

// Waits between attempts to start a run whose target was busy. A run that waits for room has none.
const RETRY_STEPS_MS = [1, 2, 5, 10, 20, 30].map((m) => m * 60_000)

export function retryDelay(attempts: number): number {
  return RETRY_STEPS_MS[Math.min(Math.max(attempts - 1, 0), RETRY_STEPS_MS.length - 1)]
}

/** The note of a run that waits for a place: for room, or for its turn. Stored runs are told by it, so its words stay. */
export const NO_ROOM = 'no room: too little free memory, or the running cap with every session busy'

/** The note of a run that waits for the task's working session. The page tells it by its words, so they stay. */
export const WAITS_FOR_SESSION = 'waits until the current session of the task is done'

/** It waits for the task's working session: asked about at every pass, and not in the waiting line, so it holds nobody up. */
export const waitsForSession = (run: Pick<JobRun, 'status' | 'heldSince'>): boolean => run.status === 'waiting' && run.heldSince !== undefined

/** It waits, or waited, for a working session and has not started: times that come due join it. */
export const takesTimes = (run: Pick<JobRun, 'status' | 'heldSince' | 'released'>): boolean => run.status === 'waiting' && (run.heldSince !== undefined || run.released === true)

/** How close the next regular time must be for a run that waited to be left out: half the interval for routines more often than hourly. */
export const closeToNext = (next: number, afterNext: number | null): number => Math.min(JOB_LIMITS.nextCloseMs, afterNext === null ? Infinity : (afterNext - next) / 2)

/** It waits for nothing but room: it is asked about at every pass, whatever nextAttemptAt says. */
export const waitsForRoom = (run: Pick<JobRun, 'status' | 'note'>): boolean => run.status === 'waiting' && run.note === NO_ROOM

/** A channel message the cockpit keeps until it can start: no run of the schedule, it skips no time and carries no wake-up. */
export const waitsInChannel = (run: Pick<JobRun, 'status' | 'idempotencyKey'>): boolean => run.status === 'waiting' && run.idempotencyKey !== undefined

/** When the run could first start: what it waited is counted from here, and the one that waited longest goes first. */
export const readySince = (run: Pick<JobRun, 'dueAt' | 'createdAt'>): number => Math.max(Date.parse(run.dueAt), Date.parse(run.createdAt))

/**
 * This cockpit holds it back: it waits for the user's OK, or the cockpit paused it after failures. A pause the user
 * set is on the task's schedule (schedule.paused), not here.
 */
export const isHeld = (job: Pick<Job, 'pendingApproval' | 'pausedReason'>): boolean => job.pendingApproval === true || job.pausedReason !== null

/**
 * What this cockpit's record says of a task's schedule (domain/task-schedule.ts runComingAt): the cursor and the
 * wake-up it fired, the due time of a run that waits to start or is being started, and whether its channel waits for
 * the user's OK. Nothing for a task without a record. It holds the task runner off the task, is the next-step check's
 * next run and the board's.
 */
export function scheduleFactsOf(record: Pick<Job, 'cursor' | 'firedWake' | 'pendingApproval'> | undefined, runs: readonly JobRun[]): ScheduleFacts {
  if (!record) return {}
  // While the record waits for the user's OK a waiting run of a repeating time alone is skipped, not started
  // (application/job-runner.ts attempt): it is no run coming up.
  const held = (run: JobRun) => record.pendingApproval === true && run.status === 'waiting' && run.trigger === 'schedule' && !run.fired?.wake
  const waiting = runs.find((run) => (run.status === 'waiting' || run.status === 'starting') && !held(run) && !waitsInChannel(run))
  return { cursor: record.cursor, firedWake: record.firedWake, waitingRunDueAt: waiting?.dueAt ?? null, ...(record.pendingApproval ? { needsOk: true } : {}) }
}

/** The mail addresses and domains a job listens on, as "address:x" / "domain:y". */
export function mailKeys(job: { triggers: ReadonlyArray<{ type: string; match?: unknown[] }> }): Set<string> {
  const keys = new Set<string>()
  for (const trigger of job.triggers) {
    if (trigger.type !== 'mail') continue
    for (const item of (trigger.match ?? []) as Array<Record<string, unknown>>) {
      if (item?.kind === 'address' && typeof item.address === 'string') keys.add(`address:${item.address.toLowerCase()}`)
      if (item?.kind === 'domain' && typeof item.domain === 'string') keys.add(`domain:${item.domain.toLowerCase()}`)
    }
  }
  return keys
}

/**
 * How long a record that was just made or changed is left as it is by a pass that finds no schedule on its task.
 * Whoever sets a schedule writes it to the task first and the record after it, but a pass may have read the tasks
 * before that write and come to the record after it: removed then, the record's settings (who hears of a run, the
 * project, the tools) would be lost. A pass reads the tasks about once a minute
 * (application/job-runner.ts), so a few minutes cover the pass under way and the reads that follow it.
 */
export const RECORD_GRACE_MS = 5 * 60_000

/** The record was made or changed within the grace: too new to be judged by a task read that may be older than it. */
export const isNewRecord = (record: Pick<Job, 'updatedAt'>, now: number): boolean => now - Date.parse(record.updatedAt) < RECORD_GRACE_MS

/** Where the task of a record stands when this cockpit fires no schedule of it: open, or closed (or gone). */
export type TaskStanding = 'open' | 'closed'

/**
 * What a pass does with the record of a task whose schedule it does not fire (application/job-runner.ts); the
 * record of one it fires is kept.
 *
 *   - `stopListening`: the task is closed, so nothing wakes it any more: its channel triggers, lent tools and a
 *     pending approval go, and a run that waits to start is skipped (application/end-task-record.ts).
 *   - `remove`: the record goes. For an open task that is when it has no schedule this cockpit fires, no channel
 *     trigger and no open run, and holds no limit the user or its maker set: a limited record and one with a tool
 *     profile stay while the task is open, so a schedule set later starts no session with more than was allowed.
 *     For a closed task it goes once no run of it is open (a waiting one is skipped first).
 *
 * The pass asks this only of a record that is not new (isNewRecord), when its task is open.
 */
export function recordKeeping(
  record: Pick<Job, 'triggers' | 'grants' | 'pendingApproval' | 'limited' | 'toolProfile' | 'needs'>, standing: TaskStanding, runs: readonly JobRun[],
): { stopListening: boolean; remove: boolean } {
  if (standing === 'closed') {
    const listens = record.triggers.length > 0 || (record.grants?.length ?? 0) > 0 || record.pendingApproval === true
    // A waiting run is skipped with the listening; one a session has goes on and keeps the record until it ends.
    return { stopListening: listens || runs.some((run) => run.status === 'waiting'), remove: !runs.some((run) => run.status === 'starting' || run.status === 'started') }
  }
  // What the task's runs need is kept like a limit: an autonomous task without a schedule names it here too.
  const limits = record.limited === true || record.toolProfile !== null || (record.needs?.length ?? 0) > 0
  return { stopListening: false, remove: record.triggers.length === 0 && !limits && !runs.some(isOpenRun) }
}

/** The note of a repeating time whose run still waited to start when its schedule was paused. */
export const PAUSED_BEFORE_START = 'its schedule was paused before it started'
/** Why a run by hand (Run now) cannot start: the task's previous run is open, a session of it works, its channel waits for the user's OK, or no session could start for it. */
export type RunNowRefusal = 'run_open' | 'task_working' | 'needs_approval' | 'no_project'

/** A run that has not come to an end: the next one waits for it. */
export const isOpenRun = (run: JobRun): boolean => run.status === 'waiting' || run.status === 'starting' || run.status === 'started'

/** The note of a run that was due when its schedule was ended and so never started. */
export const ENDED_BEFORE_START = 'its schedule was ended before it started'
/** The note of a run that was due when its task was closed some other way and so never started. */
export const CLOSED_BEFORE_START = 'its task was closed before it started'
/** How the note of a run that was left out begins. The page tells it by these words, so they stay. */
export const LEFT_OUT = 'left out'
/** The note of a repeating time whose task became another member's before its run started. */
export const MOVED_BEFORE_START = 'its task became another member\'s before it started'
/** The note of a repeating time whose task was parked before its run started. */
export const PARKED_BEFORE_START = 'its task was parked before it started'
/** The note of a repeating time that was taken off the schedule before its run started. */
export const REMOVED_BEFORE_START = 'its time was taken off the schedule before it started'
/** The note of a run by hand, or a wake-up, met by a session of the task in a turn (the four-line order, line a). */
export const SKIPPED_WORKING = 'a session of the task was working'
/** The note of a time that came due while the task's previous run still waited to start. */
export const SKIPPED_NOT_STARTED = 'the previous run had not started yet'
/** The note of a repeating time whose run still waited to start when the record came to wait for the user's OK. */
export const HELD_FOR_OK = 'the task waits for the user\'s OK: its repeating times do not run until it is given'
