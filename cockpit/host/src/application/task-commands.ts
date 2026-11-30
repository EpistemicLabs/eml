import * as fs from 'node:fs'
import * as path from 'node:path'
import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace } from '../brain-space.js'
import { planHandOver, planUndo, type HandOverRefusal, type HandOverRequest, type HandOverTask } from '../domain/hand-over.js'
import type { RunNowRefusal } from '../domain/job.js'
import { clearWake, hasSchedule, removeCron, scheduleOf, scheduleText, setPaused, setWake } from '../domain/task-schedule.js'
import { editTaskSchedule } from './task-schedule-write.js'
import type { Snooze } from '../domain/inbox.js'
import type { WaitingOn } from '../domain/task-turn.js'
import type { DelegationFields, ScheduleFields } from '../domain/delegation.js'
import { isWaitOf, waitsOf, type Wait } from '../domain/task-waits.js'
import { ownerOf, ownersFor } from '../domain/task-owner.js'
import { COCKPIT_HOME } from '../paths.js'
import type { SplitRelation, SplitWhen } from '../domain/split.js'
import { trackWaits } from './task-waits.js'
import { journaledSince } from './task-router.js'
import { reviewsOn, SNOOZED_OPEN, waitsBody, withoutWaits, type WaitRef } from '../domain/task-waits.js'

/**
 * The task board's direct actions (decision cockpit-views-read-only-changes-via-ai, 1b): Hand over,
 * Looks good, Snooze, Close, End schedule and Reopen (decision task-board-reopen-action), and from a closed task's chat Send
 * (Reopen with the message for its newest session) and As follow-up (a new task spun off from it). Everything
 * else stays in the chat.
 *
 * Each action is a command with the page's operation id, so a retry does the work once. A command
 * waits out its undo window (UNDO_WINDOW_MS) before it touches the brain; Undo
 * inside the window drops it, and the board shows its effect meanwhile. Two exceptions act at once:
 * Snooze (local, undone by removing it) and Work on it now (the owner is there): the page opens the
 * session in its desk with the brief this answers with, and Undo puts the task back (the page closes
 * the pane it opened). Pending commands are kept in a file, so a restart applies them instead of
 * losing them.
 *
 * A task with repeating times is a routine: Looks good approves that one run and the task stays open, Close is
 * refused, and End schedule clears its schedule and closes it. A task with a wake-up alone (an agent's check-back, a
 * reminder) closes like any other: Looks good and Close close it and end the wake-up with it, and the journal says so.
 *
 * Got it on a review or a question: the owner saw it. The wait goes and the journal says "<owner> got it: <what>";
 * the task is not closed and no agent is woken: it falls back to where its other facts put it (waiting on its steps,
 * its check-back, nobody on it). It acts at once, like Done.
 *
 * Done on a do wait ("Your move"): the owner did their step. The wait
 * goes, the journal says "<owner> marked done: <what>", and the task's agent is woken now with that text (the session
 * that asked, else the task's newest, else a new one). The task's check-back stays. It acts at once, like the
 * schedule's controls, and has no undo window.
 *
 * The schedule's own controls sit on the task too (decision task-schedules-live-in-the-brain): Pause and Resume for
 * the whole schedule, Run now, and Remove for one repeating time. They are the owner's, act at once and have no undo
 * window: Resume undoes a pause, and a removed time is set again by handing the task over with it.
 *
 * Nothing fires on a closed task (application/job-runner.ts): a run that was due when its task closed is skipped.
 */

export const UNDO_WINDOW_MS = 8000
/** The journal line of a run the owner approved. */
export const RUN_REVIEWED = 'Run reviewed by the owner: looks good.'
/** What refuses Close on a task with repeating times, at the click and when it got them inside the undo window. */
export const SCHEDULE_ON = 'Its repeating times are still on: use End schedule and close.'
const KEEP_MS = 7 * 24 * 60 * 60 * 1000
/** Work on it now whose session never opened (the page failed): the agent is released after this. */
export const TOGETHER_GRACE_MS = 10 * 60 * 1000

/** 'split' and 'sort' are a session's, not the board's: application/split-session.ts and sort-session.ts carry them out. */
export type CommandKind = 'hand_over' | 'review' | 'snooze' | 'close' | 'end_schedule' | 'pause_schedule' | 'resume_schedule' | 'run_now' | 'remove_time' | 'remove_wake' | 'reschedule_wake' | 'done' | 'got_it' | 'reopen' | 'follow_up' | 'split' | 'sort'

/** The schedule's controls on the task: they act at once, without an undo window. */
const SCHEDULE_CONTROLS: readonly CommandKind[] = ['pause_schedule', 'resume_schedule', 'run_now', 'remove_time', 'remove_wake', 'reschedule_wake']

/** What acts at once and has no undo window: the schedule's controls, Done and Got it. */
const AT_ONCE: readonly CommandKind[] = [...SCHEDULE_CONTROLS, 'done', 'got_it']

/** The longest message a closed task's chat takes for Send or As follow-up. */
export const MESSAGE_MAX = 20_000
const MESSAGE_RULE = `Write a message of at most ${MESSAGE_MAX} characters.`

export interface CommandInput {
  opId: string
  kind: CommandKind
  spaceId: string
  taskId?: string
  handOver?: HandOverRequest
  snooze?: Snooze
  /** Reopen: the owner's reason, for the journal (optional). */
  reason?: string
  /** Reopen from the task's chat: the message its newest session gets once the task is open. Follow-up: its brief. */
  message?: string
  /** Remove one repeating time: its cron text, as the task's schedule lists it. */
  cron?: string
  /** Reschedule the wake-up: its new time (an instant, ISO). */
  at?: string
  /** Done: the id of the do wait the owner did (the Inbox item's waitId). Got it: the review or question they saw. Snooze: the wait to park (none: by the key). */
  waitId?: string
}

/** Done: the do wait as it was when the owner chose Done, and whether the task names an agent to wake. */
export interface DoneWait {
  who: string
  why?: string
  session_id?: string
  delegated: boolean
}

/** A wait a snooze changed, and its snoozed_until before (none: it was not parked). */
export interface ParkedWait extends WaitRef { until?: string }

/** A decision or note that closed with the task: a reopen lists it for the chat, which brings it back on the owner's yes. */
export interface ReopenItem { id: string; type: string; title: string | null }

export interface TaskCommand extends CommandInput {
  createdAt: string
  undoUntil: string
  state: 'pending' | 'applied' | 'undone' | 'failed'
  /** The task as it was, for Undo after Work on it now. */
  before?: HandOverTask
  carriedQuestion?: string
  brief?: string
  /** From before brain schema 24, when a scheduled hand-over made a job: kept so a stored command still reads. */
  effects?: { jobId?: string }
  /** Take over: the task's own session the owner took over, which the page opens instead of starting one. */
  tookOver?: string
  /** Work on it now ended (its sessions were put away): the delegate was released, and the board offers to hand it over. */
  released?: { at: string; agent: string }
  /** A split off a session: what it made, for Undo. */
  split?: {
    sessionId: string
    title: string
    relation: SplitRelation
    when: SplitWhen
    sourceTaskId: string | null
    createdTaskId: string | null
    /** The open task the split went onto instead of making one. */
    existingTaskId?: string | null
    spawnedSessionId: string | null
    /** spawnedSessionId is the session that already held the existing task: the brief went to it, Undo leaves it. */
    routed?: boolean
    /** Steps done so far, so a retry after a failure part-way does each once. */
    linked?: boolean
    journaled?: { created?: boolean; source?: boolean; existing?: boolean }
  }
  /** A sort of a drifted session: what it did. */
  sort?: { linked: number; created: number; closed: number; kept?: number }
  /** A sort's progress: the next action to apply and the tasks its creates made, for a retry. */
  sortProgress?: { next: number; created: Record<string, string>; createdSteps?: Record<string, { linked?: boolean; journaled?: boolean }>; summed?: boolean }
  /** A review of a task whose schedule was on when it was chosen: it approves that run and never closes the task. */
  runOnly?: true
  /** A review: the review waits it answers, as they stood when it was chosen. Approving a run takes off these and no later one. */
  approves?: WaitRef[]
  /** A snooze: the waits it changed and what each was parked until before, for Undo. */
  parked?: ParkedWait[]
  /** A reopen that was applied: what closed with the task and comes back only through the chat, and the steps that stay closed. */
  reopened?: { items: ReopenItem[]; closedSteps: number }
  /** Where a reopen's message went: the session that got it, or the one started with it. Done: where its wake went. */
  continued?: { sessionId: string | null; how: 'delivered' | 'started' | 'failed' }
  /** Done: the wait it takes off, and whether this command took it off (a retry after a crash wakes the agent then). */
  done?: { wait: DoneWait; removed?: boolean }
  /** The task a follow-up made, and whether it is linked to the one it follows (a retry skips what is done). */
  followUp?: { taskId: string; linked?: boolean; journaled?: boolean }
  error?: string
}

