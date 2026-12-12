import { randomUUID } from 'node:crypto'
import type { DeliveryOutcome } from '../domain/session-delivery.js'
import type { WorkerStatus } from '../domain/session-attention.js'
import {
  activeGrants, CLOSED_BEFORE_START, isHeld, isNewRecord, isOpenRun, JOB_LIMITS, newRecord, recordKeeping, readySince, retryDelay, waitsForRoom, waitsForSession,
  takesTimes, waitsInChannel, closeToNext, HELD_FOR_OK, LEFT_OUT, MOVED_BEFORE_START, PARKED_BEFORE_START, NO_ROOM, PAUSED_BEFORE_START, REMOVED_BEFORE_START, SKIPPED_NOT_STARTED, SKIPPED_WORKING, WAITS_FOR_SESSION,
  type GrantTool, type Job, type JobRun, type ReplyChannel, type RunFired, type RunNowRefusal, runsLeft, withRunsLeft,
} from '../domain/job.js'
import type { InLine } from '../domain/waiting-line.js'
import type { Place } from './start-line.js'
import { approvalOf, type ScheduleFields } from '../domain/task-mode.js'
import type { ToolProfile } from '../domain/tool-profile.js'
import { LONG_CONTEXT_TOKENS } from '../domain/own-session.js'
import { decideFiring, type Fired, type FiringFacts } from '../domain/firing-order.js'
import { firedText, openQuestionText, startedBy } from '../domain/run-text.js'
import { formatDuration, formatInZone } from '../domain/schedule.js'
import { isOpenTask, nameOfTask } from '../domain/schedule-tool.js'
import { firesHere, firingOf, type TaskFiring } from '../domain/task-owner.js'
import { clearWake, type DueCron, type DueWake, dueOf, hasSchedule, isReminder, nextRunOfSchedule, sameInstant, scheduleIsOff, scheduleOf, setCrons, setPaused } from '../domain/task-schedule.js'
import { waitKind } from '../domain/task-turn.js'
import { taskParked, waitsOf } from '../domain/task-waits.js'
import type { WakeOutcome } from '../domain/job-contract.js'
import type { NotificationInput, NotificationKind } from '../notifications.js'
import type { JobStore } from '../job-store.js'
import { taskProjectId } from '../project-registry.js'
import { endRunCount, endTaskRecord } from './end-task-record.js'
import type { ScheduleEdit, ScheduleWriteOptions } from './task-schedule-write.js'
import { stepPrompt } from './task-runner.js'
import { asksSignIn } from './sign-in-gate.js'
import type { SignInGap } from '../domain/sign-in-gate.js'

/** The note of a run that waits because a server it needs has no working sign-in. */
export const SIGN_IN_MISSING = 'no working sign-in for'

/**
 * Fires the tasks' schedules (decision task-schedules-live-in-the-brain). A task holds its schedule in the brain
 * (domain/task-schedule.ts); this cockpit fires the schedules of the tasks its member owns, and of the tasks no member
 * owns that it holds a record for (domain/task-owner.ts firingOf, the rule the jobs migration plans by too), and
 * keeps one local record per task (domain/job.ts) with what only it needs:
 * the cursor the repeating times are due after, the wake-up it fired last, the runs.
 *
 * Every tick it settles the runs whose session has answered and starts the waiting runs, oldest first, a few per
 * tick and each only while the machine has room: ten tasks due at 8:00 start one after another, not at once. Once a
 * minute it also derives what is due: it reads each space's open tasks (two lists per space, no read per task), and
 * for every task with a schedule it fires works out what is due against the task's record (dueOf). Several times due
 * at once are ONE firing that names all of them; a repeating time due longer ago than the late limit is recorded as
 * missed; the cursor moves before anything starts, so no time fires twice. A wake-up has fired once a run that carries
 * it got to a session: then it is remembered on the record and cleared on the task. The same read keeps the records: one is made when a schedule is first seen on a task of this member's
 * (its cursor is now, so no time of the past fires), and one goes by domain/job.ts recordKeeping; a closed task's
 * record stops listening first, and a record that was just made or changed is left as it is (domain/job.ts
 * RECORD_GRACE_MS).
 *
 * A wake-up names who it is for (schedule.by). An agent's is a run on the task, as below; a person's
 * is a reminder: a do wait for them with the wake-up's reason (their Inbox shows it as their move), and the wake-up is
 * used up. Every firing is recorded on the record and in the task's journal, never a silent no-op.
 *
 * What a firing does follows the four-line order (domain/firing-order.ts): a repeating time waits
 * while a session of the task works, as one run that the times due meanwhile join, until the task's sessions have been
 * quiet for JOB_LIMITS.quietMs; it is left out when the next regular time is close by then, and missed after the late
 * limit. Else it goes to the session that waits on an answer, else to the session that set the wake-up, else to a new
 * session. The wake-up is never skipped: while a session works it stays due and fires in
 * the first read where the order can give it to a session (said once in the log, and to the user once it has waited
 * an hour); while a run of the task waits to start it joins that run.
 * A repeating time that comes due while the task's previous run waits for room is skipped and recorded. A new session reads the prompt built from its task and a line naming what fired; a session that continues
 * reads that line alone (domain/run-text.ts).
 *
 * A run is written before anything is started, and is 'starting' while it is: a host restart in that state retries
 * it once. A new session's id is chosen before its start, so a restart can tell whether it got that far. A session
 * that is busy or a machine without room gets later attempts, up to an hour after the run was due (or was made, when
 * that was later: a wake-up that fires late); then the run
 * fails. Failures in a row pause the task's schedule (on the task, with the reason on the record) and tell the user.
 */

/**
 * Where a new session of a task starts: the record's project, else the task's own (the project of its scope), else
 * for a task of the space (scope global) the space's own folder; null when it has none, so no session can start for it.
 */
export function runProjectOf(record: Pick<Job, 'projectId'>, task: { scope?: string | null }): string | null {
  return record.projectId ?? taskProjectId(task.scope)
}

/** What came of trying to start a run. gone: its task is closed or gone. skipped: what fired does not run now, and the history says why. */
type Attempt = 'started' | 'retry' | 'no_room' | 'failed' | 'gone' | 'skipped'

/** Where a run's session stands. */
export type RunSessionState = 'queued' | 'working' | 'idle' | 'stopped'

/** A space as the runner needs it. `key` is what its records carry as spaceId: null for the main space. */
export interface RunnerSpace {
  key: string | null
  name: string
  /**
   * A shared brain: each member's cockpit fires its member's tasks (domain/task-owner.ts firingOf). null: the brain
   * server has not said yet. Then nothing fires in the space and none of its records is touched; the engine asks
   * again at every read (JobRunnerDeps.spaceKind).
   */
  shared: boolean | null
}

/** A task as the runner reads it from the brain. */
export interface RunnerTask {
  id: string
  title?: string | null
  content?: string
  status: string
  scope?: string
  ingested_by?: string | null
  properties?: {
    assignee_ids?: string[]
    schedule?: ScheduleFields | null
    checkpoint?: string
    mode?: string
    display_title?: string
    waits?: unknown
    waiting_on?: unknown
  } | null
}

