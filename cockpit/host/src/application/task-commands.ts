import type { MessageOrigin } from '../domain/message-origin.js'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace } from '../brain-space.js'
import { planHandOver, planUndo, type HandOverRefusal, type HandOverRequest, type HandOverTask } from '../domain/hand-over.js'
import type { RunNowRefusal } from '../domain/job.js'
import { clearWake, hasSchedule, removeCron, scheduleOf, scheduleText, setPaused, setWake } from '../domain/task-schedule.js'
import { editTaskSchedule } from './task-schedule-write.js'
import { isStallKey, type Snooze } from '../domain/inbox.js'
import { waitKind, type WaitingOn } from '../domain/task-turn.js'
import type { DelegationFields, ScheduleFields } from '../domain/delegation.js'
import { isParked, isWaitOf, waitsOf, type Wait } from '../domain/task-waits.js'
import { ownerOf, ownersFor } from '../domain/task-owner.js'
import { COCKPIT_HOME } from '../paths.js'
import type { SplitRelation, SplitWhen } from '../domain/split.js'
import { trackWaits } from './task-waits.js'
import { planLink } from '../domain/task-link.js'
import { displayTitleOf, kebabTitle } from '../domain/task-title.js'
import { journaledSince } from './task-router.js'
import { parkWaits, reviewsOn, SNOOZED_OPEN, undoParkWaits, unparkWaits, waitsBody, withoutWaits, type ParkChange, type WaitRef } from '../domain/task-waits.js'

/**
 * The task board's direct actions (decision cockpit-views-read-only-changes-via-ai, 1b): Hand over,
 * the review's main button (Approve / Close task) and Close as done, Snooze, Close, End schedule and Reopen (decision task-board-reopen-action), and from a closed task's chat Send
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
 * A task with repeating times is a routine: the review's Approve approves that one run and the task stays open, Close is
 * refused, and End schedule clears its schedule and closes it. A task with a wake-up alone (an agent's check-back, a
 * reminder) closes like any other: Close as done and Close close it and end the wake-up with it, and the journal says so;
 * the review's Approve (keepCheck) clears the review and keeps the wake-up.
 *
 * Got it on a review, a question or a do wait: the owner saw it. The wait goes and the journal says "<owner> got it: <what>";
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
 * Approve (a review with `keepCheck`) never ends a check: a task with a wake-up stays open, its reviews are
 * answered, and only a task with nothing coming closes. Plain review stays what Close as done is: it closes the task and
 * ends the wake-up. `keep` names the bound decisions and notes that stay valid; without it a task that has any is
 * refused (bound_items) and the page asks. One bound meanwhile stays.
 *
 * Tell: what the owner says to the task's agent from the panel. You decide answers an open question, Try again sends a
 * stopped agent on, a message goes to a task without an open session and starts one, without a delegate. The agent gets
 * it first and the asks it answers come off after, so an agent that cannot be reached leaves the task as it was.
 *
 * Take it makes the viewer the owner of a task nobody owns; Add step makes a planned step of the task, theirs.
 *
 * Nothing fires on a closed task (application/job-runner.ts): a run that was due when its task closed is skipped.
 */

export const UNDO_WINDOW_MS = 8000
/** The journal line of a run the owner approved. */
export const RUN_REVIEWED = 'Run reviewed by the owner: looks good.'
/** The journal line of a result the owner approved on a task whose check is still to come; it begins as an approved run's does, so what reads that answer reads this one. */
export const APPROVED_CHECK_STAYS = `${RUN_REVIEWED} The check still to come stays.`
/** What refuses Close on a task with repeating times, at the click and when it got them inside the undo window. */
export const SCHEDULE_ON = 'Its repeating times are still on: use End schedule and close.'
/** The bound decisions and notes are read this many at a time. */
const BOUND_PAGE = 100
const KEEP_MS = 7 * 24 * 60 * 60 * 1000
/** Work on it now whose session never opened (the page failed): the agent is released after this. */
export const TOGETHER_GRACE_MS = 10 * 60 * 1000

/** 'split' and 'sort' are a session's, not the board's: application/split-session.ts and sort-session.ts carry them out. 'create' is the New task window's. */
export type CommandKind = 'create' | 'hand_over' | 'review' | 'snooze' | 'close' | 'end_schedule' | 'pause_schedule' | 'resume_schedule' | 'run_now' | 'remove_time' | 'remove_wake' | 'reschedule_wake' | 'set_wake' | 'done' | 'got_it' | 'tell' | 'take' | 'add_step' | 'reopen' | 'follow_up' | 'park' | 'remove_wait' | 'split' | 'sort'

/** The schedule's controls on the task: they act at once, without an undo window. */
const SCHEDULE_CONTROLS: readonly CommandKind[] = ['pause_schedule', 'resume_schedule', 'run_now', 'remove_time', 'remove_wake', 'reschedule_wake', 'set_wake']

/** What acts at once and has no undo window: the schedule's controls, Done, Got it, what the owner tells the agent, Take it and Add step. */
const AT_ONCE: readonly CommandKind[] = [...SCHEDULE_CONTROLS, 'done', 'got_it', 'tell', 'take', 'add_step', 'remove_wait']

/** The longest message a closed task's chat takes for Send or As follow-up. */
export const MESSAGE_MAX = 20_000
const MESSAGE_RULE = `Write a message of at most ${MESSAGE_MAX} characters.`

/**
 * The New task window's three modes: with_me (the owner works on it now with the space's agent, in a session of
 * theirs), alone (handed to an agent, now or at a time) and only (a planned task, nothing starts).
 */
export type CreateMode = 'with_me' | 'alone' | 'only'
export const CREATE_MODES: readonly CreateMode[] = ['with_me', 'alone', 'only']
export type TaskPriority = 'urgent' | 'high' | 'normal' | 'low'
export const TASK_PRIORITIES: readonly TaskPriority[] = ['urgent', 'high', 'normal', 'low']

/** What the New task window makes (POST /api/v1/tasks). */
export interface CreateRequest {
  /** What the owner wrote: the task's content, and the first message of a with_me session. */
  text: string
  /** Its name; without one it is taken from the text's first line (domain/task-title.ts). */
  name?: string
  goal?: string
  /** The registry project the task belongs to: its brain project is the task's scope, and a with_me session runs in it. */
  projectId: string
  mode: CreateMode
  /** alone: mode now or schedule, delegate and checkpoint. with_me: the delegate and desk of the together hand-over. */
  handOver?: HandOverRequest
  priority?: TaskPriority
  /** ISO date. */
  dueDate?: string
  /** A step of a task (sub) or a follow-up of one (spun). */
  partOf?: { taskId: string; relation: 'sub' | 'spun' }
  /** An engram the task was made from (a review's "New task"): linked derived_from. */
  derivedFrom?: string
  dependsOn?: string[]
  /** alone: the agent CLI its runs use. with_me: the session's agent CLI, with its model. */
  provider?: string
  model?: string
  /** with_me: the desk its session opens in. */
  deskId?: string
  /** Set by the host from projectId: the brain scope the task is made in. */
  scope?: string
  /** alone with a repeating time: its runs continue the same session (true) or each run starts a new one (false). */
  sameSession?: boolean
}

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
  /** A review: Approve, which keeps a coming check (the task then stays open). Without it the review closes the task. */
  keepCheck?: boolean
  /** A review, Close, End schedule: the bound decisions and notes that stay valid ([]: none). Left out: refused when there are any. */
  keep?: string[]
  /** With `keep`: every bound item the owner was shown. One that is in neither got bound meanwhile and stays. */
  asked?: string[]
  /** Close: end the task's repeating times with it (Not needed on a routine). */
  endSchedule?: boolean
  /** Tell: what the owner says. A message carries `message`, the others `waitId`. */
  tell?: TellHow
  /** Add step: its name. */
  title?: string
  /** Remove one repeating time: its cron text, as the task's schedule lists it. */
  cron?: string
  /** Reschedule the wake-up: its new time (an instant, ISO). */
  at?: string
  /** Done: the id of the do wait the owner did (the Inbox item's waitId). Got it: the review or question they saw. Snooze: the wait to park (none: by the key). Remove wait: the outside wait to take off. */
  waitId?: string
  /** Park: until when the whole task is parked: an ISO date, "open" (no date), or "now" to bring it back. */
  until?: string
  /** Park, Remove wait: the agent that acts at the owner's word in its chat (the task_hold tool); absent: the owner on the board. */
  by?: string
  /** Create: what the New task window makes. */
  create?: CreateRequest
  /** A scheduled hand-over with a repeating time: its runs continue the same session, or each starts a new one (the task's record here). */
  sameSession?: boolean
}