export type CommandRefusal =
  | HandOverRefusal
  | 'invalid'
  | 'unknown_space'
  | 'unknown_task'
  | 'no_brain'
  | 'bound_items'
  | 'open_steps'
  | 'task_open'
  | 'not_owner'
  | 'superseded'
  | 'parent_closed'
  | 'scheduled'
  | 'not_scheduled'
  /** Remove: the task's schedule has no such repeating time. */
  | 'unknown_time'
  /** Done, Got it, parking and its Undo: the task has no such wait (done already, replaced, or it was another kind). */
  | 'unknown_wait'
  /** Run now: the task's previous run has not come to an end. */
  | 'run_open'
  /** Run now: a session of the task is working (the four-line order skips a time then). */
  | 'task_working'
  /** Run now: the task's channel still waits for the user's OK. */
  | 'needs_approval'
  /** Run now: a new session would have to start, and the task has no project to run in. */
  | 'no_project'
  | 'unknown_command'
  | 'undo_expired'

/** Run now on a task no session can start for. */
export const NO_PROJECT = 'The task has no project to run in: move it into a project first.'

export type Submitted = { ok: true; command: TaskCommand } | { ok: false; refusal: CommandRefusal; message?: string }

interface CommandsFile {
  commands: TaskCommand[]
  snoozes: Snooze[]
}

/** task-commands.json: pending and recent commands, and the Inbox's snoozes. Rewritten whole, owner-only. */
export class TaskCommandStore {
  private data: CommandsFile = { commands: [], snoozes: [] }

  constructor(readonly file = path.join(COCKPIT_HOME, 'task-commands.json')) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<CommandsFile>
      this.data = { commands: Array.isArray(parsed.commands) ? parsed.commands : [], snoozes: Array.isArray(parsed.snoozes) ? parsed.snoozes : [] }
    } catch { /* none yet */ }
  }

  commands(): TaskCommand[] {
    return this.data.commands
  }

  get(opId: string): TaskCommand | undefined {
    return this.data.commands.find((c) => c.opId === opId)
  }

  put(command: TaskCommand, now: number): void {
    // Work on it now that has not ended stays however long it runs: it keeps the runner off its task.
    const keep = (c: TaskCommand) => c.state === 'pending' || isOpenTogether(c) || now - Date.parse(c.createdAt) < KEEP_MS
    this.data.commands = [...this.data.commands.filter((c) => c.opId !== command.opId && keep(c)), command]
    this.persist()
  }

  snoozes(now: number): Snooze[] {
    return this.data.snoozes.filter((s) => Date.parse(s.until) > now)
  }

  setSnoozes(snoozes: Snooze[]): void {
    this.data.snoozes = snoozes
    this.persist()
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }
}

const isOpenTogether = (c: TaskCommand) => c.kind === 'hand_over' && c.handOver?.mode === 'together' && c.state === 'applied' && !c.released

interface BrainTask {
  id: string
  title: string | null
  content?: string
  status: string
  scope: string
  properties?: { assignee_ids?: string[]; delegate?: string; checkpoint?: string; delegation?: DelegationFields; schedule?: ScheduleFields | null; waits?: unknown; waiting_on?: WaitingOn; display_title?: string; goal?: string }
}

/**
 * v0.23: a reopened task starts nothing on its own: a delegation keeps its agent and checkpoint but loses a request
 * that never ran, so only a new Delegate now starts it. Its schedule stays: it is a field of its own. The fields a reopen writes besides its status.
 */
const reopenPatch = (task: BrainTask): Record<string, unknown> => {
  const d = task.properties?.delegation
  if (!d?.requested_at) return {}
  const { requested_at: _request, ...rest } = d
  return { delegation: rest }
}

type Relation = { source_id: string; target_id: string; relation: string }
type BrainTaskWithRelations = BrainTask & { relations?: Relation[] }

const OPEN = new Set(['planned', 'active'])
/** A message's first line for a journal: flat, at most 120 characters. */
export const firstLine = (text: string) => {
  const line = text.trim().split('\n')[0].replace(/\s+/g, ' ')
  return line.length > 120 ? `${line.slice(0, 119)}…` : line
}
const nameOf = (t: BrainTask) => t.properties?.display_title ?? t.title ?? t.id

export interface TaskCommandsDeps {
  store: TaskCommandStore
  /** The person at the page: only a task's owner may reopen it. Unset: not checked. */
  viewer?: string
  space(spaceId: string): BrainSpace | undefined
  brain(space: BrainSpace): Pick<EmlApi, 'get' | 'post'> | null
  agentsOf(space: BrainSpace): Promise<string[]>
  /**
   * The sessions on the task that started at or after `since`, and how many of them are not put away.
   * Without it Work on it now never ends on its own.
   */
  sessionsSince?(taskId: string, since: string): { total: number; open: number }
  /** The task's own open session (domain/own-session.ts ownSessionOf): Take over opens it instead of starting one. */
  ownSession?(taskId: string): string | null
  /** The session is still open (not put away): a Take over lasts while its session does. */
  sessionOpen?(sessionId: string): boolean
  /** The task's newest session, archived or not: where a reopen's message goes. */
  newestSessionOn?(taskId: string): string | null
  /** Give a session the user's message, resuming it when stopped; true once it has it. */
  deliver?(sessionId: string, text: string): Promise<boolean>
  /**
   * Work on it now or Take over: a task runner request still queued for the task is revoked (domain/task-lease.ts),
   * so it never starts beside the session the owner works in.
   */
  supersedeRunner?(taskId: string): void
  /** Start a session of the owner's own on the task with this prompt (a task without a session to wake). */
  startOnTask?(spaceId: string, taskId: string, prompt: string): Promise<string | null>
  /**
   * End schedule cleared the task's schedule: what this cockpit keeps for it (domain/job.ts: its channel triggers,
   * lent tools, a run that waits to start) ends too. Safe to call again.
   */
  endRecord?(spaceId: string, taskId: string): void
  /**
   * A scheduled hand-over put a time on the task: this cockpit keeps a record for it (application/record-profile.ts
   * keepRecord), which is what makes it fire a task no member owns. A record that exists stays as it is.
   */
  keepRecord?(spaceId: string, taskId: string): void
  /**
   * The engine that fires the tasks' schedules (application/job-runner.ts), for the schedule's controls on the task.
   * Without it Run now is refused and Pause and Resume only write the task.
   */
  schedule?: {
    /** Start a run by hand now; a refusal's code when it cannot. */
    runNow(spaceId: string, task: { id: string; status: string }): Promise<'started' | RunNowRefusal | 'unknown_space'>
    /** This cockpit's record of the task listens on a channel: Run now works for it without a schedule. */
    listens(taskId: string): boolean
    /** The cockpit paused the task after failures (its record says why): Resume lifts that too. */
    heldAfterFailures(taskId: string): boolean
    /** The owner paused the schedule. */
    paused(taskId: string): void
    /** The owner resumed the schedule: it goes on from now, and a pause after failures is over. */
    resumed(taskId: string): void
    /** The owner removed the task's last repeating time: an end after so many runs goes with it (application/end-task-record.ts). */
    cronsEnded?(taskId: string): void
  }
  /** A space's board changed. */
  changed(spaceId: string): void
  now(): number
  log(line: string): void
}