export interface JobRunnerDeps {
  store: JobStore
  now?: () => number
  /** This cockpit's member (the config handle): it fires the schedules of the tasks this member owns. */
  me: string
  spaces(): RunnerSpace[]
  /**
   * The space's open tasks (planned and active) as its brain lists them, with their properties. Null: its brain
   * cannot be asked now, so the space is left alone this time.
   */
  openTasks(space: RunnerSpace): Promise<RunnerTask[] | null>
  /**
   * Whether the space is shared, asked of the brain server again: for a space whose kind the host does not know yet
   * (`shared` null). Null: still not known.
   */
  spaceKind?(space: RunnerSpace): Promise<boolean | null>
  /**
   * The people of a shared space (its brain's users); null: they could not be read. Asked only for a task nobody is
   * assigned to and this member did not write: whether a member owns it decides whose cockpit fires it.
   */
  members?(space: RunnerSpace): Promise<readonly string[] | null>
  /**
   * The task still has version 1 jobs that have not moved onto it. The migration (application/job-migration.ts)
   * builds its schedule from them and replaces what the task holds, so until they have moved nothing is derived for
   * it and its record is left alone. Only that task waits: a job that never moves (it has no task) holds nothing up.
   */
  waitsForMigration?(taskId: string): boolean
  /**
   * The tasks that still have version 1 jobs now (waitsForMigration for all of them at once). A pass takes this before
   * it reads a space's list: a task that had jobs then is not derived in that pass, also when they moved meanwhile,
   * since the list may hold the task as it was before the migration wrote it.
   */
  migratingTasks?(): ReadonlySet<string>
  /**
   * The jobs migration has not yet looked through this space for schedules the old mirror left on tasks without a job
   * (application/job-migration.ts). Until it has, no schedule is taken up by being seen: a task without a record is
   * left alone, so a left-over schedule never fires before it is removed. A task with a record goes on firing.
   */
  holdsFirstSight?(space: RunnerSpace): boolean
  /** One task as the brain has it now; null when it has none. Throws when the brain cannot be asked. */
  task(space: RunnerSpace, taskId: string): Promise<RunnerTask | null>
  /** A session this cockpit does not have works on the task right now (another member's run, domain/runs.ts). */
  workingElsewhere?(space: RunnerSpace, taskId: string): Promise<boolean>
  /**
   * This cockpit's sessions on the task that are not put away, newest first, each with whether it is in a turn and
   * whether it is linked to the task's record (its ledger entry names the record as its job: it was started for it,
   * so it is launched with the channel bridge's tools). A channel message only goes to a linked session.
   */
  sessionsOf(taskId: string): Array<{ sessionId: string; working: boolean; linked?: boolean; /** When its last turn ended, if that is known. */ turnEndedAt?: string | null }>
  /** Write an edit of the task's schedule to the brain, with a journal line (application/task-schedule-write.ts). */
  editSchedule(space: RunnerSpace, taskId: string, edit: ScheduleEdit, text?: ScheduleWriteOptions['text'], line?: Pick<ScheduleWriteOptions, 'kind' | 'data'>): Promise<void>
  /**
   * A person's wake-up fired (schedule.by names a person): a reminder. Adds a do wait for them with its reason, takes
   * the wake-up off the task and journals it, in one write (application/reminder.ts). Without it a person's wake-up
   * fires as an agent's does.
   */
  remind?(space: RunnerSpace, taskId: string, reminder: { at: string; who: string; why: string | null }): Promise<void>
  /**
   * The sign-in check before a run (application/sign-in-gate.ts): the gaps for the servers the record names; the do
   * wait that asks the task's owner to sign in; taking it off once they are back. A run with a gap waits (and fails
   * after the retry window), it never starts without them.
   */
  signIn?: {
    gaps(record: Job): Promise<SignInGap[]>
    ask(space: RunnerSpace, task: RunnerTask, gaps: readonly SignInGap[]): Promise<void>
    clear(space: RunnerSpace, task: RunnerTask): Promise<void>
  }
  /** A place for the run to start or resume a session, or null: it waits, for its turn or for room (application/start-line.ts). */
  place(run: InLine): Place | null
  /** queued: not started yet (no ledger entry); working: mid-turn; idle: runs, waiting for input; stopped. */
  sessionState(sessionId: string): RunSessionState
  /** It runs now: a message reaches it without starting anything. */
  sessionRuns(sessionId: string): boolean
  /** The status it gave at or after `since`, with its reason, if any. */
  statusSince(sessionId: string, since: string): { kind: WorkerStatus; reason: string | null } | null
  /** A message for a session; resumes a stopped one (application/deliver-message.ts). */
  deliver(sessionId: string, text: string, opts?: { /** The message answers nothing the session asked. */ keepAsk?: boolean }): Promise<DeliveryOutcome>
  /**
   * Start a new session of the task under `sessionId` with the text as its first prompt, in the record's project (the
   * task's own when it names none) and with the record's limits; returns why it could not, or null.
   */
  startWorker(record: Job, task: RunnerTask, sessionId: string, text: string): string | null
  /**
   * The project a new session of the task would start in (the record's, else the task's own); null: it has none, so
   * no session can start. Run now asks before it answers. Without it nothing is known beforehand.
   */
  projectOf?(record: Job, task: RunnerTask): string | null
  /** The limits a session was started with (its ledger entry's); null: none. */
  toolProfileOf?(sessionId: string): ToolProfile | null
  /** How many tokens the session's conversation fills; null: not known. Without it no session counts as very long. */
  contextTokensOf?(sessionId: string): number | null
  /** Lent tools went back (their time is up, or the session reported done): the host takes them from the session. */
  onGrantEnd?(record: Job, tools: GrantTool[]): void
  /** Tell the user (notifications.ts): a run that needs them, a failure, a pause. */
  notify(input: NotificationInput): void
  /**
   * Show it in the cockpit's review section: the task could not run, or its schedule paused itself. No session says
   * so itself, so one stands in (the task's newest run session, else whoever set the record up) as "Needs you".
   */
  flag(record: Job, text: string): void
  log(line: string): void
  /** The zone a time is told in when the schedule names none: the user's. */
  timeZone(): string
  /** How often the tasks are read to derive what is due; every tick settles and starts runs. Default: about once a minute. */
  deriveEveryMs?: number
}

const STATUS_WORDS: Record<WorkerStatus, string> = {
  done: 'done', review: 'finished, check the result', question: 'has a question for you', failed: 'failed',
}

const TICK_MS = 30_000
// A little under a minute: the tick that falls on the minute must not miss it by a few milliseconds.
const DERIVE_MS = 55_000
// A run's session that has stopped working this long without a status is finished all the same.
const SETTLE_MS = 90_000
// A run's session with no ledger entry this long after its start never will have one.
const QUEUED_LIMIT_MS = 24 * 60 * 60_000
// How long a channel event's key keeps the same event from waking the task again.
export const KEY_MEMORY_MS = 7 * 24 * 60 * 60_000
// A kept channel message that met an obstacle is tried again after this.
const PARK_MS = 60_000
/** A wake-up that has been due this long while a session of its task still works is told to the user, once. */
export const WAKE_WAIT_NOTICE_MS = 60 * 60_000
/** The journal line when repeating times go because a stored run limit is used up. */
const RUNS_USED_UP = 'Its repeating times ended after the runs they were set to have.'

/** A task in a log line: its id, never its name. */
const tagOf = (taskId: string): string => `task ${taskId.slice(0, 8)}`

/** What the record keeps of a run that started a new session for a repeating time or Run now: the session `sameSession` continues. */
const runSessionOf = (run: JobRun): Pick<Job, 'runSession'> =>
  (run.newSession && run.sessionId && (run.trigger === 'manual' || (run.trigger === 'schedule' && run.fired?.crons?.length)) ? { runSession: run.sessionId } : {})

/** The run in the waiting line. */
const placeOf = (run: JobRun): InLine => ({ key: run.id, since: readySince(run), kind: run.trigger === 'schedule' ? 'schedule' : run.trigger === 'manual' ? 'run' : 'channel', taskId: run.jobId })

export class JobRunner {
  private timer: NodeJS.Timeout | null = null
  private running: Promise<void> | null = null
  private readonly now: () => number
  /** When the tasks were last read; null: not yet. */
  private derivedAt: number | null = null
  /** What the last read said of the tasks that have a record: their name, and whether their schedule is paused. */
  private facts = new Map<string, { name: string; paused: boolean }>()
  /** Spaces whose kind was not known at the last read: said once in the log, not every minute. */
  private kindless = new Set<string | null>()
  /**
   * The wake-ups held back because a session of their task works (by task id): the wake-up it was said of in the
   * log, and whether the user was told. In memory only, nothing per pass: forgotten when the wake-up fires or leaves
   * the task; after a restart a wake-up still held back is said once more.
   */
  private heldWakes = new Map<string, { at: string; told: boolean }>()
  /**
   * When a session of the task was last seen working, or a held run was first seen (by task id): after a restart the
   * quiet time starts anew, so a session that is only being continued is not overtaken. In memory only.
   */
  private lastWorking = new Map<string, number>()
  /** Tasks whose runs elsewhere could not be read at the last look: said once in the log. */
  private unreadRuns = new Set<string>()
  /** Channel runs a wake is trying to start: the pass leaves them to it. */
  private waking = new Set<string>()
  /** Brain writes under way that the next pass waits for (a pause after failures). */
  private writes: Array<Promise<void>> = []

  constructor(private deps: JobRunnerDeps) {
    this.now = deps.now ?? Date.now
  }