/** You decide on an open question, Try again on a stopped agent, or a message on a task without an open session. */
export type TellHow = 'decide' | 'again' | 'message'
export const TELL_HOWS: readonly TellHow[] = ['decide', 'again', 'message']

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
    /** Its hand-over to an agent alone was submitted. */
    handedOver?: boolean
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
  /** Park: the wait it added (a task without waits) or took off (bringing it back), for Undo. */
  parkedTask?: Pick<ParkChange, 'added' | 'removed'>
  /** A reopen that was applied: what closed with the task and comes back only through the chat, and the steps that stay closed. */
  reopened?: { items: ReopenItem[]; closedSteps: number }
  /** Where a reopen's message went: the session that got it, or the one started with it. Done: where its wake went. */
  continued?: { sessionId: string | null; how: 'delivered' | 'started' | 'failed' }
  /** Done: the wait it takes off, and whether this command took it off (a retry after a crash wakes the agent then). */
  done?: { wait: DoneWait; removed?: boolean }
  /** A stalled step put off: what it was put off until before, for Undo. */
  snoozedBefore?: Snooze
  /** Tell: the waits it answers as they stood, the text for the agent and the session that asked. */
  telling?: { waits: WaitRef[]; text: string; said: string; sessionId?: string }
  /** Add step: the step it made. */
  step?: { taskId: string }
  /** The task a follow-up made, and whether it is linked to the one it follows (a retry skips what is done). */
  followUp?: { taskId: string; linked?: boolean; journaled?: boolean }
  /** Create: the task it made and each step done since, so a retry after a failure part-way does each once. */
  created?: { taskId: string; linked?: boolean; journaled?: boolean; handedOver?: boolean; sessionId?: string }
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
  /** Tell: no session could be given the owner's words, nor started with them. The task is as it was. */
  | 'not_delivered'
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
  properties?: { assignee_ids?: string[]; delegate?: string; checkpoint?: string; delegation?: DelegationFields; schedule?: ScheduleFields | null; waits?: unknown; waiting_on?: WaitingOn; display_title?: string; goal?: string; provider?: string }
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
  deliver?(sessionId: string, text: string, origin: MessageOrigin): Promise<boolean>
  /**
   * Work on it now or Take over: a task runner request still queued for the task is revoked (domain/task-lease.ts),
   * so it never starts beside the session the owner works in.
   */
  supersedeRunner?(taskId: string): void
  /**
   * Start a session of the owner's own on the task with this prompt (a task without a session to wake). Create with_me
   * names its project, desk, agent CLI and model.
   */
  startOnTask?(spaceId: string, taskId: string, prompt: string, promptBy: MessageOrigin, opts?: StartOptions): Promise<string | null>
  /** The brain project of a registry project of the space; undefined when the space has no such project. Without it a create's projectId is the brain project. */
  brainProject?(space: BrainSpace, projectId: string): string | null | undefined
  /** End a session and put it away (Undo of a create with_me). */
  endSession?(sessionId: string): Promise<void>
  /** The task's record here: its repeating runs continue the same session or start a new one (application/task-record.ts). */
  setSameSession?(spaceId: string, taskId: string, same: boolean): void
  /**
   * Start a session of the space's agent beside the task now, with no pane and no delegate: its id once it runs and has
   * the prompt, or why it could not. Nothing is queued: a start that is not made here is not made later.
   */
  startBeside?(spaceId: string, taskId: string, prompt: string): Promise<{ sessionId: string } | { refusal: 'no_project' | 'not_delivered' | 'task_closed'; message: string }>
  /** Give an open session the owner's words: it has them, it cannot take them now (busy), or it is no session to write to (gone). */
  say?(sessionId: string, text: string): Promise<'delivered' | 'busy' | 'gone'>
  /** The task's newest open session, a helper's too. */
  openSessionOn?(taskId: string): string | null
  /** The task's delegation has an open request: a session beside it would use that up. True while it is not known. */
  requested?(taskId: string): boolean
  /**
   * What holds the task's requested start back so nothing starts its delegate (its parent not in progress, an answer it
   * waits on first, no project, a dropped step), as the last board says; null when the runner or its schedule starts
   * it. Null while it is not known.
   */
  startHold?(taskId: string): string | null
  /** The task has open steps, so a review asked of it is held back. */
  hasOpenSteps?(taskId: string): boolean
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

/** Where and how a session of the owner's own starts on a task. */
export interface StartOptions { projectId?: string; deskId?: string; provider?: string; model?: string; title?: string }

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
  ...(t.properties?.provider ? { provider: t.properties.provider } : {}),
})

/** The longest name a person gives a task here (its display_title). */
export const TASK_NAME_MAX = 80
/** The longest goal a hand-over sets. */
export const TASK_GOAL_MAX = 500
/** A step's anchor from its name: kebab, "step" when nothing of it is left. */
const slugOf = (title: string) => title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'step'

/** A new task's name as people read it (null: only its anchor), and its kebab anchor: the name given, else the text's first line. */
export function newTaskName(text: string, name?: string): { display: string | null; anchor: string; name: string } {
  const source = name?.trim() || firstLine(text)
  const display = displayTitleOf(source)
  return { display, anchor: kebabTitle(source) ?? kebabTitle(text) ?? 'task', name: display ?? source }
}

/** The opId of the hand-over a create or a split makes inside its own operation. */
export const innerHandOver = (opId: string) => `${opId}:hand`

/**
 * What a tell answers and says: the waits as they stand, the text for the agent and the journal line; null when the ask
 * it names is not open. A message answers every open ask on the viewer, since no session is left to answer singly; parked asks and reviews held back stay.
 */