const asHandOverTask = (t: BrainTask): HandOverTask => ({
  id: t.id,
  status: t.status,
  title: t.title,
  ...(t.properties?.display_title ? { displayTitle: t.properties.display_title } : {}),
  owner: t.properties?.assignee_ids?.[0],
  delegate: t.properties?.delegate,
  checkpoint: t.properties?.checkpoint,
  waits: waitsOf(t.properties),
  ...(t.properties?.delegation ? { delegation: t.properties.delegation } : {}),
  ...(t.properties?.schedule ? { schedule: t.properties.schedule } : {}),
  ...(t.properties?.goal ? { goal: t.properties.goal } : {}),
})

/** A snooze's until that brings a parked wait back now. */
export const UNPARK = 'now'

/** The task and the moment its wait began, from an Inbox key (domain/inbox.ts itemKey: task:<id>@<since>). */
export function parkTarget(key: string): { taskId: string; since: string } | null {
  const m = /^task:([^@]+)@(.*)$/.exec(key)
  return m ? { taskId: m[1], since: m[2] } : null
}

export function createTaskCommands(deps: TaskCommandsDeps) {
  const iso = (ms: number) => new Date(ms).toISOString()
  let ticking: Promise<void> | null = null

  const taskOf = async (brain: Pick<EmlApi, 'get'>, id: string) => (await brain.get(`/engram/${id}`).catch(() => null)) as BrainTask | null

  const track = (brain: Pick<EmlApi, 'post'>, taskId: string, patch: Record<string, unknown>, text: string) =>
    brain.post(`/task/${taskId}/track`, { ...patch, text })

  const save = (command: TaskCommand) => {
    deps.store.put(command, deps.now())
    deps.changed(command.spaceId)
    return command
  }

  /** The task's latest hand-over that was not undone or failed: the one that says what the owner wants now. */
  const latestHandOver = (taskId: string) =>
    // By when it was chosen: saving a command again moves it to the end of the store.
    deps.store.commands().filter((c) => c.kind === 'hand_over' && c.taskId === taskId && (c.state === 'pending' || c.state === 'applied'))
      .reduce<TaskCommand | undefined>((latest, c) => (!latest || Date.parse(c.createdAt) >= Date.parse(latest.createdAt) ? c : latest), undefined)

  /**
   * Work on it now ended once every session opened on the task since is put away (or none opened
   * within TOGETHER_GRACE_MS); a Take over once the session it took over is put away. The agent was there to work with the owner, not alone, and Work on it now
   * wrote no delegation (v0.23), so this only records the release: the board offers "Hand to <agent>".
   * A delegate still on the task (set by an older cockpit) is released with a journal line. A later
   * hand-over replaced it: nothing to release.
   */
  const releaseTogether = async (now: number) => {
    for (const command of deps.store.commands().filter(isOpenTogether)) {
      if (latestHandOver(command.taskId!) !== command) {
        save({ ...command, released: { at: new Date(now).toISOString(), agent: command.handOver!.delegate } })
        continue
      }
      // A Take over lasts while the session it took over is open; Work on it now while a session opened since is.
      // Without a way to tell, it never ends on its own.
      const sessions = command.tookOver ? null : deps.sessionsSince?.(command.taskId!, command.createdAt)
      const ended = command.tookOver ? deps.sessionOpen?.(command.tookOver) === false
        : !sessions ? false : sessions.total > 0 ? sessions.open === 0 : now - Date.parse(command.createdAt) > TOGETHER_GRACE_MS
      if (!ended) continue
      const space = deps.space(command.spaceId)
      const brain = space ? deps.brain(space) : null
      if (!brain) continue
      const agent = command.handOver!.delegate
      try {
        const task = await taskOf(brain, command.taskId!)
        if (task && (task.status === 'planned' || task.status === 'active') && task.properties?.delegate === agent) {
          await track(brain, task.id, { delegate: null, checkpoint: null },
            `Worked on it together with ${agent}; the session was put away, so ${agent} is released and does not go on alone. Hand it to ${agent} to let it go on.`)
        }
        save({ ...command, released: { at: new Date(now).toISOString(), agent } })
        deps.log(`[commands] ${command.opId.slice(0, 8)} together ended: ${agent} released from task ${command.taskId!.slice(0, 8)}`)
      } catch (err) {
        deps.log(`[commands] ${command.opId.slice(0, 8)} together release failed: ${(err as Error).message}`)
      }
    }
  }

  /**
   * Sets what each wait is parked until (untilOf: a date it comes back, or "open"; null unparks it; undefined leaves it
   * alone). The waits it changed, each as it was before; 'gone' without the task, null when it could not be read or written.
   */
  const setParked = async (brain: Pick<EmlApi, 'get' | 'post'>, taskId: string, untilOf: (w: Wait) => string | null | undefined, text: string): Promise<ParkedWait[] | 'gone' | null> => {
    let before: ParkedWait[] = []
    try {
      await trackWaits(brain, taskId, (task) => {
        before = []
        const next = waitsOf(task.properties).map((w) => {
          const until = untilOf(w)
          if (until === undefined) return w
          const { snoozed_until: was, ...rest } = w
          before.push({ id: w.id, ...(w.since ? { since: w.since } : {}), ...(was ? { until: was } : {}) })
          return until ? { ...rest, snoozed_until: until } : rest
        })
        return before.length > 0 ? { ...waitsBody(next), text } : null
      })
    } catch (err) {
      deps.log(`[commands] parking ${taskId.slice(0, 8)} failed: ${(err as Error).message}`)
      return (err as { status?: number }).status === 404 ? 'gone' : null
    }
    return before
  }

  /**
   * Parks or unparks (until null) waits on the viewer: the one `waitId` names, as long as it began when the key says; without
   * an id those that began at the key's since, every one when that is empty.
   */
  const park = (brain: Pick<EmlApi, 'get' | 'post'>, target: { taskId: string; since: string }, waitId: string | undefined, until: string | null) => {
    const hit = (w: Wait) => (!deps.viewer || w.who === deps.viewer)
      && (waitId ? isWaitOf(w, { id: waitId, since: target.since }) : target.since === '' || (w.since ?? '') === target.since)
    const how = until === null ? 'Unparked by the owner.' : until === SNOOZED_OPEN ? 'Parked by the owner until further notice.' : `Parked by the owner until ${until}.`
    return setParked(brain, target.taskId, (w) => (hit(w) ? until : undefined), how)
  }

  /** Only a task's owner may reopen it, start a follow-up of it or end its schedule; null when the viewer may. */
  const ownerRefusal = (task: BrainTask, action: string): { ok: false; refusal: CommandRefusal; message: string } | null => {
    const owner = task.properties?.assignee_ids?.[0]
    return deps.viewer && owner && owner !== deps.viewer ? { ok: false, refusal: 'not_owner', message: `Only its owner (${owner}) can ${action}.` } : null
  }

  /** Check a hand-over against the task as it is now and plan it. */
  const plan = async (space: BrainSpace, brain: Pick<EmlApi, 'get'>, taskId: string, req: HandOverRequest) => {
    const task = await taskOf(brain, taskId)
    if (!task) return { ok: false as const, refusal: 'unknown_task' as const }
    const ownSession = req.mode === 'together' ? deps.ownSession?.(taskId) ?? null : null
    const planned = planHandOver(asHandOverTask(task), req, { agents: await deps.agentsOf(space), now: iso(deps.now()), ownSession })
    return planned.ok ? { ok: true as const, task, plan: planned.plan } : planned
  }

  /**
   * Whether a closed task may be reopened from the board, by the rules of note reopen-closed-task-cause-and-proposal:
   * the owner only; not an open task; not one another task replaced (the refusal names it); not under a closed parent.
   * Closed steps stay closed: their count goes into the journal.
   */
  const checkReopen = async (brain: Pick<EmlApi, 'get'>, taskId: string): Promise<{ ok: true; task: BrainTask; closedSteps: number } | { ok: false; refusal: CommandRefusal; message?: string }> => {
    const task = await brain.get(`/engram/${taskId}`, { with_relations: 'true' }).catch(() => null) as BrainTaskWithRelations | null
    if (!task) return { ok: false, refusal: 'unknown_task' }
    if (OPEN.has(task.status)) return { ok: false, refusal: 'task_open' }
    const refused = ownerRefusal(task, 'reopen this task')
    if (refused) return refused
    const relations = task.relations ?? []
    for (const r of relations.filter((r) => r.relation === 'supersedes' && r.target_id === task.id)) {
      const successor = await taskOf(brain, r.source_id)
      if (successor && successor.status !== 'invalidated') return { ok: false, refusal: 'superseded', message: `"${nameOf(successor)}" replaced this task: go on there.` }
    }
    if (task.status === 'superseded') return { ok: false, refusal: 'superseded', message: 'Another task replaced this one: go on there.' }
    const parentId = relations.find((r) => r.relation === 'part_of' && r.source_id === task.id)?.target_id
    const parent = parentId ? await taskOf(brain, parentId) : null
    if (parent && !OPEN.has(parent.status)) return { ok: false, refusal: 'parent_closed', message: `Its parent "${nameOf(parent)}" is closed: reopen the parent first.` }
    let closedSteps = 0
    for (const r of relations.filter((r) => r.relation === 'part_of' && r.target_id === task.id)) {
      const step = await taskOf(brain, r.source_id)
      if (step && !OPEN.has(step.status)) closedSteps++
    }
    return { ok: true, task, closedSteps }
  }

  const isScheduled = (task: BrainTask) => hasSchedule(task)
  /** A routine: the task has repeating times. A review approves one run of it, and Close is refused. */
  const isRoutine = (task: BrainTask) => (scheduleOf(task)?.crons?.length ?? 0) > 0
  /** What closing ends with the task: its wake-up, as a field of the close and a sentence of its journal line. */
  const wakeEnds = (task: BrainTask): { patch: Record<string, unknown>; said: string } => {
    const wake = scheduleOf(task)
    if (!wake?.at) return { patch: {}, said: '' }
    return { patch: { schedule: null }, said: ` The wake-up for ${wake.at}${wake.by ? ` (${wake.by} checks back)` : ''} ends with it.` }
  }

  /** Why a task cannot be closed from the board: it has open steps, or decisions and notes bound to it; null when it can. */
  const closeRefusal = async (brain: Pick<EmlApi, 'get'>, task: BrainTaskWithRelations): Promise<{ ok: false; refusal: CommandRefusal; message: string } | null> => {
    const steps = (task.relations ?? []).filter((r) => r.relation === 'part_of' && r.target_id === task.id).map((r) => r.source_id)
    for (const id of steps) {
      const step = await taskOf(brain, id)
      if (step && OPEN.has(step.status)) return { ok: false, refusal: 'open_steps', message: 'This task still has open steps: close or move them first.' }
    }
    const bound = await brain.get('/list', { task_id: task.id, binding: 'task', status: 'active', limit: 1 }).catch(() => null) as { engrams?: unknown[] } | null
    if ((bound?.engrams ?? []).length > 0) return { ok: false, refusal: 'bound_items', message: 'Decisions or notes are bound to this task: close it in the chat, which asks which of them stay.' }
    return null
  }

  /**
   * Closed → active by the board's reopen rules, with `text` in the journal. 'open' when it is not closed; a refusal
   * (replaced, gone, under a closed parent, another owner's) leaves it as it is and comes back with its code and, for
   * the task's journal, its words.
   */
  const reopenClosed = async (brain: Pick<EmlApi, 'get' | 'post'>, taskId: string, text: string): Promise<'reopened' | 'open' | { refused: CommandRefusal; message: string }> => {
    const task = await taskOf(brain, taskId)
    if (!task) return { refused: 'unknown_task', message: 'unknown_task' }
    if (OPEN.has(task.status)) return 'open'
    const checked = await checkReopen(brain, taskId)
    if (!checked.ok) return { refused: checked.refusal, message: checked.message ?? checked.refusal }
    await track(brain, taskId, { status: 'active', waits: null, ...reopenPatch(checked.task) }, text)
    return 'reopened'
  }

  /**
   * Done carried out now, from its command; a failure leaves the command pending, for a retry with the same opId or
   * the next tick.
   */
  const runDone = async (brain: Pick<EmlApi, 'get' | 'post'>, command: TaskCommand): Promise<Submitted> => {
    try {
      return { ok: true, command: await finishDone(brain, command) }
    } catch (err) {
      deps.log(`[commands] ${command.opId.slice(0, 8)} done failed: ${(err as Error).message}`)
      return { ok: false, refusal: 'no_brain', message: `The task could not be written (${(err as Error).message}); try again.` }
    }
  }

  /** The operations under way, by opId: a retry that comes while the first call runs gets that call's answer. */
  const inFlight = new Map<string, Promise<Submitted>>()
  const once = (opId: string, work: () => Promise<Submitted>): Promise<Submitted> => {
    const running = inFlight.get(opId)
    if (running) return running
    const run = work().finally(() => inFlight.delete(opId))
    inFlight.set(opId, run)
    return run
  }

  const submit = (input: CommandInput): Promise<Submitted> => once(input.opId, () => submitOnce(input))

  const submitOnce = async (input: CommandInput): Promise<Submitted> => {
    const existing = deps.store.get(input.opId)
    // A Done that did not finish (a crash, a brain that did not answer) goes on where it stopped.
    if (existing?.kind === 'done' && existing.state === 'pending') {
      const space = deps.space(existing.spaceId)
      const brain = space ? deps.brain(space) : null
      return brain ? runDone(brain, existing) : { ok: false, refusal: 'no_brain' }
    }
    if (existing) return { ok: true, command: existing }
    const space = deps.space(input.spaceId)
    if (!space) return { ok: false, refusal: 'unknown_space' }
    const brain = deps.brain(space)
    if (!brain) return { ok: false, refusal: 'no_brain' }
    const now = deps.now()
    const base: TaskCommand = { ...input, createdAt: iso(now), undoUntil: iso(now + UNDO_WINDOW_MS), state: 'pending' }

    if (input.kind === 'hand_over') {
      if (!input.taskId || !input.handOver) return { ok: false, refusal: 'invalid' }
      const planned = await plan(space, brain, input.taskId, input.handOver)
      if (!planned.ok) return planned
      const command: TaskCommand = { ...base, before: asHandOverTask(planned.task), ...(planned.plan.carriedQuestion ? { carriedQuestion: planned.plan.carriedQuestion, brief: planned.plan.brief } : {}) }
      if (input.handOver.mode !== 'together') return { ok: true, command: save(command) }
      // Work on it now and Take over: the owner is there, so it happens at once; the page opens the session (Take over:
      // the task's own one, which goes on from its current turn's end).
      // Before the write: a runner request queued for the task must not start while it is under way.
      deps.supersedeRunner?.(planned.task.id)
      await track(brain, planned.task.id, { ...planned.plan.patch }, planned.plan.journal)
      const tookOver = planned.plan.session?.sessionId
      deps.log(`[commands] ${input.opId.slice(0, 8)} together: task ${planned.task.id.slice(0, 8)} ${tookOver ? `taken over in session ${tookOver.slice(0, 8)}` : `in desk ${input.handOver.desk}`}`)
      return { ok: true, command: save({ ...command, state: 'applied', ...(planned.plan.brief ? { brief: planned.plan.brief } : {}), ...(tookOver ? { tookOver } : {}) }) }
    }

    if (input.kind === 'review') {
      if (!input.taskId) return { ok: false, refusal: 'invalid' }
      const task = await taskOf(brain, input.taskId)
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (task.status !== 'planned' && task.status !== 'active') return { ok: false, refusal: 'task_closed' }
      // Which reviews it answers is fixed now: applied twice (a crash in between), or after a later run asked for its
      // own review, it takes off these and nothing else.
      const approves = reviewsOn(waitsOf(task.properties), deps.viewer)
      // A routine stays open: the review approves that run, so what would stop a close does not stop it. A wake-up alone
      // ends with the task.
      if (isRoutine(task)) return { ok: true, command: save({ ...base, runOnly: true, approves }) }
      // What would refuse the close refuses Looks good at the click, as Close does: not after the undo window, when the
      // board already showed it done.
      const withRelations = await brain.get(`/engram/${input.taskId}`, { with_relations: 'true' }).catch(() => null) as BrainTaskWithRelations | null
      const refused = await closeRefusal(brain, withRelations ?? task)
      if (refused) return refused
      return { ok: true, command: save({ ...base, approves }) }
    }

    if (input.kind === 'snooze') {
      // Parking (decision task-parking-is-a-snoozed-wait): the snooze goes on the task's wait in the brain, so the
      // task shows as Parked on every device and for every member, and comes back by itself at the date.
      const snooze = input.snooze
      // until "now" brings a parked wait back (the Inbox's "Bring back now").
      if (!snooze || (snooze.until !== SNOOZED_OPEN && snooze.until !== UNPARK && !Number.isFinite(Date.parse(snooze.until)))) return { ok: false, refusal: 'invalid' }
      const target = parkTarget(snooze.key)
      if (!target) return { ok: false, refusal: 'invalid' }
      const parked = await park(brain, target, input.waitId, snooze.until === UNPARK ? null : snooze.until)
      if (!parked) return { ok: false, refusal: 'no_brain' }
      if (parked === 'gone') return { ok: false, refusal: 'unknown_task' }
      if (parked.length === 0) return { ok: false, refusal: input.waitId ? 'unknown_wait' : 'unknown_task' }
      if (snooze.until === UNPARK) deps.store.setSnoozes(deps.store.snoozes(now).filter((s) => s.key !== snooze.key))
      return { ok: true, command: save({ ...base, taskId: target.taskId, state: 'applied', parked }) }
    }

    if (input.kind === 'close') {
      if (!input.taskId) return { ok: false, refusal: 'invalid' }
      const task = await brain.get(`/engram/${input.taskId}`, { with_relations: 'true' }).catch(() => null) as BrainTaskWithRelations | null
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (task.status !== 'planned' && task.status !== 'active') return { ok: false, refusal: 'task_closed' }
      // Closing it would leave its repeating times on a closed task; a wake-up alone ends with it.
      if (isRoutine(task)) return { ok: false, refusal: 'scheduled', message: SCHEDULE_ON }
      const refused = await closeRefusal(brain, task)
      if (refused) return refused
      return { ok: true, command: save(base) }
    }

    if (input.kind === 'end_schedule') {
      if (!input.taskId) return { ok: false, refusal: 'invalid' }
      const task = await brain.get(`/engram/${input.taskId}`, { with_relations: 'true' }).catch(() => null) as BrainTaskWithRelations | null
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (!OPEN.has(task.status)) return { ok: false, refusal: 'task_closed' }
      const notOwner = ownerRefusal(task, 'end its schedule')
      if (notOwner) return notOwner
      // Without a schedule its owner is sent on to Close, not stuck.
      if (!isScheduled(task)) return { ok: false, refusal: 'not_scheduled', message: 'It has no schedule to end: close it instead.' }
      const refused = await closeRefusal(brain, task)
      if (refused) return refused
      return { ok: true, command: save(base) }
    }

    if (input.kind === 'done') {
      if (!input.taskId || !input.waitId) return { ok: false, refusal: 'invalid', message: 'Name the task and the step (waitId) that is done.' }
      const task = await taskOf(brain, input.taskId)
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (!OPEN.has(task.status)) return { ok: false, refusal: 'task_closed' }
      const wait = waitsOf(task.properties).find((w) => w.id === input.waitId && w.kind === 'do' && (!deps.viewer || w.who === deps.viewer))
      if (!wait) return { ok: false, refusal: 'unknown_wait', message: 'That step is not open on the task any more.' }
      // Recorded before anything is written: a retry with the same opId, or the tick, finishes it after a crash.
      const command = save({
        ...base, undoUntil: base.createdAt,
        done: { wait: { who: wait.who, ...(wait.why ? { why: wait.why } : {}), ...(wait.session_id ? { session_id: wait.session_id } : {}), delegated: Boolean(task.properties?.delegate) } },
      })
      return runDone(brain, command)
    }

    if (input.kind === 'got_it') {
      if (!input.taskId || !input.waitId) return { ok: false, refusal: 'invalid', message: 'Name the task and the ask (waitId) you saw.' }
      const task = await taskOf(brain, input.taskId)
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (!OPEN.has(task.status)) return { ok: false, refusal: 'task_closed' }
      const seen = (w: { id: string; who: string; kind?: string }) => w.id === input.waitId && (!deps.viewer || w.who === deps.viewer) && (w.kind === 'review' || w.kind === 'question' || w.kind === undefined)
      const wait = waitsOf(task.properties).find(seen)
      if (!wait) return { ok: false, refusal: 'unknown_wait', message: 'That ask is not open on the task any more.' }
      const said = `${wait.who} got it: ${wait.why?.trim().replace(/\.$/, '') || 'the ask'}.`
      try {
        const { patch } = await trackWaits(brain, task.id, (fresh) => {
          const waits = waitsOf(fresh.properties)
          const left = waits.filter((w) => !seen(w))
          return left.length === waits.length ? null : { ...waitsBody(left), text: said }
        })
        deps.log(`[commands] ${input.opId.slice(0, 8)} got it: task ${task.id.slice(0, 8)}${patch ? '' : ', the ask was taken off meanwhile'}`)
      } catch (err) {
        deps.log(`[commands] ${input.opId.slice(0, 8)} got it failed: ${(err as Error).message}`)
        return { ok: false, refusal: 'no_brain', message: `The task could not be written (${(err as Error).message}); try again.` }
      }
      return { ok: true, command: save({ ...base, undoUntil: base.createdAt, state: 'applied' }) }
    }

    if (SCHEDULE_CONTROLS.includes(input.kind)) {
      if (!input.taskId) return { ok: false, refusal: 'invalid' }
      const task = await taskOf(brain, input.taskId)
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (!OPEN.has(task.status)) return { ok: false, refusal: 'task_closed' }
      const notOwner = ownerRefusal(task, 'change its schedule')
      if (notOwner) return notOwner
      // They act at once and cannot be undone: the same opId again answers with what was done.
      const done = (): Submitted => {
        deps.log(`[commands] ${input.opId.slice(0, 8)} ${input.kind} applied to task ${task.id.slice(0, 8)}`)
        return { ok: true, command: save({ ...base, undoUntil: base.createdAt, state: 'applied' }) }
      }
      const noSchedule: Submitted = { ok: false, refusal: 'not_scheduled', message: 'It has no schedule.' }
      try {
        return await control(brain, task, done, noSchedule)
      } catch (err) {
        deps.log(`[commands] ${input.opId.slice(0, 8)} ${input.kind} failed: ${(err as Error).message}`)
        return { ok: false, refusal: 'no_brain', message: `The task's schedule could not be written (${(err as Error).message}); try again.` }
      }
    }

    if (input.kind === 'reopen') {
      if (!input.taskId) return { ok: false, refusal: 'invalid' }
      if (input.message !== undefined && (!input.message.trim() || input.message.length > MESSAGE_MAX)) return { ok: false, refusal: 'invalid', message: MESSAGE_RULE }
      const checked = await checkReopen(brain, input.taskId)
      if (!checked.ok) return checked
      return { ok: true, command: save(base) }
    }

    if (input.kind === 'follow_up') {
      if (!input.taskId) return { ok: false, refusal: 'invalid' }
      if (!input.message?.trim() || input.message.length > MESSAGE_MAX) return { ok: false, refusal: 'invalid', message: MESSAGE_RULE }
      const task = await taskOf(brain, input.taskId)
      if (!task) return { ok: false, refusal: 'unknown_task' }
      const refused = ownerRefusal(task, 'start a follow-up of this task')
      if (refused) return refused
      return { ok: true, command: save(base) }
    }
    return { ok: false, refusal: 'invalid' }

    /** One of the schedule's controls on an open task of the viewer's, carried out now. */
    async function control(brain: Pick<EmlApi, 'get' | 'post'>, task: BrainTask, done: () => Submitted, noSchedule: Submitted): Promise<Submitted> {
      if (input.kind === 'run_now') {
        if (!isScheduled(task) && !deps.schedule?.listens(task.id)) return noSchedule
        if (!deps.schedule) return noSchedule
        const result = await deps.schedule.runNow(input.spaceId, task)
        if (result === 'unknown_space') return { ok: false, refusal: 'unknown_space' }
        if (result === 'run_open') return { ok: false, refusal: 'run_open', message: 'Its last run is still going: wait for it to finish.' }
        if (result === 'task_working') return { ok: false, refusal: 'task_working', message: 'A session of the task is working right now: nothing is started beside it.' }
        if (result === 'needs_approval') return { ok: false, refusal: 'needs_approval', message: 'Its channel waits for your OK first.' }
        if (result === 'no_project') return { ok: false, refusal: 'no_project', message: NO_PROJECT }
        return done()
      }
      if (input.kind === 'pause_schedule') {
        if (!isScheduled(task)) return noSchedule
        await editTaskSchedule(brain, task.id, (schedule) => setPaused(schedule, true), { text: 'The owner paused its schedule.' })
        deps.schedule?.paused(task.id)
        return done()
      }
      if (input.kind === 'resume_schedule') {
        // A task without a schedule can still be held: the cockpit paused its channel after failures.
        if (!isScheduled(task) && !deps.schedule?.heldAfterFailures(task.id)) return noSchedule
        await editTaskSchedule(brain, task.id, (schedule) => setPaused(schedule, false), { text: 'The owner resumed its schedule: it goes on from now.' })
        deps.schedule?.resumed(task.id)
        return done()
      }
      if (input.kind === 'remove_wake') {
        const had = scheduleOf(task)
        if (!had?.at) return { ok: false, refusal: 'not_scheduled', message: 'It has no wake-up.' }
        await editTaskSchedule(brain, task.id, (schedule) => (schedule?.at ? clearWake(schedule) : schedule), {
          text: (before) => `The owner removed the wake-up${before?.by ? ` (${before.by}'s check-back)` : ''} for ${before?.at ?? had.at}.`,
          onlyWithChange: true,
        })
        return done()
      }
      if (input.kind === 'reschedule_wake') {
        const had = scheduleOf(task)
        const at = input.at && Number.isFinite(Date.parse(input.at)) ? new Date(input.at).toISOString() : null
        if (!at) return { ok: false, refusal: 'invalid', message: 'Name the new time (at).' }
        if (Date.parse(at) <= deps.now()) return { ok: false, refusal: 'invalid', message: 'That time has passed: pick one still to come.' }
        if (!had?.at) return { ok: false, refusal: 'not_scheduled', message: 'It has no wake-up to move.' }
        // The wake-up keeps who it is for and its reason; only the time moves.
        await editTaskSchedule(brain, task.id, (schedule) => (schedule?.at ? setWake(schedule, { at, why: schedule.why, by: schedule.by, bySession: schedule.by_session }) : schedule), {
          text: (before) => `The owner moved the wake-up${before?.by ? ` (${before.by}'s check-back)` : ''} from ${before?.at ?? had.at} to ${at}.`,
          onlyWithChange: true,
        })
        return done()
      }
      const cron = input.cron?.trim()
      if (!cron) return { ok: false, refusal: 'invalid', message: 'Name the repeating time to remove (cron).' }
      const crons = (scheduleOf(task)?.crons ?? []).map((c) => c.trim())
      if (!crons.includes(cron)) return { ok: false, refusal: 'unknown_time', message: `Its schedule has no repeating time "${cron}".` }
      const written = await editTaskSchedule(brain, task.id, (schedule) => removeCron(schedule, cron), {
        text: `The owner removed the repeating time "${cron}".${crons.length === 1 && !scheduleOf(task)?.at ? ' It was its only time: the task has no schedule any more and stays open.' : ''}`,
      })
      if (!written.schedule?.crons?.length) deps.schedule?.cronsEnded?.(task.id)
      // No schedule is left: what this cockpit kept for it goes by the rule for every record (the next pass).
      if (written.schedule === null) deps.log(`[commands] task ${task.id.slice(0, 8)}: its last repeating time was removed, its schedule has ended`)
      return done()
    }
  }

  /**
   * Done on a do wait, step by step from its command, so a retry or the tick after a crash goes on where it stopped:
   * the wait goes with the journal line "<owner> marked done: <what>", then the task's agent is woken with that text
   * (the session that asked for the step, else the task's newest, else a new one). Only a command that took the wait
   * off wakes anyone: one someone else took off meanwhile wakes nobody. A do wait no session asked for (a person's own
   * reminder) on a task nobody is delegated wakes nobody. The check-back stays.
   */
  const finishDone = async (brain: Pick<EmlApi, 'get' | 'post'>, command: TaskCommand): Promise<TaskCommand> => {
    const { wait } = command.done!
    const said = `${wait.who} marked done: ${wait.why?.trim() || 'the step'}`
    let current = command
    if (!current.done!.removed) {
      const { task, patch } = await trackWaits(brain, current.taskId!, (fresh) => {
        const waits = waitsOf(fresh.properties)
        const left = waits.filter((w) => w.id !== current.waitId)
        return left.length === waits.length ? null : { ...waitsBody(left), text: `${said}.` }
      })
      // Gone without this write: taken off by this command before a crash (its journal line says so), or by someone else.
      const ours = patch !== null || journaledSince(task as { entries?: Array<{ kind?: string; at?: string; text?: string | null }> }, `${said}.`, current.createdAt)
      if (!ours) {
        deps.log(`[commands] ${current.opId.slice(0, 8)} done: the step was taken off meanwhile, nobody to wake`)
        return save({ ...current, state: 'applied' })
      }
      current = save({ ...current, done: { ...current.done!, removed: true } })
    }
    if (!wait.session_id && !wait.delegated) {
      deps.log(`[commands] ${current.opId.slice(0, 8)} done: task ${current.taskId!.slice(0, 8)}, nobody to wake`)
      return save({ ...current, state: 'applied' })
    }
    const message = `${said}. See where the task stands and go on.`
    const continued = wait.session_id && deps.deliver && await deps.deliver(wait.session_id, message).catch(() => false)
      ? { sessionId: wait.session_id, how: 'delivered' as const }
      : await continueIn(current.spaceId, current.taskId!, message)
    deps.log(`[commands] ${current.opId.slice(0, 8)} done: task ${current.taskId!.slice(0, 8)}, agent woken (${continued.how})`)
    return save({ ...current, state: 'applied', continued })
  }

  /** A reopened task's message: to its newest session (resumed when stopped), or a new session started with it. */
  const continueIn = async (spaceId: string, taskId: string, message: string): Promise<NonNullable<TaskCommand['continued']>> => {
    const newest = deps.newestSessionOn?.(taskId) ?? null
    if (newest && deps.deliver && await deps.deliver(newest, message).catch(() => false)) return { sessionId: newest, how: 'delivered' }
    const started = deps.startOnTask ? await deps.startOnTask(spaceId, taskId, message).catch(() => null) : null
    if (started) return { sessionId: started, how: 'started' }
    deps.log(`[commands] task ${taskId.slice(0, 8)} : its message reached no session`)
    return { sessionId: newest, how: 'failed' }
  }

  /**
   * A follow-up: a new task in the same project with the same owner, delegate and checkpoint, the message as its
   * brief, linked to the task it follows (derived_from, the board's origin). Planned, so the runner starts its
   * delegate as with any new step. Each part is recorded, so a retry after a failure part-way does it once.
   */
  const makeFollowUp = async (brain: Pick<EmlApi, 'get' | 'post'>, command: TaskCommand): Promise<NonNullable<TaskCommand['followUp']> | null> => {
    const from = await taskOf(brain, command.taskId!)
    if (!from) return null
    const record = (followUp: NonNullable<TaskCommand['followUp']>) => { save({ ...command, followUp }); return followUp }
    let done = command.followUp
    if (!done) {
      const props = from.properties ?? {}
      const name = nameOf(from)
      const created = await brain.post('/engram/task', {
        title: `follow-up-${from.title ?? from.id}`.slice(0, 80),
        display_title: `Follow-up: ${name}`.slice(0, 80),
        content: command.message!.trim(),
        scope: from.scope,
        status: 'planned',
        // the same owners; a task that names none gets the person at the page, else its author (domain/task-owner.ts)
        assignee_ids: ownersFor(from, deps.viewer ?? ownerOf(from) ?? ''),
        ...(props.delegate ? { delegate: props.delegate } : {}),
        ...(props.checkpoint ? { checkpoint: props.checkpoint } : {}),
      }) as { id: string }
      done = record({ taskId: created.id })
    }
    if (!done.linked) {
      await brain.post('/relate', { source_id: done.taskId, target_id: from.id, relation: 'derived_from', detection_method: 'manual', explanation: 'follow-up of' })
      done = record({ ...done, linked: true })
    }
    if (!done.journaled) {
      await track(brain, done.taskId, {}, `Follow-up of ${nameOf(from)}, started from its chat by the owner.`)
      await track(brain, from.id, {}, `A follow-up was started from its chat: Follow-up: ${nameOf(from)} (${done.taskId}).`)
      done = record({ ...done, journaled: true })
    }
    return done
  }

  const apply = async (command: TaskCommand) => {
    const space = deps.space(command.spaceId)
    const brain = space ? deps.brain(space) : null
    const fail = (error: string) => {
      deps.log(`[commands] ${command.opId.slice(0, 8)} ${command.kind} failed: ${error}`)
      save({ ...command, state: 'failed', error })
    }
    if (!space || !brain) return fail('its space or brain is gone')
    try {
      if (command.kind === 'hand_over') {
        const planned = await plan(space, brain, command.taskId!, command.handOver!)
        if (!planned.ok) return fail(planned.refusal)
        // A scheduled hand-over is this one write too: the plan's delegation carries the task's new schedule.
        await track(brain, planned.task.id, { ...planned.plan.patch }, planned.plan.journal)
        if (command.handOver!.mode === 'schedule') deps.keepRecord?.(command.spaceId, planned.task.id)
        save({ ...command, state: 'applied' })
      } else if (command.kind === 'review') {
        const task = await taskOf(brain, command.taskId!)
        if (task && (task.status === 'planned' || task.status === 'active')) {
          // Decided now, after the undo window: a routine when it was chosen or by now, and the task stays open.
          if (command.runOnly || isRoutine(task)) {
            // The reviews on the owner are answered; what others wait for, the owner's open questions and a later run's
            // review stay. None of them left (applied before, or answered meanwhile): nothing is written.
            await trackWaits(brain, task.id, (fresh) => {
              if (!OPEN.has(fresh.status)) return null
              const waits = waitsOf(fresh.properties)
              const left = withoutWaits(waits, command.approves ?? reviewsOn(waits, deps.viewer))
              return left.length === waits.length ? null : { ...waitsBody(left), text: RUN_REVIEWED }
            })
          } else {
            // A wake-up alone ends with the task, as the button said.
            const ends = wakeEnds(task)
            await track(brain, task.id, { status: 'resolved', outcome: 'Reviewed and closed by the owner', waits: null, ...ends.patch }, `Looks good: the owner reviewed the result and closed the task.${ends.said}`)
            if (ends.said) deps.endRecord?.(command.spaceId, task.id)
          }
        }
        save({ ...command, state: 'applied' })
      } else if (command.kind === 'close') {
        const task = await taskOf(brain, command.taskId!)
        if (task && (task.status === 'planned' || task.status === 'active')) {
          // It got repeating times inside the undo window.
          if (isRoutine(task)) return fail(SCHEDULE_ON)
          const ends = wakeEnds(task)
          await track(brain, task.id, { status: 'invalidated', outcome: 'Closed by the owner on the task board', waits: null, ...ends.patch }, `Closed on the task board by the owner: not needed.${ends.said}`)
          if (ends.said) deps.endRecord?.(command.spaceId, task.id)
        }
        save({ ...command, state: 'applied' })
      } else if (command.kind === 'end_schedule') {
        // One write: the schedule goes and the task closes together, so there is never a closed task that still has
        // one, nor an open one that lost it.
        const task = await taskOf(brain, command.taskId!)
        if (task && OPEN.has(task.status)) {
          const had = scheduleOf(task)
          const what = had
            ? `The owner ended its schedule (${scheduleText(had)}) and closed the task.`
            : 'Its schedule had ended already; the owner closed the task.'
          const cleared = task.properties?.schedule ? { schedule: null } : {}
          await track(brain, task.id, { status: 'resolved', outcome: 'Schedule ended and task closed by the owner', waits: null, ...cleared }, what)
        }
        // What this cockpit kept for the schedule ends with it; safe to do again after a crash in between.
        deps.endRecord?.(command.spaceId, command.taskId!)
        save({ ...command, state: 'applied' })
      } else if (command.kind === 'reopen') {
        // Each part is recorded as it is done, so a retry after a crash goes on where it stopped: the message
        // is keyed on the reopened task, not on this run making the change (service-design, retries).
        let current = command
        if (!current.reopened) {
          const checked = await checkReopen(brain, current.taskId!)
          if (!checked.ok) return fail(checked.message ?? checked.refusal)
          const steps = checked.closedSteps ? ` ${checked.closedSteps} closed step${checked.closedSteps === 1 ? '' : 's'} stay closed.` : ''
          const reason = current.reason ? ` Why: ${current.reason}` : ''
          // Active, not planned: the runner starts planned tasks with a delegate, and a reopen starts nothing.
          const how = current.message ? `Reopened by writing in its chat: "${firstLine(current.message)}".` : 'Reopened on the task board by the owner.'
          const answer = await track(brain, checked.task.id, { status: 'active', waits: null, ...reopenPatch(checked.task) }, `${how}${reason}${steps}`) as { reopen_candidates?: ReopenItem[] } | null
          const items = (answer?.reopen_candidates ?? []).map((i) => ({ id: i.id, type: i.type, title: i.title ?? null }))
          current = save({ ...current, reopened: { items, closedSteps: checked.closedSteps } })
          if (items.length > 0) {
            const list = items.map((i) => `${i.type} ${i.title ?? i.id} (${i.id})`).join('; ')
            await track(brain, checked.task.id, {}, `Closed with the task and not back yet: ${list}. They come back through the chat on the owner's yes (eml_update status active).`)
              .catch((err: Error) => deps.log(`[commands] ${current.opId.slice(0, 8)} reopen: listing what closed with it failed: ${err.message}`))
          }
        }
        const continued = current.message && !current.continued ? await continueIn(current.spaceId, current.taskId!, current.message) : current.continued
        save({ ...current, state: 'applied', ...(continued ? { continued } : {}) })
      } else if (command.kind === 'follow_up') {
        const followUp = await makeFollowUp(brain, command)
        if (!followUp) return fail('its task is gone')
        save({ ...command, state: 'applied', followUp })
      }
      deps.log(`[commands] ${command.opId.slice(0, 8)} ${command.kind} applied`)
    } catch (err) {
      fail((err as Error).message)
    }
  }

  return {
    submit,

    async undo(opId: string): Promise<{ ok: true } | { ok: false; refusal: CommandRefusal }> {
      const command = deps.store.get(opId)
      if (!command || command.state === 'undone') return { ok: false, refusal: 'unknown_command' }
      const now = deps.now()
      if (now > Date.parse(command.undoUntil) || command.state === 'failed') return { ok: false, refusal: 'undo_expired' }
      // The schedule's controls and Done act at once and have no undo: Resume undoes a pause.
      if (AT_ONCE.includes(command.kind)) return { ok: false, refusal: 'undo_expired' }
      if (command.kind === 'snooze') {
        const space = deps.space(command.spaceId)
        const brain = space ? deps.brain(space) : null
        if (!brain) return { ok: false, refusal: 'no_brain' }
        const { parked } = command
        const target = parkTarget(command.snooze!.key)
        // Each wait goes back to what it was, not to unparked: one of them may have been parked before. A command
        // stored without what it changed unparks by its key.
        const restored = parked
          ? await setParked(brain, command.taskId!, (w) => { const was = parked.find((p) => isWaitOf(w, p)); return was && (was.until ?? null) }, 'Parking undone by the owner.')
          : target ? await park(brain, target, undefined, null) : []
        if (!restored) return { ok: false, refusal: 'no_brain' }
        if (restored === 'gone' || restored.length === 0) return { ok: false, refusal: 'unknown_wait' }
        // A snooze from before parking lived in the local store; one since then is on the wait.
        deps.store.setSnoozes(deps.store.snoozes(now).filter((s) => s.key !== command.snooze!.key))
      } else if (command.kind === 'hand_over' && command.state === 'applied') {
        const space = deps.space(command.spaceId)
        const brain = space ? deps.brain(space) : null
        if (!brain || !command.before) return { ok: false, refusal: 'no_brain' }
        const undo = planUndo(command.before)
        await track(brain, command.taskId!, { ...undo.patch }, undo.journal)
      }
      save({ ...command, state: 'undone' })
      deps.log(`[commands] ${opId.slice(0, 8)} ${command.kind} undone`)
      return { ok: true }
    },

    /**
     * The owner wrote in a session of a closed task (on a desk, outside the board): the task reopens first, by
     * the board's reopen rules, so its work never runs while it shows as closed. A task that can't be reopened
     * stays closed and its journal says why. Never throws.
     */
    async reopenByWriting(spaceId: string, taskId: string): Promise<'reopened' | 'open' | 'refused'> {
      const space = deps.space(spaceId)
      const brain = space ? deps.brain(space) : null
      if (!brain) return 'refused'
      try {
        const result = await reopenClosed(brain, taskId, 'Reopened by writing in its chat.')
        if (result === 'open') return 'open'
        if (result !== 'reopened') {
          if (result.refused !== 'unknown_task') await track(brain, taskId, {}, `Its chat got a message, but the task stays closed: ${result.message}`).catch(() => {})
          return 'refused'
        }
        deps.changed(spaceId)
        deps.log(`[commands] task ${taskId.slice(0, 8)} reopened by writing in its chat`)
        return 'reopened'
      } catch (err) {
        deps.log(`[commands] task ${taskId.slice(0, 8)} reopen by writing failed: ${(err as Error).message}`)
        return 'refused'
      }
    },

    /** Apply the commands whose undo window is over. */
    tick(): Promise<void> {
      if (ticking) return ticking
      const run = async () => {
        const now = deps.now()
        // A session's split or sort pending here is one that failed part-way: its retry resumes it, not the tick.
        for (const command of deps.store.commands().filter((c) => c.state === 'pending' && c.kind !== 'split' && c.kind !== 'sort' && Date.parse(c.undoUntil) < now)) {
          // A Done left pending (a crash, a brain that did not answer) goes on, unless a call carries it out right now.
          if (command.kind === 'done') await submit({ opId: command.opId, kind: 'done', spaceId: command.spaceId })
          else await apply(command)
        }
        await releaseTogether(now)
      }
      const current = run().finally(() => { if (ticking === current) ticking = null })
      ticking = current
      return current
    },

    every(ms: number): () => void {
      const timer = setInterval(() => { void this.tick() }, ms)
      timer.unref?.()
      return () => clearInterval(timer)
    },

    /** A hand-over of the task can still be undone: nothing may start it yet. */
    held(taskId: string): boolean {
      return deps.store.commands().some((c) => c.kind === 'hand_over' && c.state === 'pending' && c.taskId === taskId)
    },

    /** A hand-over of the task chosen at or after `since` was undone: what it was to start is no longer wanted. */
    undoneSince(taskId: string, since: string): boolean {
      return deps.store.commands().some((c) => c.kind === 'hand_over' && c.state === 'undone' && c.taskId === taskId && Date.parse(c.createdAt) >= Date.parse(since))
    },

    /** The owner works on the task with its delegate (Work on it now): the runner must not start the delegate alone. */
    together(taskId: string): boolean {
      const latest = latestHandOver(taskId)
      return latest !== undefined && isOpenTogether(latest)
    },

    /** When the task's latest hand-over, a Delegate now, was chosen; null when the latest is another kind or there is none. */
    delegatedAt(taskId: string): string | null {
      const latest = latestHandOver(taskId)
      return latest?.handOver?.mode === 'now' ? latest.createdAt : null
    },

    /** The owner chose Start fresh in the task's latest hand-over, a Delegate now: its delegate starts in a new session. */
    startFresh(taskId: string): boolean {
      const latest = latestHandOver(taskId)
      return latest?.handOver?.mode === 'now' && latest.handOver.fresh === true
    },

    /** The agent released when Work on it now ended, while that is still the task's latest hand-over: the board offers "Hand to <agent>". */
    releasedAgent(taskId: string): string | null {
      const latest = latestHandOver(taskId)
      return latest?.handOver?.mode === 'together' && latest.released ? latest.released.agent : null
    },

    /** The decisions and notes the task's latest board reopen listed for the chat (they closed with it). */
    reopenedWith(taskId: string): ReopenItem[] {
      return deps.store.commands().filter((c) => c.kind === 'reopen' && c.state === 'applied' && c.taskId === taskId).at(-1)?.reopened?.items ?? []
    },

    /** The open question the task's latest hand-over carried into the delegate's brief, if any. */
    questionOf(taskId: string): string | undefined {
      return deps.store.commands().filter((c) => c.kind === 'hand_over' && c.state === 'applied' && c.taskId === taskId && c.carriedQuestion).at(-1)?.carriedQuestion
    },

    /** What the delegate of a task handed over with an open question reads first. */
    briefOf(taskId: string): string | undefined {
      return deps.store.commands().filter((c) => c.kind === 'hand_over' && c.state === 'applied' && c.taskId === taskId && c.brief).at(-1)?.brief
    },

    /** The commands still in their undo window, for the board to show their effect. */
    /** The owner is closing or approving the task, and can still undo it. */
    ending(taskId: string): boolean {
      return deps.store.commands().some((c) => c.state === 'pending' && c.taskId === taskId && (c.kind === 'close' || c.kind === 'review' || c.kind === 'end_schedule'))
    },

    pending(): TaskCommand[] {
      const now = deps.now()
      return deps.store.commands().filter((c) => c.state === 'pending' || (c.state === 'applied' && Date.parse(c.undoUntil) >= now))
    },

    snoozes(): Snooze[] {
      return deps.store.snoozes(deps.now())
    },
  }
}

export type TaskCommands = ReturnType<typeof createTaskCommands>