  start(): void {
    this.recover()
    this.timer = setInterval(() => void this.tick(), TICK_MS)
    this.timer.unref()
    void this.tick()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** One pass; a pass already under way is joined, not doubled. */
  tick(): Promise<void> {
    if (!this.running) this.running = this.pass().finally(() => { this.running = null })
    return this.running
  }

  /** The task's name as the last read had it; "task <id>" before the first. */
  nameOf(taskId: string): string {
    return this.facts.get(taskId)?.name ?? `task ${taskId.slice(0, 8)}`
  }

  /**
   * The record holds still for the channel bridge: it waits for the user's OK, the cockpit paused it after failures,
   * or the task's schedule is paused (as the last read had it). Its route says so and its wakes answer retry.
   */
  held(record: Job): boolean {
    return isHeld(record) || this.facts.get(record.id)?.paused === true
  }

  /** Runs a restart cut off while starting: one more try each. */
  recover(): void {
    for (const run of this.deps.store.allRuns()) {
      if (run.status !== 'starting') continue
      // Its new session got far enough to exist: it has the prompt.
      if (run.sessionId && run.newSession && this.deps.sessionState(run.sessionId) !== 'queued') {
        this.saidWakeFired(run)
        this.update(run, { status: 'started', startedAt: run.startedAt ?? new Date(this.now()).toISOString() })
        const record = this.deps.store.get(run.jobId)
        if (record) this.deps.store.put({ ...record, ...runSessionOf(run) })
        continue
      }
      if (run.attempts >= 2 && run.idempotencyKey === undefined) this.failRun(run, 'cut off by a cockpit restart while starting')
      else this.update(run, { status: 'waiting', sessionId: null, nextAttemptAt: new Date(this.now()).toISOString(), blockedSince: undefined, note: 'retried after a cockpit restart' })
    }
  }

  /**
   * A run the owner started by hand (Run now), due at once. It follows the four-line order like a time: refused
   * while a session of the task works, and while the task's previous run is open. A paused schedule does not hold it.
   * A run that would need a new session on a task without a project is refused here, not started to fail.
   */
  async runNow(space: RunnerSpace, task: RunnerTask): Promise<JobRun | RunNowRefusal> {
    const now = this.now()
    const record = this.deps.store.get(task.id) ?? newRecord({ id: task.id, spaceId: space.key }, new Date(now).toISOString())
    if (record.pendingApproval) return 'needs_approval'
    if (this.deps.store.runs(task.id).some((run) => isOpenRun(run) && !waitsInChannel(run))) return 'run_open'
    const facts = await this.factsOf(space, task, { times: true, wake: null, message: false, repeats: true }, new Set())
    const decision = decideFiring(facts)
    if (decision.kind === 'skip') return 'task_working'
    if (decision.kind === 'start' && this.deps.projectOf && this.deps.projectOf(record, task) === null) return 'no_project'
    if (!this.deps.store.get(task.id)) this.deps.store.put(record)
    this.facts.set(task.id, { name: nameOfTask(task), paused: scheduleOf(task)?.paused === true })
    const run = this.addRun(task.id, 'manual', now)
    void this.tick()
    return run
  }

  /**
   * The owner resumed the task's schedule: it goes on from now (what fell due during the pause is not made up), a
   * pause the cockpit set after failures is over, and its count starts anew.
   */
  resumed(taskId: string): void {
    const record = this.deps.store.get(taskId)
    this.facts.set(taskId, { name: this.nameOf(taskId), paused: false })
    if (record && (record.pausedReason !== null || record.failures > 0 || record.cursor !== null)) {
      this.deps.store.put({ ...record, pausedReason: null, failures: 0, cursor: null, updatedAt: new Date(this.now()).toISOString() })
    }
  }

  /** The owner paused the task's schedule: the bridge's wakes answer retry from now, before the next read says so. */
  paused(taskId: string): void {
    this.facts.set(taskId, { name: this.nameOf(taskId), paused: true })
  }

  /**
   * A channel message for the task (the bridge's /v1 wake). It is never skipped: it goes to a session by the
   * four-line order now, or the bridge is told to try again. Only a session linked to the record gets it, an
   * existing one or the one started for it (also while a session without the bridge's tools works on the task):
   * `delivered` is answered for nothing else. refused: the task is closed or gone. A key seen in the
   * last 7 days is not woken for again.
   */
  async wake(record: Job, channel: ReplyChannel, message: string, key: string): Promise<WakeOutcome> {
    const space = this.spaceOf(record)
    if (!space) return 'refused'
    let task: RunnerTask | null
    try {
      task = await this.deps.task(space, record.taskId)
    } catch {
      return 'retry'
    }
    if (!task || !isOpenTask(task)) return 'refused'
    const paused = scheduleOf(task)?.paused === true
    this.facts.set(task.id, { name: nameOfTask(task), paused })
    if (isHeld(record) || paused) return 'retry'
    // Nothing fires in a space whose kind is not known: the bridge keeps the message.
    if (await this.kindOf(space) === null) return 'retry'
    const now = this.now()
    if (this.deps.store.seenKey(record.id, key, now - KEY_MEMORY_MS)) return 'delivered'
    // One message of a channel waits per task, the newest: the bridge folds what came since into it, and it keeps the
    // turn of the first one.
    const ofChannel = this.deps.store.runs(record.id).filter((r) => r.trigger === channel && r.idempotencyKey !== undefined)
    if (ofChannel.some((r) => this.waking.has(r.id))) return 'retry'
    const kept = ofChannel.find(waitsInChannel)
    if (kept) this.update(kept, { idempotencyKey: key, message })
    const run = kept ? this.current(kept) : this.addRun(record.id, channel, now, { idempotencyKey: key, message })
    const result = await this.startChannelRun(record, run, task)
    await this.flush()
    if (result === 'started') return 'delivered'
    if (result === 'gone') return 'refused'
    // Without room it keeps its turn in the line: the bridge's own tries grow rare and end. Once it started, the
    // bridge's next try is answered delivered. One that meets another obstacle at once is the bridge's to try again.
    if (result === 'retry' && !kept) this.drop(this.current(run))
    return 'retry'
  }

  /** The turn of a channel message the cockpit keeps: the bridge may have given it up by now, so nothing drops it. */
  private async channelTurn(record: Job, run: JobRun): Promise<Attempt> {
    if (this.held(record)) {
      this.park(run, 'its task is paused or waits for the user\'s OK')
      return 'retry'
    }
    return this.startChannelRun(record, run)
  }

  private async startChannelRun(record: Job, run: JobRun, task?: RunnerTask): Promise<Attempt> {
    this.waking.add(run.id)
    try {
      const result = await this.attempt(this.deps.store.get(record.id) ?? record, run, { once: true, ...(task ? { known: task } : {}) })
      if (result === 'started') {
        const now = this.now()
        this.deps.store.rememberKey(record.id, run.idempotencyKey!, new Date(now).toISOString(), now - KEY_MEMORY_MS)
      } else if (result === 'retry') this.park(this.current(run), 'its task or session cannot take it now')
      return result
    } finally {
      this.waking.delete(run.id)
    }
  }

  /** Out of the line for a moment, so it holds nobody up, and kept: no attempt counts against it. */
  private park(run: JobRun, why: string): void {
    this.update(run, { status: 'waiting', attempts: 0, sessionId: null, note: why, nextAttemptAt: new Date(this.now() + PARK_MS).toISOString() })
  }

  /** The runs that wait for a place. */
  waiting(): InLine[] {
    return this.deps.store.allRuns()
      .filter((run) => waitsForRoom(run) && this.deps.store.get(run.jobId) !== undefined)
      .map(placeOf)
  }

  private spaceOf(record: Pick<Job, 'spaceId'>): RunnerSpace | null {
    return this.deps.spaces().find((space) => space.key === (record.spaceId ?? null)) ?? null
  }

  /** The space is shared, local, or null: the brain server has not said, also when asked again now. */
  private async kindOf(space: RunnerSpace): Promise<boolean | null> {
    const shared = space.shared ?? (this.deps.spaceKind ? await this.deps.spaceKind(space).catch(() => null) : null)
    if (shared !== null) this.kindless.delete(space.key)
    else if (!this.kindless.has(space.key)) {
      this.kindless.add(space.key)
      this.deps.log(`[jobs] space ${space.key ?? 'main'}: the brain server has not said yet whether it is shared: nothing fires here until it has`)
    }
    return shared
  }

  private async flush(): Promise<void> {
    while (this.writes.length > 0) await Promise.all(this.writes.splice(0))
  }

  private async pass(): Promise<void> {
    const now = this.now()
    for (const record of this.deps.store.list()) {
      for (const run of this.deps.store.runs(record.id)) if (run.status === 'started') this.settle(record, run, now)
      const fresh = this.deps.store.get(record.id)
      // Expired grants leave the record; the session gets no tool from them anyway (activeGrants).
      if (fresh?.grants?.some((g) => Date.parse(g.until) <= now)) {
        const ended = fresh.grants.filter((g) => Date.parse(g.until) <= now).map((g) => g.tool)
        const kept = { ...fresh, grants: activeGrants(fresh, now) }
        this.deps.store.put(kept)
        this.deps.onGrantEnd?.(kept, ended)
      }
    }
    // A pause after failures is on the task before the tasks are read.
    await this.flush()
    if (this.derivedAt === null || now - this.derivedAt >= (this.deps.deriveEveryMs ?? DERIVE_MS)) {
      this.derivedAt = now
      for (const space of this.deps.spaces()) {
        try {
          await this.deriveSpace(space, now)
        } catch (err) {
          this.deps.log(`[jobs] space ${space.key ?? 'main'}: its schedules were not read: ${(err as Error).message}`)
        }
      }
    }
    let started = 0
    const waiting = this.deps.store.allRuns()
      .filter((run) => run.status === 'waiting' && (waitsForRoom(run) || Date.parse(run.nextAttemptAt ?? run.dueAt) <= now))
      .sort((a, b) => readySince(a) - readySince(b))
    for (const run of waiting) {
      if (started >= JOB_LIMITS.startsPerTick) break
      const record = this.deps.store.get(run.jobId)
      // The attempts before it took a while: it may have been ended meanwhile.
      if (!record || this.waking.has(run.id) || !this.isWaiting(run)) continue
      if (await (run.idempotencyKey === undefined ? this.attempt(record, this.current(run)) : this.channelTurn(record, this.current(run))) === 'started') started += 1
    }
    await this.flush()
  }

  /**
   * One space: what is due on the tasks this cockpit fires, and the space's records kept in step with their tasks.
   * A space whose tasks cannot be read, and one whose kind is not known (shared or local), is left as it is: nothing
   * fires and no record is touched. A task the list may hold as it was before a write is left for the next pass: one
   * whose version 1 jobs were still to move when the list was read, and one whose record changed after that.
   */
  private async deriveSpace(space: RunnerSpace, now: number): Promise<void> {
    const shared = await this.kindOf(space)
    if (shared === null) return
    // What holds before the list is read: a task whose jobs were still to move, or whose record changed after this
    // moment, may be written since and stand in the list as it was before. It waits for the next pass's list.
    const listedAt = this.now()
    const migrating = new Set(this.deps.migratingTasks?.() ?? [])
    const tasks = await this.deps.openTasks(space)
    if (!tasks) return
    const open = new Map(tasks.map((task) => [task.id, task]))
    // The members are read once, and only when a task needs them to say whose it is.
    let members: readonly string[] | null | undefined
    const firing = async (task: RunnerTask): Promise<TaskFiring> => {
      const quick = firingOf(shared, task, this.deps.me, null)
      if (quick !== 'unknown') return quick
      if (members === undefined) members = this.deps.members ? await this.deps.members(space).catch(() => null) : null
      return firingOf(shared, task, this.deps.me, members)
    }
    const newerThanList = (taskId: string) => {
      const record = this.deps.store.get(taskId)
      return record !== undefined && Date.parse(record.updatedAt) > listedAt
    }
    const waits = (taskId: string) => this.deps.waitsForMigration?.(taskId) === true || migrating.has(taskId) || newerThanList(taskId)
    const fired = new Set<string>()
    // One task that cannot be derived (a brain write that fails) does not hold up the others.
    const derive = async (task: RunnerTask) => {
      try {
        await this.deriveTask(space, task, now)
      } catch (err) {
        this.deps.log(`[jobs] ${tagOf(task.id)}: its schedule was not derived: ${(err as Error).message}`)
      }
    }
    const holds = this.deps.holdsFirstSight?.(space) === true
    for (const task of tasks) {
      if (!hasSchedule(task) || waits(task.id)) continue
      const known = this.deps.store.get(task.id) !== undefined
      // The migration still has to look through the space for left-over schedules: none is taken up by being seen.
      if (holds && !known) continue
      // A task no member owns fires only where a record of it is kept: seeing it makes none.
      if (!firesHere(await firing(task), known)) continue
      fired.add(task.id)
      await derive(task)
    }
    for (const record of this.deps.store.list()) {
      if ((record.spaceId ?? null) !== space.key || fired.has(record.id) || waits(record.id)) continue
      let task = open.get(record.id) ?? null
      // Not among the open tasks: closed, gone, or the list did not reach it. The task itself says which.
      if (!task) task = await this.deps.task(space, record.taskId)
      const isOpen = task !== null && isOpenTask(task)
      const whose = task && isOpen ? await firing(task) : null
      if (task && isOpen && hasSchedule(task) && whose && firesHere(whose, true)) {
        await derive(task)
        continue
      }
      // Whose task it is cannot be told now (the members did not come): its record is left as it is.
      if (whose === 'unknown') continue
      if (task) this.facts.set(record.id, { name: nameOfTask(task), paused: false })
      this.keep(record, isOpen ? 'open' : 'closed', now)
    }
  }

  /** A record whose task has no schedule this cockpit fires: it stops listening when the task is closed, and goes when nothing holds it. */
  private keep(listed: Job, standing: 'open' | 'closed', now: number): void {
    const { store } = this.deps
    this.heldWakes.delete(listed.id)
    // The record as it is now: what was changed since the pass listed it is neither judged old nor written over.
    let record = store.get(listed.id)
    if (!record) return
    // A run limit on the record goes: it never touches a schedule set later.
    if (record.end) {
      record = { ...record, end: null }
      store.put(record)
    }
    // Just made or changed: the schedule that came with it may be newer than this pass's read of the tasks.
    if (standing === 'open' && isNewRecord(record, now)) return
    if (recordKeeping(record, standing, store.runs(record.id)).stopListening) {
      endTaskRecord(store, record.id, now, this.deps.onGrantEnd, CLOSED_BEFORE_START)
      this.deps.log(`[jobs] ${tagOf(record.id)}: its task is closed, so nothing wakes it any more`)
    }
    const current = store.get(record.id)
    if (!current) return
    if (recordKeeping(current, standing, store.runs(record.id)).remove) {
      store.remove(record.id)
      this.facts.delete(record.id)
      this.deps.log(`[jobs] ${tagOf(record.id)}: its record is removed (${standing === 'closed' ? 'the task is closed' : 'no schedule, no channel, no open run'})`)
      return
    }
    // Without a schedule nothing was seen: one set later counts from then, its wake-up fires whatever fired before.
    if (current.cursor !== null || current.firedWake !== null) store.put({ ...current, cursor: null, firedWake: null, updatedAt: new Date(now).toISOString() })
  }

  /**
   * A record with a run limit (Job.end): it is taken off, paused or not. Used up: the repeating times go off the
   * task once its last run is over ('holds' until then), the wake-up stays. Runs left: the times go on, and the user
   * is told once, whatever the record's notify says; the journal line is what lasts. The brain comes first: a write
   * it refuses is tried again at the next read, and holds nothing else of the task up. 'ended': the pass is over.
   */
  private async dropRunLimit(space: RunnerSpace, task: RunnerTask, schedule: ScheduleFields, name: string): Promise<'none' | 'holds' | 'ended'> {
    const { store } = this.deps
    const record = store.get(task.id)
    const left = runsLeft(record)
    if (!record || left === null) return 'none'
    const crons = schedule.crons ?? []
    const drop = () => endRunCount(store, task.id, this.now())
    const past = schedule.ends_at !== undefined && this.now() > Date.parse(schedule.ends_at)
    if (crons.length === 0 || (left > 0 && past)) {
      drop()
      return 'none'
    }
    const sameCrons = (current: ScheduleFields | null) => {
      if (JSON.stringify(current?.crons ?? []) !== JSON.stringify(crons)) throw new Error('its repeating times changed since they were read')
      return current
    }
    if (left === 0 && store.runs(task.id).some((run) => isOpenRun(run) && !waitsInChannel(run))) return 'holds'
    const gone = `Was set to end after ${left} more run${left === 1 ? '' : 's'}. That limit no longer exists`
    const body = `${gone}: its repeating times go on until ${schedule.ends_at ? 'the end date of the schedule, or until you remove them on the task' : 'you remove them on the task'}.`
    // The line is there already when its write went through and the answer was lost: it is not written again.
    let said = false
    try {
      await this.deps.editSchedule(space, task.id, (current, read) => {
        // v0.29: a run_limit line names the runs that were left; one from before 29 got them in the migration
        said = Boolean(read.entries?.some((entry) => entry.kind === 'note' && entry.note_kind === 'run_limit' && entry.data?.left === left))
        return left === 0 ? setCrons(sameCrons(current), []) : sameCrons(current)
      }, left === 0 ? RUNS_USED_UP : () => (said ? null : body), left === 0 ? undefined : { kind: 'run_limit', data: { left } })
    } catch (err) {
      this.deps.log(`[jobs] ${tagOf(task.id)}: its run limit could not be taken off yet: ${(err as Error).message}`)
      return left === 0 ? 'holds' : 'none'
    }
    drop()
    if (left === 0) {
      this.deps.log(`[jobs] ${tagOf(task.id)}: its repeating times ended after the runs they were set to have`)
      return 'ended'
    }
    this.deps.notify({ kind: 'review', title: name, body, jobId: record.id, sessionId: null, spaceId: record.spaceId })
    this.deps.log(`[jobs] ${tagOf(task.id)}: its run limit is taken off, its repeating times go on`)
    return 'none'
  }

  /** What is due on one task this cockpit fires: missed times are recorded, and at most one firing becomes a run or is skipped. */
  private async deriveTask(space: RunnerSpace, task: RunnerTask, now: number): Promise<void> {
    const { store } = this.deps
    const at = new Date(now).toISOString()
    const schedule = scheduleOf(task)!
    const name = nameOfTask(task)
    this.facts.set(task.id, { name, paused: schedule.paused === true })
    // A wake-up that was held back and is off the task by now (cleared, or replaced by another) is forgotten.
    if (this.heldWakes.has(task.id) && !sameInstant(this.heldWakes.get(task.id)!.at, schedule.at)) this.heldWakes.delete(task.id)
    const runLimit = await this.dropRunLimit(space, task, schedule, name)
    if (runLimit === 'ended') return
    const stored = store.get(task.id)
    let record = stored ?? newRecord({ id: task.id, spaceId: space.key }, at)
    const save = () => {
      if (stored && JSON.stringify(stored) === JSON.stringify(record)) return
      store.put(stored ? { ...record, updatedAt: at } : record)
    }
    // The pause the cockpit set after failures is over once the schedule runs again, whoever resumed it.
    if (record.pausedReason !== null && !schedule.paused) record = { ...record, pausedReason: null, failures: 0 }
    if (record.firedWake !== null) {
      // The wake-up it fired is off the task: forgotten. Still on it: the write that clears it failed, so again.
      if (!sameInstant(record.firedWake, schedule.at)) record = { ...record, firedWake: null }
      else this.clearFiredWake(space, task.id, record.firedWake)
    }
    // Paused, or past its end with nothing left that was due before it: nothing is due, and what falls due meanwhile
    // is not made up once it runs again. The end is judged at the time a time was due (dueOf): the run due at the
    // end still starts when this pass comes just after it.
    const rests = () => {
      if (record.cursor !== null) record = { ...record, cursor: null }
      save()
    }
    if (schedule.paused) return rests()
    // A parked task runs nothing (domain/task-waits.ts taskParked): its repeating times hold as in a pause, and its
    // wake-up is not fired: it stays on the task and falls due when the task comes back.
    if (taskParked(task.properties, now)) return rests()
    const ended = scheduleIsOff(schedule, now)
    // A channel message that waits for its turn is no run of the schedule: it skips no time and carries no wake-up.
    const openRuns = store.runs(task.id).filter((run) => isOpenRun(run) && !waitsInChannel(run))
    // What is still to fire: the schedule, or with its run limit used up or the user's OK missing, its wake-up alone.
    let timed: typeof schedule | null = runLimit === 'holds' ? setCrons(schedule, []) : schedule
    if (!timed) {
      save()
      return
    }
    // Waiting for the user's OK holds what the record fires from outside the task's sessions: the channel, Run now and
    // the repeating times. The wake-up is not held (a session set it, not an outside sender). As in a pause, nothing
    // that falls due meanwhile is made up once the OK is given: the cursor is forgotten.
    const waitsForOk = record.pendingApproval === true
    if (waitsForOk && timed.crons?.length) {
      timed = setCrons(timed, [])
      if (!timed) return rests()
    }
    const due = dueOf(timed, record, now, JOB_LIMITS.lateLimitMs)
    if (ended && !due.firing && due.missed.length === 0) return rests()
    const cursor = waitsForOk ? null : due.cursor
    if (!sameInstant(cursor, record.cursor)) record = { ...record, cursor }
    const timeZone = schedule.time_zone
    for (const missed of due.missed) {
      const late = formatDuration(now - Date.parse(missed.dueAt))
      this.record(task.id, missed.dueAt, 'missed', `due ${late} ago while the cockpit was not running`, { crons: [missed], ...(timeZone ? { timeZone } : {}) })
      this.tell(record, 'missed', `Missed a run due ${late} ago while the cockpit was not running (cron "${missed.cron}"); the next one is on schedule.`)
      this.deps.log(`[jobs] ${tagOf(task.id)}: missed a run due ${missed.dueAt}`)
    }
    // The cursor first: a run is never made twice for the same repeating time.
    save()
    const firing = due.firing
    if (!firing) return
    const zoned = timeZone ? { timeZone } : {}
    const crons = firing.crons.length > 0 ? firing.crons : null
    // A wake-up in a run that waits for a working session: the wait is not left unseen.
    if (firing.wake && openRuns.some((run) => waitsForSession(run) && sameInstant(run.fired?.wake?.at, firing.wake!.at))) this.wakeHeldBack(record, name, firing.wake.at, now)
    // A wake-up that rides in a run which has not ended is not due again: that run brings it.
    const dueWake = firing.wake && !openRuns.some((run) => sameInstant(run.fired?.wake?.at, firing.wake!.at)) ? firing.wake : null
    // A person's wake-up is a reminder: it goes into their Inbox, and no session is started for it.
    const reminder = dueWake && this.deps.remind && isReminder(dueWake.by, { me: this.deps.me, owners: task.properties?.assignee_ids }) ? dueWake : null
    const wake = reminder ? null : dueWake
    // The times that are due are in the history or in a run before anything is waited for: a stop or a failed write
    // in between loses none of them, the cursor is past them already.
    if (openRuns.some((run) => run.status !== 'started')) this.joinOrSkip(task.id, openRuns, crons, wake, zoned)
    else if (crons) {
      // Whether a session of the task works is asked when the run is tried (attempt): then it waits for it.
      const dueAt = Math.min(...crons.map((c) => Date.parse(c.dueAt)), ...(wake ? [Date.parse(wake.at)] : []))
      const run = this.addRun(task.id, 'schedule', dueAt, { fired: { ...(wake ? { wake } : {}), crons, ...zoned } })
      this.deps.log(`[jobs] ${tagOf(task.id)}: run ${run.number} is due`)
    } else if (wake) {
      const facts = await this.factsOf(space, task, { times: true, wake: { bySession: wake.bySession }, message: false }, new Set())
      // It carries a reason, like a message: never skipped. Not marked as fired, it is due again at the next read.
      if (decideFiring(facts).kind === 'skip') this.wakeHeldBack(record, name, wake.at, now)
      else {
        const run = this.addRun(task.id, 'schedule', Date.parse(wake.at), { fired: { wake, ...zoned } })
        this.deps.log(`[jobs] ${tagOf(task.id)}: run ${run.number} is due`)
      }
    }
    if (reminder) await this.remind(space, task.id, record, reminder, zoned)
  }

  /** A run of the task has not started yet: what came due meanwhile joins it, or is skipped and recorded. */
  private joinOrSkip(taskId: string, openRuns: readonly JobRun[], crons: DueCron[] | null, wake: DueWake | null, zoned: { timeZone?: string }): void {
    const held = openRuns.find(takesTimes)
    if (held && crons) this.joinTimes(held, crons, zoned)
    else if (crons) {
      const dueAt = crons.map((c) => c.dueAt).sort()[0]
      this.record(taskId, dueAt, 'skipped', SKIPPED_NOT_STARTED, { crons, ...zoned })
      this.deps.log(`[jobs] ${tagOf(taskId)}: a time due ${dueAt} is skipped, ${SKIPPED_NOT_STARTED}`)
    }
    // The wake-up joins it, so the session that gets the run reads its reason too.
    const waiting = wake ? openRuns.find((run) => run.status === 'waiting') : undefined
    if (wake && waiting) {
      this.update(waiting, { fired: { ...this.current(waiting).fired, wake, ...zoned } })
      this.deps.log(`[jobs] ${tagOf(taskId)}: its wake-up joins run ${waiting.number}, which waits to start`)
    }
  }

  /**
   * A person's wake-up fired: the reminder is written on the task (a do wait, the wake-up used up, the journal line),
   * then remembered on the record so it fires once, and recorded among the record's runs.
   */
  private async remind(space: RunnerSpace, taskId: string, record: Job, wake: { at: string; why: string | null; by: string | null }, zoned: { timeZone?: string }): Promise<void> {
    await this.deps.remind!(space, taskId, { at: wake.at, who: wake.by!, why: wake.why })
    const current = this.deps.store.get(taskId) ?? record
    this.deps.store.put({ ...current, firedWake: wake.at, updatedAt: new Date(this.now()).toISOString() })
    this.heldWakes.delete(taskId)
    this.record(taskId, wake.at, 'finished', `a reminder for ${wake.by}: it is in their Inbox`, { wake: { ...wake, bySession: null }, ...zoned })
    this.tell(current, 'question', `Reminder: ${wake.why ?? 'its time has come'}`)
    this.deps.log(`[jobs] ${tagOf(taskId)}: a reminder fired for ${wake.by}`)
  }

  /**
   * A due wake-up is held back because a session of the task works: it stays due, and that is not left unseen. The
   * first pass says so in the log, once; when it has been due for more than an hour the user is told, once.
   */
  private wakeHeldBack(record: Job, name: string, at: string, now: number): void {
    let held = this.heldWakes.get(record.id)
    const waited = now - Date.parse(at)
    if (!held || !sameInstant(held.at, at)) {
      held = { at, told: false }
      this.heldWakes.set(record.id, held)
      this.deps.log(`[jobs] ${tagOf(record.id)}: its wake-up, due ${formatDuration(waited)} ago, is held back: a session of the task is working; it stays due`)
    }
    if (held.told || waited <= WAKE_WAIT_NOTICE_MS) return
    held.told = true
    this.deps.notify({ kind: 'question', title: name, body: 'Its wake-up has waited an hour because a session of the task is still working.', jobId: `wake-waits:${record.id}`, sessionId: null, spaceId: record.spaceId })
  }

  /**
   * A run that carries the wake-up got to a session (or failed for good): the wake-up has fired. It is remembered on
   * the record first, so it fires once even when the write that takes it off the task fails, then cleared on the task.
   */
  private wakeFired(run: JobRun, failed?: string): void {
    const wake = run.fired?.wake
    const at = wake?.at
    const record = this.deps.store.get(run.jobId)
    const space = record ? this.spaceOf(record) : null
    if (at) this.heldWakes.delete(run.jobId)
    if (!at || !record || !space) return
    if (!sameInstant(record.firedWake, at)) this.deps.store.put({ ...record, firedWake: at })
    // The journal says which session the wake-up went to: the one that set it, or a new one.
    const who = wake.by ?? 'The agent'
    const how = failed ? `its run failed (${failed})`
      : run.sessionId && wake.bySession && run.sessionId === wake.bySession ? `${who} continues the session that set it`
        : `${who} starts in a new session`
    this.clearFiredWake(space, record.id, at, `Wake-up fired: ${how}.`)
  }

  /**
   * The wake-up fired: it goes off the task, unless the task has another one by now, with the journal line `text`.
   * Failing, the next read tries again (without the line: it was written with the first try, or the write failed).
   */
  private clearFiredWake(space: RunnerSpace, taskId: string, at: string, text?: string): void {
    this.writes.push(this.deps.editSchedule(space, taskId, (schedule) => (sameInstant(schedule?.at, at) ? clearWake(schedule) : schedule), text)
      .catch((err: unknown) => this.deps.log(`[jobs] ${tagOf(taskId)}: its fired wake-up was not cleared on the task: ${(err as Error).message}`)))
  }

  /** What the four-line order reads of the task: its sessions here with their turn and their wait, and work elsewhere. */
  private async factsOf(space: RunnerSpace, task: RunnerTask, fired: Fired, unwakeable: ReadonlySet<string>): Promise<FiringFacts> {
    // Asked first: the sessions here are read after it, so one that starts working meanwhile is seen.
    const elsewhere = this.deps.workingElsewhere && !this.deps.sessionsOf(task.id).some((s) => s.working)
      ? await this.deps.workingElsewhere(space, task.id).then((works) => { this.unreadRuns.delete(task.id); return works }, (err: unknown) => {
        // Not known counts as working: nothing starts beside a session that may be there. Said once, not every pass.
        if (!this.unreadRuns.has(task.id)) this.deps.log(`[jobs] ${tagOf(task.id)}: whether another member works on it could not be read, so nothing starts: ${(err as Error).message}`)
        this.unreadRuns.add(task.id)
        return true
      })
      : false
    const waits = waitsOf(task.properties ?? undefined)
    const sessions = this.deps.sessionsOf(task.id).map((session) => {
      const wait = waits.find((w) => (w.session_id ?? w.id) === session.sessionId)
      return { sessionId: session.sessionId, working: session.working, wait: wait ? waitKind(wait) : null, wakeable: !unwakeable.has(session.sessionId), linked: session.linked === true, asks: wait?.why ?? null }
    })
    const workingElsewhere = elsewhere && !sessions.some((s) => s.working)
    return { fired, sessions, workingElsewhere, continues: fired.repeats ? this.continuedSession(task.id) : null }
  }

  /** The session the task's next repeating time would continue, as far as the record says; null: a new one starts. */
  continues(taskId: string): string | null {
    const record = this.deps.store.get(taskId)
    return record?.sameSession && record.runSession ? record.runSession : null
  }

  /** The session a repeating time of the task continues; null: it starts a new one (the default, or that one's context is very long). */
  private continuedSession(taskId: string): string | null {
    const record = this.deps.store.get(taskId)
    if (!record?.sameSession || !record.runSession) return null
    // It keeps the tools it was started with. Limits set or lifted since, on the record or on it alone: a new one starts with the record's.
    const profile = this.deps.toolProfileOf?.(record.runSession) ?? null
    if (JSON.stringify(profile) !== JSON.stringify(record.toolProfile ?? null)) return null
    let tokens: number | null = null
    try { tokens = this.deps.contextTokensOf?.(record.runSession) ?? null } catch { /* not known */ }
    return tokens !== null && tokens >= LONG_CONTEXT_TOKENS ? null : record.runSession
  }

  /** A session of the task works: the run waits for it. No attempt counts against it, and it never fails for it. */
  private hold(run: JobRun): void {
    this.lastWorking.set(run.jobId, this.now())
    const current = this.current(run)
    const waitedFor = this.deps.sessionsOf(run.jobId).find((s) => s.working)?.sessionId ?? current.waitedFor
    if (waitsForSession(current) && current.waitedFor === waitedFor) return
    const { blockedSince: _over, released: _was, ...rest } = current
    this.deps.store.updateRun({ ...rest, status: 'waiting', attempts: 0, sessionId: null, nextAttemptAt: null, note: WAITS_FOR_SESSION, heldSince: current.heldSince ?? new Date(this.now()).toISOString(), ...(waitedFor ? { waitedFor } : {}) })
    if (!waitsForSession(current)) this.deps.log(`[jobs] ${tagOf(run.jobId)}: run ${run.number} waits, ${SKIPPED_WORKING}`)
  }

  /** The task's sessions are done: the run is free to start. */
  private release(run: JobRun): void {
    const { heldSince: _over, ...rest } = this.current(run)
    this.deps.store.updateRun({ ...rest, note: null, released: true })
  }

  /** A repeating time came due while a run waits for the working session: that run names it too, each cron's latest. */
  private joinTimes(run: JobRun, crons: DueCron[], zoned: { timeZone?: string }): void {
    const current = this.current(run)
    const kept = (current.fired?.crons ?? []).filter((c) => !crons.some((later) => later.cron === c.cron))
    this.update(run, { fired: { ...current.fired, crons: [...kept, ...crons], ...zoned } })
    this.deps.log(`[jobs] ${tagOf(run.jobId)}: a time due ${crons.map((c) => c.dueAt).sort()[0]} joins run ${run.number}, which waits for the working session`)
  }

  /** How long the task's sessions have not been in a turn, as far as this cockpit saw. */
  private quietFor(taskId: string): number {
    const now = this.now()
    if (!this.lastWorking.has(taskId)) this.lastWorking.set(taskId, now)
    const ends = this.deps.sessionsOf(taskId).map((s) => (s.turnEndedAt ? Date.parse(s.turnEndedAt) : 0))
    return now - Math.max(this.lastWorking.get(taskId)!, ...ends)
  }

  /**
   * Repeating times of a waiting run that will not run: kept in the history with the reason. The run goes on for what
   * else it carries; null: nothing was left, its number is given back.
   */
  private takeTimesOff(run: JobRun, crons: DueCron[], status: 'missed' | 'skipped', note: string): JobRun | null {
    const { crons: all = [], ...rest } = this.current(run).fired ?? {}
    const left = all.filter((c) => !crons.some((off) => off.cron === c.cron && off.dueAt === c.dueAt))
    this.record(run.jobId, crons.map((c) => c.dueAt).sort()[0], status, note, { crons, ...(rest.timeZone ? { timeZone: rest.timeZone } : {}) })
    if (left.length === 0 && !rest.wake) {
      this.drop(this.current(run))
      return null
    }
    // The times gave back what they used of a run limit, as in drop.
    if (left.length === 0) this.setLeft(run.jobId, this.leftWithout(this.current(run)))
    const dueAt = [...left.map((c) => c.dueAt), ...(rest.wake ? [rest.wake.at] : [])].sort()[0]
    this.update(run, { dueAt, fired: { ...rest, ...(left.length > 0 ? { crons: left } : {}) } })
    return this.current(run)
  }

  /** The run's session answered, or stopped working without a word. */
  private settle(record: Job, run: JobRun, now: number): void {
    if (!run.sessionId || !run.startedAt) return
    const said = this.deps.statusSince(run.sessionId, run.startedAt)
    const status = said?.kind ?? null
    const state = this.deps.sessionState(run.sessionId)
    if (!status) {
      if (state === 'queued' && now - Date.parse(run.startedAt) > QUEUED_LIMIT_MS) {
        this.failRun(run, 'the worker never started')
        return
      }
      if (state === 'working' || state === 'queued' || now - Date.parse(run.startedAt) < SETTLE_MS) return
    }
    this.update(run, { status: 'finished', outcome: status, finishedAt: new Date(now).toISOString() })
    let fresh = this.deps.store.get(record.id)
    if (!fresh) return
    // A lent tool is for the work at hand: it goes back once the session says it is done.
    if (status === 'done' && fresh.grants?.length) {
      const ended = activeGrants(fresh, now).map((g) => g.tool)
      fresh = { ...fresh, grants: [] }
      this.deps.store.put(fresh)
      if (ended.length) this.deps.onGrantEnd?.(fresh, ended)
    }
    const needsYou = status === 'review' || status === 'question' || status === 'failed'
    if (fresh.notify === 'always' || (fresh.notify === 'needs-me' && needsYou)) {
      this.tell(fresh, status ?? 'done', `Run ${run.number}: ${said?.reason ?? (status ? STATUS_WORDS[status] : 'finished without saying how it went')}`, run.sessionId)
    }
    // Its session shows the failure itself; the count may still pause the schedule.
    if (status === 'failed') this.countFailure(fresh, `run ${run.number} ended as failed`, false)
    else if (fresh.failures) this.deps.store.put({ ...fresh, failures: 0 })
  }

  private addRun(taskId: string, trigger: JobRun['trigger'], due: number, extra: Pick<JobRun, 'idempotencyKey' | 'message' | 'fired'> = {}): JobRun {
    const record = this.deps.store.get(taskId)!
    const run: JobRun = {
      id: randomUUID(), jobId: taskId, trigger, number: record.runCount + 1,
      dueAt: new Date(due).toISOString(), createdAt: new Date(this.now()).toISOString(),
      status: 'waiting', attempts: 0, nextAttemptAt: null, sessionId: null, startedAt: null, finishedAt: null, outcome: null, note: null,
      ...extra,
    }
    // A run leaves the run limit as it is: the runs left are fixed.
    const left = runsLeft(record)
    const counted = { ...record, runCount: record.runCount + 1 }
    this.deps.store.put(left === null ? counted : withRunsLeft(counted, left))
    this.deps.store.addRun(run)
    return run
  }

  /** A run that never happened after all: its number is given back, and with it what it used of a run limit. */
  private drop(run: JobRun): void {
    const left = this.leftWithout(run)
    this.deps.store.dropRun(run)
    this.setLeft(run.jobId, left)
  }

  /** The record's run limit gets so many runs left; null: it has no limit, and gets none. */
  private setLeft(taskId: string, left: number | null): void {
    const record = this.deps.store.get(taskId)
    if (record && left !== null) this.deps.store.put(withRunsLeft(record, left))
  }

  /**
   * The runs left once this run is taken out; null without a run limit. Only a repeating time's run that used the limit
   * up gives one back: with a limit used up no new one starts, so it was counted before the limit was fixed.
   */
  private leftWithout(run: JobRun): number | null {
    const left = runsLeft(this.deps.store.get(run.jobId))
    return left === 0 && run.trigger === 'schedule' && run.fired?.crons?.length ? 1 : left
  }

  /** A time that never ran: missed or skipped, kept in the history without a run number. */
  private record(taskId: string, dueAt: string, status: 'missed' | 'skipped' | 'finished', note: string, fired: RunFired): void {
    const at = new Date(this.now()).toISOString()
    this.deps.store.addRun({
      id: randomUUID(), jobId: taskId, trigger: 'schedule', number: 0, dueAt, createdAt: at,
      status, attempts: 0, nextAttemptAt: null, sessionId: null, startedAt: null, finishedAt: at, outcome: null, note, fired,
    })
  }

  /**
   * Try to start one waiting run by the four-line order. `once`: a channel run, whose
   * obstacles its caller handles (startChannelRun): no hour runs against it. `known`: the task as just read, to save reading it again.
   */
  private async attempt(record: Job, run: JobRun, opts: { once?: boolean; known?: RunnerTask } = {}): Promise<Attempt> {
    const { once = false, known } = opts
    const now = this.now()
    const wait = (why: string, counted = false): Attempt => {
      if (once) return 'retry'
      const current = this.current(run)
      // Judged when the obstacle is seen again, never on the clock alone.
      if (current.blockedSince && now - Date.parse(current.blockedSince) > JOB_LIMITS.retryWindowMs) {
        this.failRun(current, `could not start within ${formatDuration(JOB_LIMITS.retryWindowMs)}: ${why}`)
        return 'failed'
      }
      this.retry(current, why, counted)
      return 'retry'
    }
    // No room is never a failure: no attempt is counted, no pause grows, and the hour below does not run.
    const waitForRoom = (): Attempt => {
      this.waitForRoom(this.current(run))
      return 'no_room'
    }
    // Waiting for the user's OK holds the repeating times (derive takes them off what is due): a run of one that
    // waited already when the hold was set is not started. Its time is kept as skipped and its number given back, as
    // a repeating time that never ran. A wake-up it carries still fires: the run starts for it alone.
    const crons = run.trigger === 'schedule' ? run.fired?.crons : undefined
    if ((this.deps.store.get(record.id) ?? record).pendingApproval === true && crons?.length) {
      const left = this.takeTimesOff(run, crons, 'skipped', HELD_FOR_OK)
      if (!left) {
        this.deps.log(`[jobs] ${tagOf(record.id)}: a time due ${run.dueAt} is skipped, ${HELD_FOR_OK}`)
        return 'skipped'
      }
      this.deps.log(`[jobs] ${tagOf(record.id)}: run ${run.number} goes on for its wake-up alone; its repeating time is skipped, ${HELD_FOR_OK}`)
      run = left
    }
    const space = this.spaceOf(record)
    let task = known ?? null
    if (!task && space) {
      try {
        task = await this.deps.task(space, record.taskId)
      } catch (err) {
        // A run that waits for a session goes on waiting as it is.
        const current = this.current(run)
        if (waitsForSession(current)) return 'retry'
        // So does one that was free to start, or that a working session keeps from it: out of the line, and no failure.
        if (current.fired?.crons?.length && (current.released || this.deps.sessionsOf(run.jobId).some((s) => s.working))) {
          this.hold(run)
          return 'retry'
        }
        return wait(`its task could not be read: ${(err as Error).message}`)
      }
    }
    // Nothing fires on a closed task: the run that was due is skipped, and nothing counts as a failure.
    if (!space || !task || !isOpenTask(task)) {
      this.update(run, { status: 'skipped', note: CLOSED_BEFORE_START, finishedAt: new Date(now).toISOString() })
      this.deps.log(`[jobs] ${tagOf(record.id)}: run ${run.number} skipped, ${CLOSED_BEFORE_START}`)
      return 'gone'
    }
    // It was ended while its task was read.
    if (!this.isWaiting(run)) return 'gone'
    // It became another member's while the run waited: their cockpit fires it, and its wake-up stays on the task.
    const shared = run.trigger === 'schedule' ? await this.kindOf(space) : false
    const members = shared && !task.properties?.assignee_ids?.[0] ? await this.deps.members?.(space).catch(() => null) ?? null : null
    const whose = firingOf(shared, task, this.deps.me, members)
    if (!this.isWaiting(run)) return 'gone'
    if (run.trigger === 'schedule' && whose === 'unknown') {
      if (this.current(run).fired?.crons?.length) this.hold(run)
      else this.park(run, 'it is not known yet whose task it is')
      return 'retry'
    }
    if (run.trigger === 'schedule' && whose === 'theirs') {
      const times = run.fired?.crons ?? []
      if (times.length > 0) this.record(record.id, times.map((c) => c.dueAt).sort()[0], 'skipped', MOVED_BEFORE_START, { crons: times, ...(run.fired?.timeZone ? { timeZone: run.fired.timeZone } : {}) })
      this.drop(this.current(run))
      this.deps.log(`[jobs] ${tagOf(record.id)}: run ${run.number} does not start, ${MOVED_BEFORE_START}`)
      return 'skipped'
    }
    // Parked while the run waited to start: its repeating times are skipped, and a wake-up it carries stays due for
    // the task's return (deriveTask fires nothing while it is parked). Run now and a channel message still start.
    if (run.trigger === 'schedule' && taskParked(task.properties, now)) {
      const times = run.fired?.crons ?? []
      if (times.length > 0) this.record(record.id, times.map((c) => c.dueAt).sort()[0], 'skipped', PARKED_BEFORE_START, { crons: times, ...(run.fired?.timeZone ? { timeZone: run.fired.timeZone } : {}) })
      this.drop(this.current(run))
      this.deps.log(`[jobs] ${tagOf(record.id)}: run ${run.number} does not start, ${PARKED_BEFORE_START}`)
      return 'skipped'
    }
    if (run.trigger === 'schedule' && run.fired && !this.keepToSchedule(record, run, task)) return 'skipped'
    run = this.current(run)
    // A repeating time that waited for room or for a working session until it is too late to be useful is missed:
    // nothing failed, and the next one is on schedule. A wake-up (it carries a reason) and Run now keep waiting. Each
    // time is judged on its own: one that joined later goes on.
    const late = (run.trigger === 'schedule' && (waitsForRoom(run) || waitsForSession(run)) ? run.fired?.crons ?? [] : [])
      .filter((c) => now - Date.parse(c.dueAt) > JOB_LIMITS.lateLimitMs)
    if (late.length > 0) {
      const held = waitsForSession(run)
      const why = held ? 'it waited for a session of the task and could not start' : 'found no room'
      const within = formatDuration(JOB_LIMITS.lateLimitMs)
      this.tell(this.deps.store.get(record.id) ?? record, 'missed', `Missed a run: ${held ? 'it waited for a session of its task and could not start' : 'there was no room for it'} within ${within}; the next one is on schedule.`)
      this.deps.log(`[jobs] ${tagOf(record.id)}: a time of run ${run.number} is missed, ${why} within ${within}`)
      const left = this.takeTimesOff(run, late, 'missed', `${why} within ${within}`)
      if (!left) return 'skipped'
      run = left
    }
    // The servers the record names need a working sign-in: without one the run waits, and the task's owner is asked.
    if (this.deps.signIn) {
      const current = this.deps.store.get(record.id) ?? record
      let gaps: SignInGap[]
      try {
        gaps = await this.deps.signIn.gaps(current)
      } catch (err) {
        return wait(`its sign-ins could not be checked: ${(err as Error).message}`)
      }
      if (!this.isWaiting(run)) return 'gone'
      if (gaps.length > 0) {
        await this.deps.signIn.ask(space, task, gaps).catch((err: Error) => this.deps.log(`[jobs] ${tagOf(record.id)}: the sign-in ask was not written: ${err.message}`))
        return wait(`${SIGN_IN_MISSING} ${[...new Set(gaps.map((g) => g.server))].join(', ')}`)
      }
      if (asksSignIn(task.properties)) await this.deps.signIn.clear(space, task).catch((err: Error) => this.deps.log(`[jobs] ${tagOf(record.id)}: the sign-in ask was not taken off: ${err.message}`))
    }
    const name = nameOfTask(task)
    const fired: Fired = {
      times: run.trigger === 'schedule' || run.trigger === 'manual',
      wake: run.fired?.wake ? { bySession: run.fired.wake.bySession } : null,
      message: run.trigger !== 'schedule' && run.trigger !== 'manual',
      repeats: run.trigger === 'manual' || Boolean(run.fired?.crons?.length),
    }
    // A routine's run reads how a task with repeating times closes; a wake-up alone goes by the task's autonomy level.
    const routine = Boolean(scheduleOf(task)?.crons?.length)
    const message = firedText(run, { id: task.id, name, routine }, now, this.deps.timeZone())
    // The wake-up this text names. Only it has fired once a session has the text: one that joins the run after this
    // point (while the start is under way) is not in the text, and stays due.
    const saidWake = run.fired?.wake?.at
    const unwakeable = new Set<string>()
    for (;;) {
      const facts = await this.factsOf(space, task, fired, unwakeable)
      const decision = decideFiring(facts)
      // It was ended while its task and sessions were read.
      if (!this.isWaiting(run)) return 'gone'
      if (decision.kind === 'skip') {
        // A repeating time waits for the session; a wake-up it carries waits with it.
        if (run.trigger === 'schedule' && this.current(run).fired?.crons?.length) {
          this.hold(run)
          return 'retry'
        }
        // A session started working meanwhile. The run's wake-up is not used up: it was never marked as fired, so it
        // is due again at the next read. A run that was only the wake-up is taken back; any other is recorded as
        // skipped, without the wake-up.
        const { wake, ...rest } = this.current(run).fired ?? {}
        if (wake && run.trigger === 'schedule' && !rest.crons?.length) {
          this.drop(this.current(run))
          this.deps.log(`[jobs] ${tagOf(task.id)}: its wake-up stays due, ${SKIPPED_WORKING}`)
          return 'skipped'
        }
        this.update(run, { status: 'skipped', note: SKIPPED_WORKING, finishedAt: new Date(this.now()).toISOString(), ...(wake ? { fired: rest } : {}) })
        this.deps.log(`[jobs] ${tagOf(task.id)}: run ${run.number} skipped, ${SKIPPED_WORKING}${wake ? '; its wake-up stays due' : ''}`)
        return 'skipped'
      }
      if (waitsForSession(this.current(run))) {
        if (this.quietFor(task.id) < JOB_LIMITS.quietMs) return 'retry'
        // A time that is due but not read yet joins first.
        const current = this.deps.store.get(record.id) ?? record
        if (runsLeft(current) !== 0 && dueOf(clearWake(scheduleOf(task)), current, now, JOB_LIMITS.lateLimitMs).firing) return 'retry'
        const left = this.leaveOutIfClose(run, task, now)
        if (!left) return 'skipped'
        // Its times are out and the wake-up goes on: the text and the order are for what is left.
        this.release(left)
        if (left !== run) {
          return this.attempt(this.deps.store.get(record.id) ?? record, this.current(left), opts)
        }
      }
      if (decision.kind === 'retry') return wait('a session that has the channel\'s tools is working on the task and cannot take the message now')
      if (decision.kind === 'start') {
        const place = this.deps.place(placeOf(run))
        if (!place) return waitForRoom()
        // A new session: its id is named before the start, so a restart in between finds it (recover).
        const sessionId = randomUUID()
        this.update(run, { status: 'starting', attempts: this.current(run).attempts + 1, sessionId, newSession: true, saidWake })
        const prompt = stepPrompt({ id: task.id, title: name, content: task.content ?? '', startedBy: startedBy(run), ofJob: true, routine }, approvalOf(task))
        let problem: string | null = 'it did not start'
        try {
          problem = this.deps.startWorker(this.deps.store.get(record.id) ?? record, task, sessionId, `${prompt}\n\n${message}`)
        } catch (err) {
          problem = (err as Error).message
        } finally {
          place.done(problem === null)
        }
        if (problem) {
          this.failRun(this.current(run), `the worker could not start: ${problem}`)
          return 'failed'
        }
        this.started(run)
        this.deps.log(`[jobs] ${tagOf(task.id)}: run ${run.number} started session ${sessionId}`)
        return 'started'
      }
      const sessionId = decision.sessionId
      const place = this.deps.sessionRuns(sessionId) ? null : this.deps.place(placeOf(run))
      if (!place && !this.deps.sessionRuns(sessionId)) return waitForRoom()
      const before = this.current(run)
      this.update(run, { status: 'starting', attempts: before.attempts + 1, sessionId, newSession: false, saidWake })
      // A run answers nothing the session asked: its question stays, and the session is told to repeat it.
      const asking = !fired.message && decision.kind === 'resume' && decision.line === 'waiting'
      const text = asking ? `${message}\n\n${openQuestionText(facts.sessions.find((s) => s.sessionId === sessionId)?.asks ?? null)}` : message
      const outcome = await this.deps.deliver(sessionId, text, asking ? { keepAsk: true } : undefined).catch((err: Error) => {
        this.deps.log(`[jobs] ${tagOf(task.id)}: run ${run.number} could not be delivered: ${err.message}`)
        return 'busy' as const
      })
      place?.done(outcome === 'resumed')
      if (outcome === 'delivered' || outcome === 'resumed') {
        this.started(run)
        this.deps.log(`[jobs] ${tagOf(task.id)}: run ${run.number} ${outcome} to ${sessionId} (${decision.kind === 'deliver' ? 'it is working' : decision.line === 'wake' ? 'it set the wake-up' : decision.line === 'same' ? 'it ran the last time' : 'it waits on an answer'})`)
        return 'started'
      }
      // The continued session is open in a terminal, or switching: no reason to wait for it. Should it be in a turn by
      // now, the order says so when it is asked again.
      if ((outcome === 'busy' || outcome === 'running') && decision.kind === 'resume' && decision.line === 'same') {
        unwakeable.add(sessionId)
        this.update(run, { status: 'waiting', attempts: before.attempts, sessionId: null })
        continue
      }
      if ((outcome === 'busy' || outcome === 'running') && this.current(run).released && this.current(run).fired?.crons?.length) {
        this.hold(run)
        return 'retry'
      }
      if (outcome === 'busy' || outcome === 'running') return wait('its session was busy (running in a terminal, or switching)', true)
      // It is gone or takes no message: the order is asked again without it (a new session, or the bridge tries again).
      unwakeable.add(sessionId)
      this.update(run, { status: 'waiting', attempts: before.attempts, sessionId: null })
      this.deps.log(`[jobs] ${tagOf(task.id)}: run ${run.number} did not reach ${sessionId} (${outcome})`)
    }
  }

  /**
   * A run that waited for a session is left out when the task's next regular time is close: it would run twice shortly
   * after each other. The run itself when it goes on, another state of it when only its wake-up does, null when it is out.
   */
  private leaveOutIfClose(run: JobRun, task: RunnerTask, now: number): JobRun | null {
    const crons = this.current(run).fired?.crons ?? []
    const times = clearWake(scheduleOf(task))
    const next = nextRunOfSchedule(times, now)
    if (crons.length === 0 || next === null) return run
    const after = nextRunOfSchedule(times, Date.parse(next))
    if (Date.parse(next) - now >= closeToNext(Date.parse(next), after === null ? null : Date.parse(after))) return run
    this.deps.log(`[jobs] ${tagOf(run.jobId)}: run ${run.number} is left out, the next regular time is close (${next})`)
    return this.takeTimesOff(run, crons, 'skipped', `${LEFT_OUT}: a session of the task worked until shortly before the next run (${formatInZone(Date.parse(next), this.deps.timeZone())})`)
  }

  private started(run: JobRun): void {
    const at = new Date(this.now()).toISOString()
    // What waits for the task's sessions waits for this one too, also before its first turn is seen.
    this.lastWorking.set(run.jobId, this.now())
    // The wake-up the run's text named has fired now, and not before: remembered before the run counts as started.
    this.saidWakeFired(run)
    this.update(run, { status: 'started', startedAt: at, note: null })
    const record = this.deps.store.get(run.jobId)
    if (record) this.deps.store.put({ ...record, ...runSessionOf(this.current(run)), lastRunAt: at })
  }

  /**
   * The run's session has its text: the wake-up the text named has fired. A wake-up the run carries that the text did
   * not name (it joined while the start was under way) has not: it comes off this run, stays on the task, and is due
   * again at the next read.
   */
  private saidWakeFired(run: JobRun): void {
    const current = this.current(run)
    const wake = current.fired?.wake
    if (!wake) return
    if (sameInstant(wake.at, current.saidWake)) return this.wakeFired(current)
    const { wake: _unsaid, ...rest } = current.fired!
    this.update(run, { fired: rest })
    this.deps.log(`[jobs] ${tagOf(run.jobId)}: a wake-up joined run ${run.number} after its text was built: it stays due`)
  }

  private current(run: JobRun): JobRun {
    return this.deps.store.runs(run.jobId).find((r) => r.id === run.id) ?? run
  }

  private update(run: JobRun, patch: Partial<JobRun>): void {
    this.deps.store.updateRun({ ...this.current(run), ...patch })
  }

  /** It still waits to start: it was not ended, closed with its task or taken up meanwhile. */
  private isWaiting(run: JobRun): boolean {
    return this.deps.store.runs(run.jobId).some((r) => r.id === run.id && r.status === 'waiting')
  }

  /**
   * A waiting run may wait for hours: it brings only what its task's schedule still holds. A wake-up taken off the task
   * or moved comes off the run. On a pause its repeating times are skipped and its wake-up stays due on the task.
   * False: nothing is left of the run.
   */
  private keepToSchedule(record: Job, run: JobRun, task: RunnerTask): boolean {
    const schedule = scheduleOf(task)
    const paused = schedule?.paused === true
    const { wake, crons, ...rest } = run.fired!
    const keepsWake = wake !== undefined && !paused && sameInstant(wake.at, schedule?.at)
    const held = schedule?.crons?.map((c) => c.trim()) ?? []
    const keeps = paused ? [] : (crons ?? []).filter((c) => held.includes(c.cron.trim()))
    const off = (crons ?? []).filter((c) => !keeps.includes(c))
    if (keepsWake === (wake !== undefined) && off.length === 0) return true
    if (off.length > 0) this.record(record.id, off.map((c) => c.dueAt).sort()[0], 'skipped', paused ? PAUSED_BEFORE_START : REMOVED_BEFORE_START, { crons: off, ...rest })
    if (!keepsWake && keeps.length === 0) {
      this.drop(run)
      this.deps.log(`[jobs] ${tagOf(record.id)}: run ${run.number} does not start, its schedule was paused or what fired was taken off`)
      return false
    }
    if (off.length > 0 && keeps.length === 0) this.setLeft(run.jobId, this.leftWithout(this.current(run)))
    this.update(run, { fired: { ...rest, ...(keepsWake ? { wake } : {}), ...(keeps.length > 0 ? { crons: keeps } : {}) } })
    return true
  }

  /** `counted`: this attempt is already in run.attempts (it got as far as 'starting'). */
  private retry(run: JobRun, why: string, counted = false): void {
    const attempts = counted ? run.attempts : run.attempts + 1
    this.update(run, { status: 'waiting', attempts, note: why, blockedSince: run.blockedSince ?? new Date(this.now()).toISOString(), nextAttemptAt: new Date(this.now() + retryDelay(attempts)).toISOString() })
  }

  private waitForRoom(run: JobRun): void {
    if (waitsForRoom(run) && run.attempts === 0 && run.nextAttemptAt === null) return
    const { blockedSince: _over, ...rest } = run
    this.deps.store.updateRun({ ...rest, attempts: 0, note: NO_ROOM, nextAttemptAt: null })
  }

  private failRun(run: JobRun, why: string): void {
    // A run that fails for good uses its wake-up up: the failure is told, and it is not tried again pass after pass.
    this.wakeFired(this.current(run), why)
    this.update(run, { status: 'failed', note: why, finishedAt: new Date(this.now()).toISOString() })
    const record = this.deps.store.get(run.jobId)
    this.deps.log(`[jobs] ${tagOf(run.jobId)}: run ${run.number} failed: ${why}`)
    if (record) this.countFailure(record, `run ${run.number} failed: ${why}`)
  }

  private countFailure(record: Job, why: string, tell = true): void {
    const failures = record.failures + 1
    this.deps.store.put({ ...record, failures })
    if (failures >= JOB_LIMITS.failuresToPause && record.pausedReason === null) {
      this.writes.push(this.pauseAfterFailures(record.id, `${failures} failed runs in a row; last: ${why}`))
      return
    }
    if (!tell) return
    this.tell(record, 'failed', why[0].toUpperCase() + why.slice(1))
    if (record.notify !== 'never') this.deps.flag(record, `"${this.nameOf(record.id)}": ${why}`)
  }

  /**
   * Too many failures in a row: the task's schedule is paused on the task, and the record keeps why. The reason is
   * kept only once the task has the pause; a write that fails is tried again at the next failure.
   */
  private async pauseAfterFailures(taskId: string, reason: string): Promise<void> {
    const space = this.spaceOf(this.deps.store.get(taskId) ?? { spaceId: null })
    const name = this.nameOf(taskId)
    try {
      if (!space) throw new Error('its space is gone')
      await this.deps.editSchedule(space, taskId, (schedule) => setPaused(schedule, true), `The cockpit paused its schedule after ${reason}. Resume it on the task once fixed.`)
    } catch (err) {
      this.deps.log(`[jobs] ${tagOf(taskId)}: its schedule could not be paused after ${reason}: ${(err as Error).message}`)
      return
    }
    const record = this.deps.store.get(taskId)
    if (!record) return
    this.deps.store.put({ ...record, pausedReason: reason, updatedAt: new Date(this.now()).toISOString() })
    this.facts.set(taskId, { name, paused: true })
    // Always told, whatever the record's notify says: it will not run again until someone resumes it.
    const body = `Paused itself after ${reason}. Resume it on the task once fixed.`
    this.deps.notify({ kind: 'paused', title: name, body, jobId: record.id, sessionId: null, spaceId: record.spaceId })
    this.deps.flag(record, `The schedule of "${name}" ${body[0].toLowerCase()}${body.slice(1)}`)
  }

  private tell(record: Job, kind: NotificationKind, body: string, sessionId: string | null = null): void {
    if (record.notify === 'never') return
    this.deps.notify({ kind, title: this.nameOf(record.id), body, jobId: record.id, sessionId, spaceId: record.spaceId })
  }
}