export function planTell(how: TellHow, waits: readonly Wait[], facts: { viewer?: string; waitId?: string; message?: string; now: number; holdReviews?: boolean }): TaskCommand['telling'] | null {
  const mine = waits.filter((w) => (!facts.viewer || w.who === facts.viewer) && waitKind(w) !== 'outside')
  const who = facts.viewer ?? 'The owner'
  const refs = (list: readonly Wait[]) => list.map((w) => ({ id: w.id, ...(w.since ? { since: w.since } : {}) }))
  if (how === 'message') {
    // A parked ask and a review held back stay: the owner put one off and was not shown the other.
    const open = mine.filter((w) => !isParked(w, facts.now) && !(facts.holdReviews && waitKind(w) === 'review'))
    const asks = open.filter((w) => w.why?.trim()).map((w) => `- ${waitKind(w)}: ${w.why!.trim()}`)
    return {
      waits: refs(open),
      said: `${who} wrote: ${facts.message}`,
      text: [`${who}, who you work for, wrote on this task:`, facts.message!, ...(asks.length > 0 ? [`Open on it until now:\n${asks.join('\n')}`] : [])].join('\n\n'),
    }
  }
  const wait = mine.find((w) => w.id === facts.waitId && (how === 'decide' ? waitKind(w) === 'question' || waitKind(w) === 'go' : waitKind(w) === 'stopped'))
  if (!wait) return null
  const what = wait.why?.trim() || (how === 'decide' ? 'the question' : 'no reason given')
  return {
    waits: refs([wait]),
    ...(wait.session_id ? { sessionId: wait.session_id } : {}),
    ...(how === 'decide'
      ? { said: `${who} left the decision to the agent: ${what}`, text: `${who} says: you decide. Your question was: "${what}". Use your own judgement, say what you chose and why, and go on.` }
      : { said: `${who} said: try again. It had stopped: ${what}`, text: `${who} says: try again. The work had stopped: "${what}". See what failed and go on.` }),
  }
}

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

  /** Who acts, for the journal: the owner on the board, or an agent at the owner's word in its chat. */
  const actor = (by: string | undefined) => {
    const owner = deps.viewer ?? 'the owner'
    return by ? `${by} at ${owner}'s word` : owner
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
   * The hand-over a create makes inside it: none for only; with_me works on it together in a session of the owner's own
   * in its desk; alone hands it over now or at a time, with checkpoint after unless one is given. Without a delegate the
   * space's agent is it. The goal and name are the create's own, not the hand-over's.
   */
  const handOverOf = async (space: BrainSpace, req: CreateRequest): Promise<HandOverRequest | null | { ok: false; refusal: CommandRefusal; message: string }> => {
    if (req.mode === 'only') return null
    const delegate = req.handOver?.delegate || space.agent || (await deps.agentsOf(space))[0]
    if (!delegate) return { ok: false, refusal: 'delegate_not_in_space', message: 'The space has no agent to work on it.' }
    if (req.mode === 'with_me') {
      const desk = req.deskId ?? req.handOver?.desk
      if (!desk) return { ok: false, refusal: 'invalid', message: 'With me starts a session: name the desk it opens in (deskId).' }
      return { mode: 'together', delegate, desk }
    }
    const given = req.handOver
    if (!given || (given.mode !== 'now' && given.mode !== 'schedule')) return { ok: false, refusal: 'invalid', message: 'An agent alone starts now or at a time: handOver.mode is now or schedule.' }
    const { goal: _goal, name: _name, desk: _desk, ...rest } = given
    return { ...rest, delegate, checkpoint: given.checkpoint ?? 'after', ...(req.provider !== undefined ? { provider: req.provider } : {}) }
  }

  /** What a hand-over of a task not made yet would refuse: checked against the task as it will be. */
  const checkDraft = async (space: BrainSpace, named: { display: string | null; anchor: string }, goal: string | undefined, req: HandOverRequest): Promise<{ ok: true } | { ok: false; refusal: CommandRefusal; message?: string }> => {
    const draft: HandOverTask = { id: 'new', status: 'planned', title: named.anchor, ...(named.display ? { displayTitle: named.display } : {}), ...(deps.viewer ? { owner: deps.viewer } : {}), ...(goal ? { goal } : {}) }
    const planned = planHandOver(draft, req, { agents: await deps.agentsOf(space), now: iso(deps.now()), ownSession: null })
    return planned.ok ? { ok: true } : planned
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

  /** The decisions and notes bound to the task: they close with it, except those the owner keeps. */
  const boundOn = async (brain: Pick<EmlApi, 'get'>, taskId: string): Promise<ReopenItem[]> => {
    const items: ReopenItem[] = []
    for (;;) {
      const listed = await brain.get('/list', { task_id: taskId, binding: 'task', status: 'active', limit: BOUND_PAGE, offset: items.length }) as { engrams?: Array<{ id: string; type?: string; title?: string | null }> } | null
      const page = listed?.engrams ?? []
      items.push(...page.map((e) => ({ id: e.id, type: e.type ?? 'note', title: e.title ?? null })))
      if (page.length < BOUND_PAGE) return items
    }
  }

  /**
   * The close's `keep`: what the owner kept, as far as it is still bound, and what got bound after they chose (it was
   * not asked about, so it stays). Nothing when nothing is bound. A command without `keep` sends none.
   */
  const keepOf = async (brain: Pick<EmlApi, 'get'>, command: TaskCommand): Promise<Record<string, unknown>> => {
    if (command.keep === undefined) return {}
    const bound = await boundOn(brain, command.taskId!)
    if (bound.length === 0) return {}
    const asked = new Set(command.asked ?? [])
    return { keep: bound.map((b) => b.id).filter((id) => command.keep!.includes(id) || !asked.has(id)) }
  }

  /** Why a task cannot be closed from the board: it has open steps, or decisions and notes bound to it; null when it can. */
  const closeRefusal = async (brain: Pick<EmlApi, 'get'>, task: BrainTaskWithRelations, keep?: string[]): Promise<{ ok: false; refusal: CommandRefusal; message: string } | null> => {
    const steps = (task.relations ?? []).filter((r) => r.relation === 'part_of' && r.target_id === task.id).map((r) => r.source_id)
    for (const id of steps) {
      const step = await taskOf(brain, id)
      if (step && OPEN.has(step.status)) return { ok: false, refusal: 'open_steps', message: 'This task still has open steps: close or move them first.' }
    }
    if (keep === undefined && (await boundOn(brain, task.id).catch(() => [])).length > 0) return { ok: false, refusal: 'bound_items', message: 'Decisions or notes are bound to this task: close it in the chat, which asks which of them stay.' }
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
    // A tell or an Add step that did not finish goes on where it stopped; one that was refused is tried again by the same click.
    if (existing && (existing.kind === 'tell' || existing.kind === 'add_step') && (existing.state === 'pending' || existing.state === 'failed')) {
      const space = deps.space(existing.spaceId)
      const brain = space ? deps.brain(space) : null
      if (!brain) return { ok: false, refusal: 'no_brain' }
      return existing.kind === 'tell' ? runTell(brain, existing, false) : runAddStep(brain, existing, true)
    }
    // A create that did not finish goes on where it stopped, by the same click.
    if (existing?.kind === 'create' && (existing.state === 'pending' || existing.state === 'failed')) {
      const space = deps.space(existing.spaceId)
      const brain = space ? deps.brain(space) : null
      return brain ? runCreate(brain, existing, true) : { ok: false, refusal: 'no_brain' }
    }
    if (existing) return { ok: true, command: existing }
    const space = deps.space(input.spaceId)
    if (!space) return { ok: false, refusal: 'unknown_space' }
    const brain = deps.brain(space)
    if (!brain) return { ok: false, refusal: 'no_brain' }
    const now = deps.now()
    const base: TaskCommand = { ...input, createdAt: iso(now), undoUntil: iso(now + UNDO_WINDOW_MS), state: 'pending' }

    if (input.kind === 'create') {
      const req = input.create
      const text = req?.text?.trim()
      if (!req || !text || text.length > MESSAGE_MAX || !CREATE_MODES.includes(req.mode) || !req.projectId?.trim()) {
        return { ok: false, refusal: 'invalid', message: `Write what the task is (at most ${MESSAGE_MAX} characters) and name its project and mode (${CREATE_MODES.join(' · ')}).` }
      }
      if ((req.name?.trim().length ?? 0) > TASK_NAME_MAX) return { ok: false, refusal: 'invalid', message: `name has at most ${TASK_NAME_MAX} characters` }
      if ((req.goal?.trim().length ?? 0) > TASK_GOAL_MAX) return { ok: false, refusal: 'invalid', message: `goal has at most ${TASK_GOAL_MAX} characters` }
      if (req.priority !== undefined && !TASK_PRIORITIES.includes(req.priority)) return { ok: false, refusal: 'invalid', message: `priority is one of ${TASK_PRIORITIES.join(', ')}` }
      // A brain project: the registry project's, or the id itself without a registry to ask.
      const brainProject = deps.brainProject ? deps.brainProject(space, req.projectId) : req.projectId
      if (brainProject === undefined) return { ok: false, refusal: 'invalid', message: 'No such project in this space.' }
      if (brainProject === null) return { ok: false, refusal: 'no_project', message: 'That project has no project in the brain to hold the task: pick another.' }
      if (req.partOf) {
        const from = await taskOf(brain, req.partOf.taskId)
        if (!from) return { ok: false, refusal: 'unknown_task' }
        // A step goes under an open task only; a follow-up may follow a closed one.
        if (req.partOf.relation === 'sub' && !OPEN.has(from.status)) return { ok: false, refusal: 'task_closed', message: 'A step goes under an open task, and this one is closed.' }
      }
      const handOver = await handOverOf(space, req)
      if (handOver && 'refusal' in handOver) return handOver
      const goal = req.goal?.trim()
      if (handOver) {
        // Everything a hand-over could refuse is refused now, before anything is written.
        const checked = await checkDraft(space, newTaskName(text, req.name), goal, handOver)
        if (!checked.ok) return checked
      }
      const create: CreateRequest = {
        ...req, text, scope: `project.${brainProject}`,
        ...(req.name?.trim() ? { name: req.name.trim() } : {}), ...(goal ? { goal } : {}),
        ...(handOver ? { handOver } : {}),
      }
      return runCreate(brain, save({ ...base, create }), false)
    }

    if (input.kind === 'hand_over') {
      if (!input.taskId || !input.handOver) return { ok: false, refusal: 'invalid' }
      const planned = await plan(space, brain, input.taskId, input.handOver)
      if (!planned.ok) return planned
      // The provider goes into what the undo restores only when this hand-over changes it.
      const command: TaskCommand = { ...base, before: { ...asHandOverTask(planned.task), ...('provider' in planned.plan.patch ? { provider: planned.task.properties?.provider ?? null } : {}) }, ...(planned.plan.carriedQuestion ? { carriedQuestion: planned.plan.carriedQuestion, brief: planned.plan.brief } : {}) }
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
      // Approve names the review it was clicked on: another one on the task stays.
      const reviews = reviewsOn(waitsOf(task.properties), deps.viewer)
      const approves = input.keepCheck && input.waitId ? reviews.filter((r) => r.id === input.waitId) : reviews
      // A routine stays open: the review approves that run, so what would stop a close does not stop it. A wake-up alone
      // ends with the task.
      if (isRoutine(task)) return { ok: true, command: save({ ...base, runOnly: true, approves }) }
      // Approve with a check coming: the check stays, so the task stays open.
      if (input.keepCheck && scheduleOf(task)?.at) return { ok: true, command: save({ ...base, runOnly: true, approves }) }
      // What would refuse the close refuses Close task / Close as done at the click, as Close does: not after the undo window, when the
      // board already showed it done.
      const withRelations = await brain.get(`/engram/${input.taskId}`, { with_relations: 'true' }).catch(() => null) as BrainTaskWithRelations | null
      const refused = await closeRefusal(brain, withRelations ?? task, input.keep)
      if (refused) return refused
      return { ok: true, command: save({ ...base, approves }) }
    }

    if (input.kind === 'snooze') {
      // Parking (decision task-parking-is-a-snoozed-wait): the snooze goes on the task's wait in the brain, so the
      // task shows as Parked on every device and for every member, and comes back by itself at the date.
      const snooze = input.snooze
      // until "now" brings a parked wait back (the Inbox's "Bring back now").
      if (!snooze || (snooze.until !== SNOOZED_OPEN && snooze.until !== UNPARK && !Number.isFinite(Date.parse(snooze.until)))) return { ok: false, refusal: 'invalid' }
      // A stalled step has no wait to park: it is put off here, on this cockpit, and only until a date.
      if (isStallKey(snooze.key)) {
        if (snooze.until === SNOOZED_OPEN) return { ok: false, refusal: 'invalid', message: 'A stalled step is put off until a date.' }
        const before = deps.store.snoozes(now).find((s) => s.key === snooze.key)
        const others = deps.store.snoozes(now).filter((s) => s.key !== snooze.key)
        deps.store.setSnoozes(snooze.until === UNPARK ? others : [...others, { key: snooze.key, until: snooze.until }])
        return { ok: true, command: save({ ...base, state: 'applied', ...(before ? { snoozedBefore: before } : {}) }) }
      }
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
      if (isRoutine(task)) {
        if (!input.endSchedule) return { ok: false, refusal: 'scheduled', message: SCHEDULE_ON }
        const notOwner = ownerRefusal(task, 'end its schedule')
        if (notOwner) return notOwner
      }
      const refused = await closeRefusal(brain, task, input.keep)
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
      const refused = await closeRefusal(brain, task, input.keep)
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

    if (input.kind === 'park') {
      const until = input.until
      if (!input.taskId || !until || (until !== SNOOZED_OPEN && until !== UNPARK && !Number.isFinite(Date.parse(until)))) {
        return { ok: false, refusal: 'invalid', message: 'until is a date, "open" (no date) or "now" (bring it back).' }
      }
      const task = await taskOf(brain, input.taskId)
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (!OPEN.has(task.status)) return { ok: false, refusal: 'task_closed' }
      const notOwner = ownerRefusal(task, until === UNPARK ? 'bring it back' : 'park it')
      if (notOwner) return notOwner
      const owner = task.properties?.assignee_ids?.[0] ?? deps.viewer ?? 'owner'
      const who = actor(input.by)
      const text = until === UNPARK ? `Brought back by ${who}.` : until === SNOOZED_OPEN ? `Parked by ${who} until further notice.` : `Parked by ${who} until ${until}.`
      let change: ParkChange | null = null
      try {
        await trackWaits(brain, task.id, (fresh) => {
          const waits = waitsOf(fresh.properties)
          change = until === UNPARK ? unparkWaits(waits) : parkWaits(waits, { until, owner, now: iso(now) })
          return change.changed.length > 0 || change.added || change.removed ? { ...waitsBody(change.waits), text } : null
        })
      } catch (err) {
        deps.log(`[commands] ${input.opId.slice(0, 8)} park failed: ${(err as Error).message}`)
        return { ok: false, refusal: 'no_brain', message: `The task could not be written (${(err as Error).message}); try again.` }
      }
      const done = change as ParkChange | null
      if (!done || (done.changed.length === 0 && !done.added && !done.removed)) {
        return { ok: false, refusal: 'unknown_wait', message: until === UNPARK ? 'It is not parked.' : 'It is parked like that already.' }
      }
      return { ok: true, command: save({ ...base, state: 'applied', parked: done.changed, parkedTask: { ...(done.added ? { added: done.added } : {}), ...(done.removed ? { removed: done.removed } : {}) } }) }
    }

    if (input.kind === 'remove_wait') {
      if (!input.taskId || !input.waitId) return { ok: false, refusal: 'invalid', message: 'Name the task and the wait (waitId) to remove.' }
      const task = await taskOf(brain, input.taskId)
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (!OPEN.has(task.status)) return { ok: false, refusal: 'task_closed' }
      const notOwner = ownerRefusal(task, 'remove a wait from it')
      if (notOwner) return notOwner
      // Only a wait on someone outside: the others have their own answers (Done, Got it, the reply), which tell the agent.
      const outside = (w: Wait) => w.id === input.waitId && waitKind(w) === 'outside'
      const wait = waitsOf(task.properties).find(outside)
      if (!wait) return { ok: false, refusal: 'unknown_wait', message: 'The task has no wait on someone outside with that id.' }
      const said = `${actor(input.by)} removed the wait on ${wait.who}${wait.why?.trim() ? `: ${wait.why.trim().replace(/\.$/, '')}` : ''}.`
      try {
        await trackWaits(brain, task.id, (fresh) => {
          const waits = waitsOf(fresh.properties)
          const left = waits.filter((w) => !outside(w))
          return left.length === waits.length ? null : { ...waitsBody(left), text: said }
        })
      } catch (err) {
        deps.log(`[commands] ${input.opId.slice(0, 8)} remove wait failed: ${(err as Error).message}`)
        return { ok: false, refusal: 'no_brain', message: `The task could not be written (${(err as Error).message}); try again.` }
      }
      return { ok: true, command: save({ ...base, undoUntil: base.createdAt, state: 'applied' }) }
    }

    if (input.kind === 'got_it') {
      if (!input.taskId || !input.waitId) return { ok: false, refusal: 'invalid', message: 'Name the task and the ask (waitId) you saw.' }
      const task = await taskOf(brain, input.taskId)
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (!OPEN.has(task.status)) return { ok: false, refusal: 'task_closed' }
      const seen = (w: { id: string; who: string; kind?: string }) => w.id === input.waitId && (!deps.viewer || w.who === deps.viewer) && waitKind(w) !== 'stopped' && waitKind(w) !== 'outside'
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

    if (input.kind === 'tell') {
      const message = input.message?.trim()
      if (!input.taskId || !input.tell || !TELL_HOWS.includes(input.tell)) return { ok: false, refusal: 'invalid' }
      if (input.tell === 'message' && (!message || message.length > MESSAGE_MAX)) return { ok: false, refusal: 'invalid', message: MESSAGE_RULE }
      const task = await taskOf(brain, input.taskId)
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (!OPEN.has(task.status)) return { ok: false, refusal: 'task_closed' }
      const planned = planTell(input.tell, waitsOf(task.properties), { viewer: deps.viewer, waitId: input.waitId, message, now, holdReviews: deps.hasOpenSteps?.(task.id) ?? false })
      if (!planned) return { ok: false, refusal: 'unknown_wait', message: 'That ask is not open on the task any more.' }
      return runTell(brain, save({ ...base, undoUntil: base.createdAt, telling: planned }), false)
    }

    if (input.kind === 'take') {
      if (!input.taskId || !deps.viewer) return { ok: false, refusal: 'invalid' }
      const task = await taskOf(brain, input.taskId)
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (!OPEN.has(task.status)) return { ok: false, refusal: 'task_closed' }
      const owner = task.properties?.assignee_ids?.[0]
      if (owner && owner !== deps.viewer) return { ok: false, refusal: 'not_owner', message: `${owner} owns it already.` }
      try {
        let taken: string | undefined
        await trackWaits(brain, task.id, (fresh) => {
          taken = (fresh.properties as BrainTask['properties'])?.assignee_ids?.[0]
          return taken ? null : { assignee_ids: [deps.viewer], text: `${deps.viewer} took it: they own the task now.` }
        })
        if (taken && taken !== deps.viewer) return { ok: false, refusal: 'not_owner', message: `${taken} owns it already.` }
      } catch (err) {
        deps.log(`[commands] ${input.opId.slice(0, 8)} take failed: ${(err as Error).message}`)
        return { ok: false, refusal: 'no_brain', message: `The task could not be written (${(err as Error).message}); try again.` }
      }
      return { ok: true, command: save({ ...base, undoUntil: base.createdAt, state: 'applied' }) }
    }

    if (input.kind === 'add_step') {
      const title = input.title?.trim()
      if (!input.taskId || !title || title.length > TASK_NAME_MAX) return { ok: false, refusal: 'invalid', message: `Name the step in at most ${TASK_NAME_MAX} characters.` }
      const task = await taskOf(brain, input.taskId)
      if (!task) return { ok: false, refusal: 'unknown_task' }
      if (!OPEN.has(task.status)) return { ok: false, refusal: 'task_closed' }
      return runAddStep(brain, save({ ...base, undoUntil: base.createdAt }), false)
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
        if (result === 'run_open') return { ok: false, refusal: 'run_open', message: 'Its last run is still going or waits to start: wait for it to finish.' }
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
      if (input.kind === 'set_wake') {
        const at = input.at && Number.isFinite(Date.parse(input.at)) ? new Date(input.at).toISOString() : null
        if (!at) return { ok: false, refusal: 'invalid', message: 'Name the time (at).' }
        if (Date.parse(at) <= deps.now()) return { ok: false, refusal: 'invalid', message: 'That time has passed: pick one still to come.' }
        if (scheduleOf(task)?.paused) return { ok: false, refusal: 'invalid', message: 'Its schedule is paused: resume it first.' }
        if (scheduleOf(task)?.at) return { ok: false, refusal: 'invalid', message: 'It has a next look already: change that one.' }
        // No delegate: the home's own agent looks, as the schedule tool does (jobs.ts by()); another member's agent would run it.
        const space = deps.space(input.spaceId)!
        const by = task.properties?.delegate ?? space.agent ?? (await deps.agentsOf(space))[0]
        if (!by) return { ok: false, refusal: 'delegate_not_in_space', message: 'The space has no agent to look at it.' }
        // Judged again on the schedule it writes to: an agent may have set its own look meanwhile.
        let taken = false
        await editTaskSchedule(brain, task.id, (schedule) => {
          taken = Boolean(schedule?.at || schedule?.paused)
          return taken ? schedule : setWake(schedule, { at, by })
        }, { text: `The owner set a next look for ${by}: ${at}.`, onlyWithChange: true })
        if (taken) return { ok: false, refusal: 'invalid', message: 'Its schedule changed meanwhile: look at it again.' }
        deps.keepRecord?.(input.spaceId, task.id)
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
    const continued = wait.session_id && deps.deliver && await deps.deliver(wait.session_id, message, 'notice').catch(() => false)
      ? { sessionId: wait.session_id, how: 'delivered' as const }
      : await continueIn(current.spaceId, current.taskId!, message, 'notice')
    deps.log(`[commands] ${current.opId.slice(0, 8)} done: task ${current.taskId!.slice(0, 8)}, agent woken (${continued.how})`)
    return save({ ...current, state: 'applied', continued })
  }

  /**
   * A tell carried out: the agent gets the text (the session that asked, else the task's newest, as long as one is open;
   * else a new session started with it), and only then the asks it answers come off. An open session that cannot take it
   * now is never doubled by a second one. Said, or refused with nothing changed: a crash in between leaves the asks, and the
   * tick (`resumed`) only finishes what was said, it never says it.
   */
  const runTell = async (brain: Pick<EmlApi, 'get' | 'post'>, command: TaskCommand, resumed: boolean): Promise<Submitted> => {
    const telling = command.telling!
    let current = command
    const refused = (refusal: CommandRefusal, why: string): Submitted => {
      save({ ...current, state: 'failed', error: why })
      deps.log(`[commands] ${current.opId.slice(0, 8)} tell reached no session: ${why}`)
      return { ok: false, refusal, message: `The agent could not be told: ${why}. Nothing changed.` }
    }
    try {
      if (!current.continued) {
        if (resumed) return refused('not_delivered', 'the cockpit stopped before it was said')
        const task = await brain.get(`/engram/${current.taskId}`) as BrainTask
        if (!OPEN.has(task.status)) return refused('task_closed', 'the task is closed')
        // You decide and Try again answer one ask: answered meanwhile, there is nothing left to say.
        const open = waitsOf(task.properties)
        if (current.tell !== 'message' && !open.some((w) => telling.waits.some((r) => isWaitOf(w, r)))) return refused('unknown_wait', 'that ask is not open any more')
        const newest = deps.openSessionOn?.(current.taskId!) ?? null
        const targets = [...new Set([telling.sessionId, newest])].filter((id): id is string => Boolean(id) && deps.sessionOpen?.(id!) !== false)
        let told: string | null = null
        for (const id of targets) {
          const how = await deps.say?.(id, telling.text) ?? 'gone'
          if (how === 'busy') return refused('not_delivered', 'its session cannot take a message right now; write in its chat')
          if (how === 'delivered') { told = id; break }
        }
        if (told) current = save({ ...current, state: 'pending', continued: { sessionId: told, how: 'delivered' } })
        else {
          // Its delegate is to start: the asks this answers come off and it starts with the words, in its start brief
          // (briefOf) and in the journal it reads. A second session would use the request up. Only when something
          // other than these asks holds the start back is the message refused: nothing would carry it to the agent.
          const asked = deps.requested?.(current.taskId!) ?? false
          const answers = telling.waits.some((r) => open.some((w) => isWaitOf(w, r)))
          const hold = asked && !answers ? deps.startHold?.(current.taskId!) ?? null : null
          if (hold) return refused('not_delivered', `${task.properties?.delegate ?? 'its agent'} is handed the task but cannot start yet: ${hold}`)
          if (asked) {
            current = save({ ...current, state: 'pending', continued: { sessionId: null, how: 'started' } })
          } else {
            const prompt = `${telling.text}\n\nThis is task ${current.taskId} ("${nameOf(task)}"). Read it and its journal first (eml_get); no session was open on it. You work on it with its owner; it is not handed to you alone.`
            const started = await deps.startBeside?.(current.spaceId, current.taskId!, prompt) ?? { refusal: 'not_delivered' as const, message: 'no session can be started here' }
            if ('refusal' in started) return refused(started.refusal, started.message)
            current = save({ ...current, state: 'pending', continued: { sessionId: started.sessionId, how: 'started' } })
          }
        }
      }
      await trackWaits(brain, current.taskId!, (fresh) => {
        if (!OPEN.has(fresh.status)) return null
        const waits = waitsOf(fresh.properties)
        const left = withoutWaits(waits, telling.waits)
        // The session's own answer may have taken them off already: the words stay in the journal all the same.
        const written = journaledSince(fresh, telling.said, current.createdAt)
        if (left.length === waits.length && written) return null
        return { ...(left.length === waits.length ? {} : waitsBody(left)), text: telling.said }
      })
      deps.log(`[commands] ${current.opId.slice(0, 8)} tell ${current.tell}: task ${current.taskId!.slice(0, 8)} (${current.continued?.how})`)
      return { ok: true, command: save({ ...current, state: 'applied' }) }
    } catch (err) {
      deps.log(`[commands] ${current.opId.slice(0, 8)} tell failed: ${(err as Error).message}`)
      // Told already: what is left to write is the tick's, and the page does not say it twice.
      if (current.continued) return { ok: true, command: current }
      return refused('no_brain', `the task could not be read (${(err as Error).message})`)
    }
  }

  /**
   * Add step from its command: the step is made once. A retry after a create whose answer was lost finds the step by its
   * name under the task.
   */
  const runAddStep = async (brain: Pick<EmlApi, 'get' | 'post'>, command: TaskCommand, retried: boolean): Promise<Submitted> => {
    const title = command.title!.trim()
    let current = command
    try {
      if (!current.step) {
        const task = await brain.get(`/engram/${current.taskId}`, { with_relations: 'true' }) as BrainTaskWithRelations
        let made: string | undefined
        for (const r of retried ? (task.relations ?? []).filter((r) => r.relation === 'part_of' && r.target_id === task.id) : []) {
          // A read that fails ends the retry: only a step known not to be there is made.
          const step = await brain.get(`/engram/${r.source_id}`).catch((err: { status?: number }) => { if (err.status === 404) return null; throw err }) as (BrainTask & { created_at?: string }) | null
          if (step && OPEN.has(step.status) && step.properties?.display_title === title && Date.parse(step.created_at ?? '') >= Date.parse(current.createdAt)) { made = step.id; break }
        }
        made ??= (await brain.post('/engram/task', {
          title: slugOf(title), display_title: title, content: title, scope: task.scope, status: 'planned', parent_id: task.id, assignee_ids: ownersFor(task, deps.viewer ?? ownerOf(task) ?? ''),
        }) as { id: string }).id
        current = save({ ...current, step: { taskId: made } })
      }
      // The step is there: a journal line that cannot be written does not undo it.
      await track(brain, current.taskId!, {}, `The owner added the step "${title}" (${current.step!.taskId}).`)
        .catch((err: Error) => deps.log(`[commands] ${current.opId.slice(0, 8)} add step: its journal line failed: ${err.message}`))
      return { ok: true, command: save({ ...current, state: 'applied' }) }
    } catch (err) {
      deps.log(`[commands] ${current.opId.slice(0, 8)} add step failed: ${(err as Error).message}`)
      // Refused: the page says so, and the tick does not add it behind its back.
      save({ ...current, state: 'failed', error: (err as Error).message })
      return { ok: false, refusal: 'no_brain', message: `The step could not be added (${(err as Error).message}); try again.` }
    }
  }

  /**
   * Create from its command, each step recorded once done so a retry by the same click goes on where it stopped: the
   * task (a retry after a create whose answer was lost finds it by its anchor in its project), its links (a step under
   * its task, a follow-up's origin, what it was made from), the journals, then the hand-over inside it (alone: now or
   * at a time, through the hand-over's own path and undo window; with_me: together) and, for with_me, the owner's
   * session on it, bound to the task from its start. A failure part-way leaves it failed with what is done.
   */
  const runCreate = async (brain: Pick<EmlApi, 'get' | 'post'>, command: TaskCommand, retried: boolean): Promise<Submitted> => {
    const req = command.create!
    const named = newTaskName(req.text, req.name)
    let current = command
    const record = (patch: Partial<NonNullable<TaskCommand['created']>>) => { current = save({ ...current, created: { ...current.created!, ...patch } }) }
    const failed = (refusal: CommandRefusal, message: string): Submitted => {
      save({ ...current, state: 'failed', error: message })
      deps.log(`[commands] ${current.opId.slice(0, 8)} create stopped: ${message}`)
      return { ok: false, refusal, message }
    }
    try {
      const from = req.partOf ? await taskOf(brain, req.partOf.taskId) : null
      if (req.partOf && !from) return failed('unknown_task', 'The task it belongs to is gone.')
      const link = req.partOf && from ? planLink(req.partOf.relation, { taskId: from.id, label: nameOf(from) }, named.name, 'create') : null
      if (!current.created) {
        let made: string | undefined
        if (retried) {
          // A read that fails ends the retry: only a task known not to be there is made.
          const listed = await brain.get('/list', { type: 'task', scope: req.scope, limit: 50 }) as { engrams?: Array<{ id: string; title?: string | null; created_at?: string }> } | null
          made = (listed?.engrams ?? []).find((e) => e.title === named.anchor && Date.parse(e.created_at ?? '') >= Date.parse(current.createdAt))?.id
        }
        made ??= (await brain.post('/engram/task', {
          title: named.anchor, ...(named.display ? { display_title: named.display } : {}), content: req.text, scope: req.scope, status: 'planned',
          ...(deps.viewer ? { assignee_ids: ownersFor(null, deps.viewer) } : {}),
          ...(req.goal ? { goal: req.goal } : {}),
          ...(req.priority ? { priority: req.priority } : {}),
          ...(req.dueDate ? { due_date: req.dueDate } : {}),
          ...(link?.parentId ? { parent_id: link.parentId } : {}),
          ...(req.dependsOn?.length ? { depends_on: req.dependsOn } : {}),
        }) as { id: string }).id
        current = save({ ...current, created: { taskId: made } })
      }
      const taskId = current.created!.taskId
      if (!current.created!.linked) {
        if (link?.originLink) await brain.post('/relate', { source_id: taskId, target_id: from!.id, relation: 'derived_from', detection_method: 'manual', explanation: 'follow-up of' })
        if (req.derivedFrom && req.derivedFrom !== from?.id) await brain.post('/relate', { source_id: taskId, target_id: req.derivedFrom, relation: 'derived_from', detection_method: 'manual', explanation: 'made from' })
        record({ linked: true })
      }
      if (!current.created!.journaled) {
        await track(brain, taskId, {}, [`Made by ${deps.viewer ?? 'the owner'} in the New task window.`, link?.journal.created].filter(Boolean).join(' '))
        if (link && from) await track(brain, from.id, {}, `${link.journal.source} (${taskId})`)
        record({ journaled: true })
      }
      if (req.handOver && !current.created!.handedOver) {
        const handed = await submit({ opId: innerHandOver(current.opId), kind: 'hand_over', spaceId: current.spaceId, taskId, handOver: req.handOver, ...(req.sameSession !== undefined ? { sameSession: req.sameSession } : {}) })
        if (!handed.ok) return failed(handed.refusal, handed.message ?? `The hand-over was refused (${handed.refusal}).`)
        record({ handedOver: true })
      }
      if (req.mode === 'with_me' && !current.created!.sessionId) {
        const prompt = `${req.text}\n\nThis is task ${taskId} ("${named.name}"), just made in the New task window. You work on it together with ${deps.viewer ?? 'the user'}, who owns it.`
        const sessionId = deps.startOnTask
          ? await deps.startOnTask(current.spaceId, taskId, prompt, 'user', { projectId: req.projectId, deskId: req.deskId ?? req.handOver?.desk, title: named.name, ...(req.provider ? { provider: req.provider } : {}), ...(req.model ? { model: req.model } : {}) }).catch(() => null)
          : null
        if (!sessionId) return failed('not_delivered', 'The task is made, but its session could not start; try again.')
        record({ sessionId })
      }
      deps.log(`[commands] ${current.opId.slice(0, 8)} create ${req.mode}: task ${taskId.slice(0, 8)}${current.created!.sessionId ? ` session ${current.created!.sessionId.slice(0, 8)}` : ''}`)
      return { ok: true, command: save({ ...current, state: 'applied' }) }
    } catch (err) {
      return failed('no_brain', `The task could not be made (${(err as Error).message}); try again.`)
    }
  }

  /**
   * Drop the hand-over a create or a split made inside it, whose task the caller closes: one still in its window is not
   * written; one written (together) stays written, since its task closes. Nothing when there is none.
   */
  const withdraw = (opId: string) => {
    const inner = deps.store.get(opId)
    if (!inner || inner.kind !== 'hand_over' || inner.state === 'undone' || inner.state === 'failed') return
    save({ ...inner, state: 'undone' })
  }

  /** A reopened task's message: to its newest session (resumed when stopped), or a new session started with it. */
  const continueIn = async (spaceId: string, taskId: string, message: string, origin: MessageOrigin): Promise<NonNullable<TaskCommand['continued']>> => {
    const newest = deps.newestSessionOn?.(taskId) ?? null
    if (newest && deps.deliver && await deps.deliver(newest, message, origin).catch(() => false)) return { sessionId: newest, how: 'delivered' }
    const started = deps.startOnTask ? await deps.startOnTask(spaceId, taskId, message, origin).catch(() => null) : null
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
        if (command.handOver!.mode === 'schedule') {
          deps.keepRecord?.(command.spaceId, planned.task.id)
          // "Each run": whether its repeating runs continue one session; the record kept above holds it.
          if (command.handOver!.schedule?.cron !== undefined && command.sameSession !== undefined) deps.setSameSession?.(command.spaceId, planned.task.id, command.sameSession)
        }
        save({ ...command, state: 'applied' })
      } else if (command.kind === 'review') {
        const task = await taskOf(brain, command.taskId!)
        if (task && (task.status === 'planned' || task.status === 'active')) {
          // Decided now, after the undo window: a routine when it was chosen or by now, and the task stays open.
          // Approve: so does a task with a check coming by now.
          if (command.runOnly || isRoutine(task) || (command.keepCheck && scheduleOf(task)?.at)) {
            // The reviews on the owner are answered; what others wait for, the owner's open questions and a later run's
            // review stay. None of them left (applied before, or answered meanwhile): nothing is written.
            await trackWaits(brain, task.id, (fresh) => {
              if (!OPEN.has(fresh.status)) return null
              const waits = waitsOf(fresh.properties)
              const left = withoutWaits(waits, command.approves ?? reviewsOn(waits, deps.viewer))
              return left.length === waits.length ? null : { ...waitsBody(left), text: command.keepCheck && !isRoutine(task) ? APPROVED_CHECK_STAYS : RUN_REVIEWED }
            })
          } else {
            // A wake-up alone ends with the task, as the button said.
            const ends = wakeEnds(task)
            await track(brain, task.id, { status: 'resolved', outcome: 'Reviewed and closed by the owner', waits: null, ...ends.patch, ...(await keepOf(brain, command)) }, `Closed as done: the owner reviewed the result and closed the task.${ends.said}`)
            if (ends.said) deps.endRecord?.(command.spaceId, task.id)
          }
        }
        save({ ...command, state: 'applied' })
      } else if (command.kind === 'close') {
        const task = await taskOf(brain, command.taskId!)
        if (task && (task.status === 'planned' || task.status === 'active')) {
          // It got repeating times inside the undo window.
          if (isRoutine(task) && !command.endSchedule) return fail(SCHEDULE_ON)
          const ends = isRoutine(task) ? { patch: { schedule: null }, said: ` Its schedule (${scheduleText(scheduleOf(task)!)}) ends with it.` } : wakeEnds(task)
          await track(brain, task.id, { status: 'invalidated', outcome: 'Closed by the owner on the task board', waits: null, ...ends.patch, ...(await keepOf(brain, command)) }, `Closed on the task board by the owner: not needed.${ends.said}`)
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
          await track(brain, task.id, { status: 'resolved', outcome: 'Schedule ended and task closed by the owner', waits: null, ...cleared, ...(await keepOf(brain, command)) }, what)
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
        const continued = current.message && !current.continued ? await continueIn(current.spaceId, current.taskId!, current.message, 'user') : current.continued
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

    /** What a hand-over of a task about to be made (a split's) would refuse, before anything is written. */
    async checkHandOver(spaceId: string, draft: { title: string; goal?: string }, req: HandOverRequest): Promise<{ ok: true } | { ok: false; refusal: CommandRefusal; message?: string }> {
      const space = deps.space(spaceId)
      if (!space) return { ok: false, refusal: 'unknown_space' }
      return checkDraft(space, newTaskName(draft.title, draft.title), draft.goal?.trim() || undefined, req)
    },

    withdraw,

    async undo(opId: string): Promise<{ ok: true } | { ok: false; refusal: CommandRefusal }> {
      const command = deps.store.get(opId)
      if (!command || command.state === 'undone') return { ok: false, refusal: 'unknown_command' }
      const now = deps.now()
      if (now > Date.parse(command.undoUntil) || command.state === 'failed') return { ok: false, refusal: 'undo_expired' }
      // The schedule's controls and Done act at once and have no undo: Resume undoes a pause.
      if (AT_ONCE.includes(command.kind)) return { ok: false, refusal: 'undo_expired' }
      if (command.kind === 'snooze' && isStallKey(command.snooze!.key)) {
        const others = deps.store.snoozes(now).filter((s) => s.key !== command.snooze!.key)
        deps.store.setSnoozes(command.snoozedBefore ? [...others, command.snoozedBefore] : others)
      } else if (command.kind === 'snooze') {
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
      } else if (command.kind === 'park') {
        const space = deps.space(command.spaceId)
        const brain = space ? deps.brain(space) : null
        if (!brain) return { ok: false, refusal: 'no_brain' }
        try {
          await trackWaits(brain, command.taskId!, (task) => {
            const waits = waitsOf(task.properties)
            const next = undoParkWaits(waits, { changed: command.parked ?? [], ...command.parkedTask })
            return { ...waitsBody(next), text: command.until === UNPARK ? 'Bringing it back undone.' : 'Parking undone.' }
          })
        } catch (err) {
          deps.log(`[commands] ${opId.slice(0, 8)} park undo failed: ${(err as Error).message}`)
          return { ok: false, refusal: (err as { status?: number }).status === 404 ? 'unknown_task' : 'no_brain' }
        }
      } else if (command.kind === 'create') {
        const space = deps.space(command.spaceId)
        const brain = space ? deps.brain(space) : null
        if (!brain) return { ok: false, refusal: 'no_brain' }
        const made = command.created
        // The task goes first, so nothing starts on it; then the hand-over inside it and the session it opened.
        if (made?.taskId) {
          await track(brain, made.taskId, { status: 'invalidated', outcome: 'Undone right after it was made', waits: null }, 'Undone by the owner right after it was made in the New task window.')
          if (command.create?.partOf && made.journaled) {
            await track(brain, command.create.partOf.taskId, {}, `The new task ${made.taskId} was undone.`).catch((err: Error) => deps.log(`[commands] ${opId.slice(0, 8)} create undo: the line on its task failed: ${err.message}`))
          }
        }
        withdraw(innerHandOver(opId))
        if (made?.sessionId) await deps.endSession?.(made.sessionId).catch((err: Error) => deps.log(`[commands] ${opId.slice(0, 8)} create undo: its session did not end: ${err.message}`))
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

    /** The decisions and notes bound to a task: a close asks which of them stay. Null when they cannot be read. */
    async bound(spaceId: string, taskId: string): Promise<ReopenItem[] | null> {
      const space = deps.space(spaceId)
      const brain = space ? deps.brain(space) : null
      return brain ? boundOn(brain, taskId).catch(() => null) : null
    },

    /** Apply the commands whose undo window is over. */
    tick(): Promise<void> {
      if (ticking) return ticking
      const run = async () => {
        const now = deps.now()
        // A session's split or sort pending here is one that failed part-way: its retry resumes it, not the tick.
        // A create pending here stopped part-way too: its retry by the same click resumes it.
        for (const command of deps.store.commands().filter((c) => c.state === 'pending' && c.kind !== 'split' && c.kind !== 'sort' && c.kind !== 'create' && Date.parse(c.undoUntil) < now)) {
          // A Done left pending (a crash, a brain that did not answer) goes on, unless a call carries it out right now.
          if (command.kind === 'done' || command.kind === 'add_step') await submit({ opId: command.opId, kind: command.kind, spaceId: command.spaceId })
          else if (command.kind === 'tell') {
            const space = deps.space(command.spaceId)
            const brain = space ? deps.brain(space) : null
            // Read again: the click may have carried it out since this pass listed it.
            if (brain) await once(command.opId, async () => {
              const current = deps.store.get(command.opId)
              return current?.state === 'pending' ? runTell(brain, current, true) : { ok: true, command: current ?? command }
            })
          }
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

    /**
     * What the delegate reads first when its request starts it: the open question its latest hand-over carried, and the
     * owner's messages written while it waited to start (a tell that started no session) since its newest run started
     * (`lastRunStartedAt`, null: it never ran), so a message written before the start reaches the agent in its prompt,
     * not only in the journal. A message may come before the request it waits for: Delegate now writes its request
     * only once its undo window is over.
     */
    briefOf(taskId: string, lastRunStartedAt?: string | null): string | undefined {
      const commands = deps.store.commands().filter((c) => c.taskId === taskId)
      const handOver = commands.filter((c) => c.kind === 'hand_over' && c.state === 'applied' && c.brief).at(-1)?.brief
      const since = lastRunStartedAt ? Date.parse(lastRunStartedAt) : -Infinity
      const told = commands.filter((c) => c.kind === 'tell' && c.state === 'applied' && c.continued?.how === 'started' && !c.continued.sessionId && c.telling && Date.parse(c.createdAt) > since).map((c) => c.telling!.text)
      const parts = [...(handOver ? [handOver] : []), ...told]
      return parts.length ? parts.join('\n\n') : undefined
    },

    /** The owner is closing or approving the task, and can still undo it. */
    ending(taskId: string): boolean {
      return deps.store.commands().some((c) => c.state === 'pending' && c.taskId === taskId && (c.kind === 'close' || c.kind === 'review' || c.kind === 'end_schedule'))
    },

    /** The commands still in their undo window, for the board to show their effect. */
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
