import type { MessageOrigin } from './domain/message-origin.js'
import type * as http from 'node:http'
import { randomUUID } from 'node:crypto'
import type { TaskBoard } from './application/task-board.js'
import { CREATE_MODES, NO_PROJECT, SCHEDULE_ON, TASK_GOAL_MAX, TASK_NAME_MAX, TASK_PRIORITIES, TELL_HOWS, type CommandInput, type CommandRefusal, type CreateMode, type CreateRequest, type Submitted, type TaskCommands, type TaskPriority } from './application/task-commands.js'
import type { SplitBrief } from './application/split-brief.js'
import type { SplitAnswer, SplitSession } from './application/split-session.js'
import type { SortSession } from './application/sort-session.js'
import { SORT_PICKS, type SortPick, type SortRow } from './domain/sort.js'
import { NEEDS_GOAL, readScheduleSpec, TASK_MODES, type ModeRefusal, type ModeRequest } from './domain/mode-switch.js'
import type { TaskMode } from './domain/task-mode.js'
import { PROVIDER_IDS, type ProviderId } from './domain/agent-provider.js'
import { SAFE_MODEL } from './chat-bridge.js'
import { GRANT_TOOLS, JOB_LIMITS, type GrantTool } from './domain/job.js'
import { CHANNELS } from './domain/job-contract.js'
import { SCHEDULE_LIMITS } from './domain/task-schedule.js'
import { GRANT_MINUTES, type RecordAnswer, type RecordRefusal, type TaskRecords } from './application/task-record.js'
import { SPLIT_RELATIONS, SPLIT_WHENS, type SplitRelation, type SplitWhen } from './domain/split.js'

/**
 * The task board over HTTP, versioned (decision cockpit-host-routes-versioned-from-now). Page only:
 * the same-origin guard holds the writes.
 *   GET  /api/v1/tasks/board                        the board (application/task-board.ts)
 *   POST /api/v1/tasks                              { opId, spaceId, text, projectId, mode (with_me · alone · only), name?, goal?,
 *                                                     agentMode? { mode (autonomous · with_you), agent?, checkpoint?, schedule?, provider? }, priority?, dueDate?,
 *                                                     partOf? { taskId, relation (sub · spun) }, derivedFrom?, dependsOn?, provider?,
 *                                                     model?, deskId?, sameSession? }: the New task window makes a task.
 *                                                     only: a planned task with its owner. alone: autonomous, its agent works on
 *                                                     it on its own, now or at a time (agentMode; refused needs_goal without a
 *                                                     goal). with_me: with you, in a session of the owner's own in deskId,
 *                                                     started at once (sessionId). Answers 202 with
 *                                                     taskId; Undo within the window drops the task, its mode switch and session
 *   GET  /api/v1/tasks/closed?spaceId&project&limit  a project's newest closed tasks, done and dropped: { tasks, more }
 *   POST /api/v1/tasks/<id>/mode                    { opId, spaceId, mode (autonomous · with_you), agent?, checkpoint?, schedule?, desk?,
 *                                                     fresh?, provider?, goal?, name? }: switch the task's mode. autonomous: the
 *                                                     runner starts its agent (fresh: in a new session instead of the task's own
 *                                                     one), with a schedule at its time; refused needs_goal without a goal,
 *                                                     not_ready without a name, not_owner on another member's task. with_you: the
 *                                                     task's own session is the owner's from the end of the agent's turn
 *                                                     (sessionId), else with a desk a session starts there; without one nothing starts
 *   POST /api/v1/tasks/<id>/review                  { opId, spaceId }: Close as done (the ⋯ menu); on a task whose schedule is on it approves
 *                                                     that run and the task stays open
 *   POST /api/v1/tasks/<id>/snooze                  { opId, spaceId, key, until, waitId? }: waitId parks that wait only;
 *                                                     refused (unknown_wait) when the task does not wait on it any more
 *   POST /api/v1/tasks/<id>/close                   { opId, spaceId, endSchedule? }: drop a task that is not needed; refused (scheduled) while it
 *                                                     has repeating times, unless endSchedule ends them with it. A wake-up alone ends with it
 *   POST /api/v1/tasks/<id>/end-schedule            { opId, spaceId }: End schedule and close: the owner clears the task's schedule
 *                                                     and the task closes as done; refused (not_scheduled) without a schedule
 *   POST /api/v1/tasks/<id>/pause-schedule          { opId, spaceId }: the owner pauses the task's whole schedule; refused (not_scheduled)
 *                                                     without one. It acts at once, like the next three: no undo window
 *   POST /api/v1/tasks/<id>/resume-schedule         { opId, spaceId }: the schedule goes on from now; also lifts a pause the cockpit
 *                                                     set after failed runs
 *   POST /api/v1/tasks/<id>/run-now                 { opId, spaceId }: a run now, by the four-line order; refused (run_open) while its
 *                                                     last run is open, (task_working) while a session of the task works,
 *                                                     (needs_approval) while its channel waits for the user's OK
 *   POST /api/v1/tasks/<id>/remove-time             { opId, spaceId, cron }: remove one repeating time; refused (unknown_time) when the
 *                                                     schedule has none such. Removing the only time ends the schedule; the task stays open
 *   POST /api/v1/tasks/<id>/remove-wake             { opId, spaceId }: remove the task's wake-up (who checks back); refused
 *                                                     (not_scheduled) without one. At once, no undo window
 *   POST /api/v1/tasks/<id>/reschedule-wake         { opId, spaceId, at }: move the wake-up to `at` (an instant); it keeps who it is
 *                                                     for and its reason. At once, no undo window
 *   POST /api/v1/tasks/<id>/done                    { opId, spaceId, waitId }: the owner did the step a do wait asks for ("Your
 *                                                     move"): the wait goes, the journal says so, and the task's agent is woken now;
 *                                                     refused (unknown_wait) when the step is not open. At once, no undo window
 *   POST /api/v1/tasks/<id>/got-it                  { opId, spaceId, waitId }: the owner saw a review, a question or a step of theirs: the wait goes,
 *                                                     the journal says so, the task stays open and no agent is woken; refused
 *                                                     (unknown_wait) when the ask is not open. At once, no undo window
 *   POST /api/v1/tasks/<id>/approve                 { opId, spaceId, waitId?, keep?, asked? }: approve the result (waitId: that review). A coming check stays and the
 *                                                     task with it; repeating times: approves that run; nothing coming: it closes.
 *                                                     keep (with asked, what the owner was shown): the bound decisions and notes that
 *                                                     stay; review, close and end-schedule take them too. Without them a close of a
 *                                                     task that has any is refused (bound_items)
 *   GET  /api/v1/tasks/<id>/bound?spaceId           the decisions and notes bound to the task: { items: [{ id, type, title }] }
 *   POST /api/v1/tasks/<id>/tell                    { opId, spaceId, how, waitId?, message? }: how decide (a question) or again (a stop),
 *                                                     with the waitId, or message (no open session: one starts beside the task). Refused
 *                                                     (not_delivered, no_project) with nothing changed. At once
 *   POST /api/v1/tasks/<id>/take                    { opId, spaceId }: own a task nobody owns. At once
 *   POST /api/v1/tasks/<id>/add-step                { opId, spaceId, title }: a planned step of the task. At once
 *   POST /api/v1/tasks/<id>/park                    { opId, spaceId, until }: the owner parks the whole task (every wait on it; a task
 *                                                     without waits gets a parked "Pick this up again" step) until a date or "open";
 *                                                     until "now" brings it back. Undo within the window
 *   POST /api/v1/tasks/<id>/remove-wait             { opId, spaceId, waitId }: the owner takes a wait on someone outside off the task. At once
 *   POST /api/v1/tasks/<id>/set-wake                { opId, spaceId, at }: a next look for the task's agent, else the space's. At once
 *   GET  /api/v1/tasks/<id>/record?spaceId          what this cockpit keeps for the task (domain/job.ts): { record, runs, held, running };
 *                                                     record null when it keeps nothing
 *   POST /api/v1/tasks/<id>/record/approve          { spaceId }: the user's OK for new channel addresses
 *   POST /api/v1/tasks/<id>/record/reply            { spaceId, channel, mode }: send or draft per channel
 *   POST /api/v1/tasks/<id>/record/limited          { spaceId, limited }: the Limited switch (makes the record when there is none)
 *   POST /api/v1/tasks/<id>/record/grant            { spaceId, tool, minutes?, reason? }: lend a tool for a while
 *   POST /api/v1/tasks/<id>/record/revoke           { spaceId, tool }: take it back
 *                                                     Each answers 200 { text, record }, or a refusal (no_record without a record)
 *   POST /api/v1/tasks/<id>/reopen                  { opId, spaceId, reason?, message? }: the owner reopens a closed task (active;
 *                                                     starts nothing, or with a message: its newest session gets it)
 *   POST /api/v1/tasks/<id>/follow-up               { opId, spaceId, message }: a new task spun off from this one, the message its brief
 *   POST /api/v1/sessions/<id>/split                { opId, title, brief, relation, when, projectId, existingTaskId?, agentMode?, goal?, priority?, dueDate? }: split a topic off a session (onto an open task, with existingTaskId).
 *                                                     goal, priority and dueDate go onto the new task (not onto an existing one)
 *                                                     A split always makes a task; agentMode (autonomous, now or at a time, as the mode route takes it) lets its agent work on it on its own, and no session starts here
 *   POST /api/v1/sessions/<id>/split-brief          { upTo?, contextOnly? }: a draft (title, relation, projectId, brief) from the turns up to a message; contextOnly: only the dialog's context, no model call
 *   POST /api/v1/sessions/<id>/sort                 { opId, rows: [{ topic, pick, taskId?, brief? }] }: sort a drifted session
 *   POST /api/v1/tasks/<id>/start                   { spaceId, projectId?, prompt?, title?, deskId?, provider?, model? }: a session of the user's own on the task (chat when that is their view)
 *   POST /api/v1/commands/<opId>/undo               refused (unknown_wait) when the parked wait was answered or replaced meanwhile
 * A command answers 202 { opId, state, undoUntil, carriedQuestion?, brief?, effects?, sessionId? }; a switch to with
 * you happens at once: the page opens a new session in its desk with the brief, or the
 * task's own session (sessionId) where it is shown or in the desk named. A refusal answers
 * { error: { code, message, retry } }: the code is what the page branches on, retry whether trying
 * again can help.
 */

export interface TasksApiDeps {
  board: TaskBoard
  commands: TaskCommands
  split: SplitSession
  brief: SplitBrief
  sort: SortSession
  /** The user's per-machine settings of a scheduled task (application/task-record.ts). Without it the record routes answer 404. */
  records?: TaskRecords
  /** Start a session of the user's own on a task: the host binds the task, the page opens the pane (in chat when that is the user's view). */
  startOnTask(input: { spaceId: string; taskId: string; projectId?: string; prompt?: string; promptBy?: MessageOrigin; title?: string; deskId?: string; provider?: ProviderId; model?: string }): Promise<
    { ok: true; sessionId: string } | { ok: false; refusal: 'unknown_space' | 'unknown_task' | 'task_closed' | 'no_project'; message?: string }
  >
  /** The time a mode switch's schedule is checked against; the clock without it. */
  now?(): number
}

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>

/** How old a board the page may get before it is rebuilt. */
const BOARD_MAX_AGE_MS = 5000

const MESSAGES: Record<CommandRefusal, string> = {
  invalid: 'The request is missing a field or has one it cannot use.',
  unknown_space: 'No such space.',
  unknown_task: 'No such task in this space.',
  no_brain: 'The space has no brain to write to right now.',
  task_closed: 'The task is closed.',
  agent_not_in_space: 'That agent does not work in this space.',
  needs_goal: NEEDS_GOAL,
  not_ready: 'Give the task a name first: an autonomous task needs to say what it is.',
  schedule_required: 'Pick when the agent starts.',
  schedule_invalid: `That time cannot be added to its schedule: a task holds at most ${SCHEDULE_LIMITS.crons} repeating times.`,
  schedule_zone: 'The task\'s repeating times are read in another time zone: give the new one in theirs.',
  bound_items: 'Decisions or notes are bound to this task: close it in the chat, which asks which of them stay.',
  open_steps: 'This task still has open sub-tasks: close or move them first.',
  task_open: 'The task is open already.',
  not_owner: 'Only the task\'s owner can reopen it.',
  superseded: 'Another task replaced this one: go on there.',
  parent_closed: 'Its parent is closed: reopen the parent first.',
  scheduled: SCHEDULE_ON,
  not_scheduled: 'It has no schedule to end: close it instead.',
  unknown_time: 'Its schedule has no such repeating time.',
  unknown_wait: 'The task does not wait on that any more.',
  run_open: 'Its last run is still going or waits to start: wait for it to finish.',
  task_working: 'A session of the task is working right now: nothing is started beside it.',
  needs_approval: 'Its channel waits for your OK first.',
  no_project: NO_PROJECT,
  not_delivered: 'The agent could not be told. Nothing changed.',
  unknown_command: 'No such action to undo.',
  undo_expired: 'Too late to undo: the action already happened.',
}

type SplitRefusalCode = Extract<SplitAnswer, { ok: false }>['refusal']

/** A split's own refusals; one of its mode switch's (ModeRefusal) is answered as the mode route answers it. */
const SPLIT_MESSAGES: Record<Exclude<SplitRefusalCode, ModeRefusal>, string> = {
  invalid: 'The split needs an opId, a title, a brief, how it relates (spun · sub · unrelated) and when (now · park).',
  sub_needs_task: 'A sub-task needs a task to hang under, and this session has none.',
  no_project: 'The new task needs a project of the brain, and this session has none: pick a project for it.',
  unknown_session: 'No such session.',
  unknown_project: 'No such project in this session\'s space.',
  unknown_task: 'That task is not open (or not in this space).',
  no_brain: 'The space has no brain to write to right now.',
  unknown_command: 'No such action to undo.',
  undo_expired: 'Too late to undo the split.',
  in_flight: 'This split is still running.',
  task_starting: 'A session is starting on that task right now; try again once it runs.',
  task_held_by_you: 'This session already works on that task: carry on here.',
  task_held: 'That task already has its session, which cannot take the brief.',
}

const SPLIT_STATUS: Partial<Record<SplitRefusalCode, number>> = {
  unknown_session: 404, unknown_project: 404, unknown_task: 404, unknown_command: 404, sub_needs_task: 409, no_project: 409, undo_expired: 409, in_flight: 409, task_starting: 409, task_held_by_you: 409, task_held: 409, no_brain: 503,
}

/** `retry`: whether trying again later can help; a refusal that knows it says so, else its code decides. */
function refuseSplit(json: Json, res: http.ServerResponse, refusal: SplitRefusalCode, message?: string, retry?: boolean): void {
  if (!(refusal in SPLIT_MESSAGES)) return refuse(json, res, refusal as ModeRefusal, message)
  json(res, SPLIT_STATUS[refusal] ?? 400, { error: { code: refusal, message: message ?? SPLIT_MESSAGES[refusal as keyof typeof SPLIT_MESSAGES], retry: retry ?? (refusal === 'no_brain' || refusal === 'in_flight' || refusal === 'task_starting') } })
}

/** A split or sort that failed part-way: what is done is recorded under its opId, so the same opId again resumes it. */
function failedPartWay(json: Json, res: http.ServerResponse, what: 'split' | 'sort', err: unknown): void {
  json(res, 502, { error: { code: `${what}_failed`, message: `The ${what} stopped part-way (${(err as Error).message}); try again to finish it.`, retry: true } })
}

const STATUS: Partial<Record<CommandRefusal, number>> = {
  unknown_space: 404, unknown_task: 404, unknown_command: 404,
  task_closed: 409, bound_items: 409, open_steps: 409, undo_expired: 409,
  task_open: 409, superseded: 409, parent_closed: 409, not_owner: 403,
  scheduled: 409, not_scheduled: 409, unknown_time: 409, unknown_wait: 409, schedule_zone: 409, run_open: 409, task_working: 409, needs_approval: 409,
  no_project: 422,
  no_brain: 503, not_delivered: 503,
}

const RECORD_STATUS: Partial<Record<RecordRefusal, number>> = { unknown_space: 404, unknown_task: 404, no_record: 404, task_closed: 409, no_brain: 503 }

function answerRecord(json: Json, res: http.ServerResponse, result: RecordAnswer): void {
  if (result.ok) json(res, 200, { text: result.text, record: result.record })
  else json(res, RECORD_STATUS[result.refusal] ?? 400, { error: { code: result.refusal, message: result.message, retry: result.refusal === 'no_brain' } })
}

/** The refusals that pass on their own, so trying again later can help: a brain that does not answer, a run still going, a session at work. */
const RETRY: ReadonlySet<CommandRefusal> = new Set(['no_brain', 'not_delivered', 'run_open', 'task_working'])

function refuse(json: Json, res: http.ServerResponse, refusal: CommandRefusal, message?: string): void {
  json(res, STATUS[refusal] ?? 400, { error: { code: refusal, message: message ?? MESSAGES[refusal], retry: RETRY.has(refusal) } })
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/**
 * A mode switch as the page sends it (the mode route's body, the mode of a create or a split), checked; `error` says
 * what is wrong. `agentOptional`: a create fills in the space's agent; the route the task's agent, else the space's.
 */
function readModeSwitch(body: Record<string, unknown>, now: number, agentOptional = false): ModeRequest | { error: string } {
  const mode = str(body.mode) as TaskMode | undefined
  const agent = str(body.agent)
  if (!mode || !TASK_MODES.includes(mode) || (!agent && !agentOptional)) return { error: `mode (${TASK_MODES.join(' · ')}) is required` }
  // One time (at) becomes the task's wake-up, a repeat rule (cron) one of its repeating times (domain/mode-switch.ts).
  const spec = readScheduleSpec(body.schedule, now, JOB_LIMITS)
  if (spec && 'error' in spec) return { error: `schedule: ${spec.error}` }
  if (spec && mode !== 'autonomous') return { error: 'a schedule starts an autonomous task: mode autonomous' }
  if ((str(body.goal)?.length ?? 0) > TASK_GOAL_MAX) return { error: `goal has at most ${TASK_GOAL_MAX} characters` }
  if ((str(body.name)?.length ?? 0) > TASK_NAME_MAX) return { error: `name has at most ${TASK_NAME_MAX} characters` }
  return {
    mode, agent: agent ?? '', ...(str(body.checkpoint) ? { checkpoint: str(body.checkpoint) } : {}), ...(spec ? { schedule: spec } : {}), ...(str(body.desk) ? { desk: str(body.desk) } : {}),
    ...(body.fresh === true ? { fresh: true } : {}),
    ...(body.provider === null || typeof body.provider === 'string' ? { provider: body.provider === '' ? null : body.provider as string | null } : {}),
    ...(str(body.goal) ? { goal: str(body.goal) } : {}),
    ...(str(body.name) ? { name: str(body.name) } : {}),
  }
}

/** An agent CLI and model the page picked: undefined when none is given, `error` when one is not usable. */
function readAgentChoice(body: Record<string, unknown>): { provider?: ProviderId; model?: string } | { error: string } {
  const provider = str(body.provider), model = str(body.model)
  if (provider && !(PROVIDER_IDS as readonly string[]).includes(provider)) return { error: `provider is one of ${PROVIDER_IDS.join(', ')}` }
  if (model && !SAFE_MODEL.test(model)) return { error: 'model is not a model id' }
  return { ...(provider ? { provider: provider as ProviderId } : {}), ...(model ? { model } : {}) }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** The New task window's body (POST /api/v1/tasks), checked; `error` says what is wrong. */
function readCreate(body: Record<string, unknown>, now: number): CreateRequest | { error: string } {
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  const projectId = str(body.projectId)
  const mode = str(body.mode) as CreateMode | undefined
  if (!text || !projectId || !mode || !CREATE_MODES.includes(mode)) return { error: `text, projectId and mode (${CREATE_MODES.join(' · ')}) are required` }
  let switchTo: ModeRequest | undefined
  if (body.agentMode !== undefined && body.agentMode !== null) {
    if (typeof body.agentMode !== 'object') return { error: 'agentMode is an object: { mode (autonomous · with_you), agent?, checkpoint?, schedule?, provider? }' }
    const read = readModeSwitch(body.agentMode as Record<string, unknown>, now, true)
    if ('error' in read) return { error: `agentMode: ${read.error}` }
    // An empty agent: the space's agent (application/task-commands.ts).
    switchTo = read
  }
  const priority = str(body.priority) as TaskPriority | undefined
  if (priority && !TASK_PRIORITIES.includes(priority)) return { error: `priority is one of ${TASK_PRIORITIES.join(', ')}` }
  const dueDate = str(body.dueDate)
  if (dueDate && (!ISO_DATE.test(dueDate) || !Number.isFinite(Date.parse(dueDate)))) return { error: 'dueDate is an ISO date (YYYY-MM-DD)' }
  let partOf: CreateRequest['partOf']
  if (body.partOf !== undefined && body.partOf !== null) {
    const p = body.partOf as Record<string, unknown>
    const taskId = str(p?.taskId), relation = str(p?.relation)
    if (!taskId || (relation !== 'sub' && relation !== 'spun')) return { error: 'partOf is { taskId, relation (sub · spun) }' }
    partOf = { taskId, relation }
  }
  const dependsOn = body.dependsOn
  if (dependsOn !== undefined && !(Array.isArray(dependsOn) && dependsOn.every((id) => typeof id === 'string' && id.trim()))) return { error: 'dependsOn is a list of task ids' }
  const agent = readAgentChoice(body)
  if ('error' in agent) return agent
  if (body.sameSession !== undefined && typeof body.sameSession !== 'boolean') return { error: 'sameSession is true or false' }
  return {
    text, projectId, mode,
    ...(str(body.name) ? { name: str(body.name) } : {}),
    ...(str(body.goal) ? { goal: str(body.goal) } : {}),
    ...(switchTo ? { switchTo } : {}),
    ...(priority ? { priority } : {}),
    ...(dueDate ? { dueDate } : {}),
    ...(partOf ? { partOf } : {}),
    ...(str(body.derivedFrom) ? { derivedFrom: str(body.derivedFrom) } : {}),
    ...(Array.isArray(dependsOn) && dependsOn.length > 0 ? { dependsOn: (dependsOn as string[]).map((id) => id.trim()) } : {}),
    ...agent,
    ...(str(body.deskId) ? { deskId: str(body.deskId) } : {}),
    ...(typeof body.sameSession === 'boolean' ? { sameSession: body.sameSession } : {}),
  }
}

function answer(json: Json, res: http.ServerResponse, result: Submitted): void {
  if (!result.ok) return refuse(json, res, result.refusal, result.message)
  const c = result.command
  json(res, 202, {
    opId: c.opId, state: c.state, undoUntil: c.undoUntil,
    ...(c.carriedQuestion ? { carriedQuestion: c.carriedQuestion } : {}),
    ...(c.brief ? { brief: c.brief } : {}),
    ...(c.effects ? { effects: c.effects } : {}),
    ...(c.tookOver ? { sessionId: c.tookOver } : {}),
    // Create: the task it made, and the session of the owner's own it started (with_me).
    ...(c.created ? { taskId: c.created.taskId, ...(c.created.sessionId ? { sessionId: c.created.sessionId } : {}) } : {}),
    // Done: where the agent's wake went (delivered, started, failed), absent when nobody was woken.
    ...((c.kind === 'done' || c.kind === 'tell') && c.continued ? { continued: c.continued } : {}),
  })
}

export async function handleTasksApi(
  req: http.IncomingMessage, res: http.ServerResponse, deps: TasksApiDeps, pathname: string, method: string, json: Json, readJson: ReadJson,
): Promise<boolean> {
  if (pathname === '/api/v1/tasks/board' && method === 'GET') {
    json(res, 200, await deps.board.get(BOARD_MAX_AGE_MS))
    return true
  }

  if (pathname === '/api/v1/tasks' && method === 'POST') {
    const body = await readJson(req)
    const create = readCreate(body, deps.now?.() ?? Date.now())
    if ('error' in create) { refuse(json, res, 'invalid', create.error); return true }
    answer(json, res, await deps.commands.submit({ opId: str(body.opId) ?? randomUUID(), spaceId: str(body.spaceId) ?? '', kind: 'create', create }))
    void deps.board.refresh().catch(() => {})
    return true
  }

  if (pathname === '/api/v1/tasks/closed' && method === 'GET') {
    const params = new URL(req.url ?? '', 'http://host').searchParams
    const spaceId = str(params.get('spaceId')), project = str(params.get('project'))
    const limit = Number(params.get('limit'))
    if (!spaceId || !project || !Number.isInteger(limit) || limit < 1) {
      json(res, 400, { error: { code: 'invalid', message: 'Name the spaceId and project, and a whole limit of 1 or more.', retry: false } })
      return true
    }
    const answer = await deps.board.closed(spaceId, project, limit)
    if (answer.ok) json(res, 200, answer.page)
    else if (answer.refusal === 'brain_unavailable') json(res, 502, { error: { code: answer.refusal, message: 'The space\'s brain did not answer; try again.', retry: true } })
    else refuse(json, res, answer.refusal)
    return true
  }

  const undo = /^\/api\/v1\/commands\/([^/]+)\/undo$/.exec(pathname)
  if (undo && method === 'POST') {
    const opId = decodeURIComponent(undo[1])
    if (deps.split.owns(opId)) {
      const result = await deps.split.undo(opId)
      if (!result.ok) refuseSplit(json, res, result.refusal)
      else json(res, 200, { state: 'undone' })
      void deps.board.refresh().catch(() => {})
      return true
    }
    const result = await deps.commands.undo(opId)
    if (!result.ok) refuse(json, res, result.refusal)
    else json(res, 200, { state: 'undone' })
    void deps.board.refresh().catch(() => {})
    return true
  }

  const draft = /^\/api\/v1\/sessions\/([^/]+)\/split-brief$/.exec(pathname)
  if (draft && method === 'POST') {
    const body = await readJson(req)
    const sessionId = decodeURIComponent(draft[1])
    if (body.contextOnly === true) {
      const context = await deps.brief.context(sessionId, str(body.title))
      if (context) json(res, 200, { context })
      else json(res, 404, { error: { code: 'unknown_session', message: 'No such session.', retry: false } })
      return true
    }
    const result = await deps.brief.write(sessionId, str(body.upTo))
    if (result.ok) json(res, 200, { ...result.draft, context: result.context })
    else if (result.reason === 'unknown_session') json(res, 404, { error: { code: 'unknown_session', message: 'No such session.', retry: false } })
    else {
      // The dialog still opens: it gets what it needs to offer the choices, and the person writes the brief.
      const message = result.reason === 'empty' ? 'The session has nothing to write a brief from yet.'
        : result.reason === 'unreadable' ? 'The brief came back unreadable: write it yourself or try again.'
          : `The brief could not be written: ${result.message ?? 'no answer'}`
      json(res, result.reason === 'empty' ? 422 : 502, { error: { code: result.reason === 'failed' ? 'brief_failed' : result.reason, message, retry: result.reason !== 'empty' }, context: result.context })
    }
    return true
  }

  const sort = /^\/api\/v1\/sessions\/([^/]+)\/sort$/.exec(pathname)
  if (sort && method === 'POST') {
    const body = await readJson(req)
    const raw = Array.isArray(body.rows) ? body.rows as Array<Record<string, unknown>> : null
    const rows: SortRow[] | null = raw && raw.every((r) => typeof r?.topic === 'string' && SORT_PICKS.includes(r.pick as SortPick))
      ? raw.map((r) => ({ topic: String(r.topic), pick: r.pick as SortPick, ...(str(r.taskId) ? { taskId: str(r.taskId) } : {}), ...(str(r.brief) ? { brief: str(r.brief) } : {}) }))
      : null
    const opId = str(body.opId)
    if (!rows || !opId) { json(res, 400, { error: { code: 'invalid', message: `opId and rows (a list of { topic, pick (${SORT_PICKS.join(' · ')}), taskId?, brief? }) are required`, retry: false } }); return true }
    let result: Awaited<ReturnType<SortSession['apply']>>
    try {
      result = await deps.sort.apply({ opId, sessionId: decodeURIComponent(sort[1]), rows })
    } catch (err) {
      failedPartWay(json, res, 'sort', err)
      return true
    }
    if (result.ok) json(res, 200, { opId: result.command.opId, ...result.command.sort })
    else {
      const [status, message] = result.refusal === 'unknown_session' ? [404, 'No such session.']
        : result.refusal === 'no_task' ? [409, 'Sorting needs a task on the session.']
          : result.refusal === 'no_project' ? [409, 'New tasks go into the project of the session\'s task, and it has none: move that task into a project first.']
          : result.refusal === 'in_flight' ? [409, 'This sort is still running.']
            : [503, 'The space has no brain to write to right now.']
      json(res, status, { error: { code: result.refusal, message, retry: result.refusal === 'no_brain' || result.refusal === 'in_flight' } })
    }
    void deps.board.refresh().catch(() => {})
    return true
  }

  const split = /^\/api\/v1\/sessions\/([^/]+)\/split$/.exec(pathname)
  if (split && method === 'POST') {
    const body = await readJson(req)
    const relation = str(body.relation) as SplitRelation | undefined
    const when = str(body.when) as SplitWhen | undefined
    const title = str(body.title), brief = str(body.brief), projectId = str(body.projectId), opId = str(body.opId)
    if (!opId || !title || !brief || !projectId || !relation || !SPLIT_RELATIONS.includes(relation) || !when || !SPLIT_WHENS.includes(when)) {
      refuseSplit(json, res, 'invalid')
      return true
    }
    // What the New task window sets on the new task, checked as a create checks it.
    const goal = str(body.goal), priority = str(body.priority) as TaskPriority | undefined, dueDate = str(body.dueDate)
    if ((goal?.length ?? 0) > TASK_GOAL_MAX) { refuseSplit(json, res, 'invalid', `goal has at most ${TASK_GOAL_MAX} characters`); return true }
    if (priority && !TASK_PRIORITIES.includes(priority)) { refuseSplit(json, res, 'invalid', `priority is one of ${TASK_PRIORITIES.join(', ')}`); return true }
    if (dueDate && (!ISO_DATE.test(dueDate) || !Number.isFinite(Date.parse(dueDate)))) { refuseSplit(json, res, 'invalid', 'dueDate is an ISO date (YYYY-MM-DD)'); return true }
    let switchTo: ModeRequest | undefined
    if (body.agentMode !== undefined && body.agentMode !== null) {
      const read = typeof body.agentMode === 'object' ? readModeSwitch(body.agentMode as Record<string, unknown>, deps.now?.() ?? Date.now(), true) : { error: 'agentMode is an object' }
      if ('error' in read) { refuseSplit(json, res, 'invalid', `agentMode: ${read.error}`); return true }
      switchTo = read
    }
    let result: SplitAnswer
    try {
      result = await deps.split.submit({ opId, sessionId: decodeURIComponent(split[1]), title, brief, relation, when, projectId, ...(str(body.existingTaskId) ? { existingTaskId: str(body.existingTaskId) } : {}), ...(switchTo ? { switchTo } : {}), ...(goal ? { goal } : {}), ...(priority ? { priority } : {}), ...(dueDate ? { dueDate } : {}) })
    } catch (err) {
      failedPartWay(json, res, 'split', err)
      return true
    }
    if (!result.ok) refuseSplit(json, res, result.refusal, result.message, result.retry)
    else {
      const c = result.command
      json(res, 202, {
        opId: c.opId, state: c.state, undoUntil: c.undoUntil,
        ...(c.split?.createdTaskId ? { taskId: c.split.createdTaskId } : {}),
        ...(c.split?.spawnedSessionId ? { sessionId: c.split.spawnedSessionId } : {}),
        // The task's session got the brief: the page opens it, no new pane comes from the queue.
        ...(c.split?.routed ? { routed: true } : {}),
      })
    }
    void deps.board.refresh().catch(() => {})
    return true
  }

  const startOn = /^\/api\/v1\/tasks\/([^/]+)\/start$/.exec(pathname)
  if (startOn && method === 'POST') {
    const body = await readJson(req)
    const spaceId = str(body.spaceId)
    if (!spaceId) { json(res, 400, { error: { code: 'invalid', message: 'spaceId is required', retry: false } }); return true }
    // The agent picker's choice; without one the user's default.
    const agent = readAgentChoice(body)
    if ('error' in agent) { json(res, 400, { error: { code: 'invalid', message: agent.error, retry: false } }); return true }
    const result = await deps.startOnTask({
      ...agent,
      spaceId, taskId: decodeURIComponent(startOn[1]),
      ...(str(body.projectId) ? { projectId: str(body.projectId) } : {}),
      ...(str(body.prompt) ? { prompt: str(body.prompt) } : {}),
      ...(body.promptByUser === true ? { promptBy: 'user' as const } : {}),
      ...(str(body.title) ? { title: str(body.title) } : {}),
      ...(str(body.deskId) ? { deskId: str(body.deskId) } : {}),
    })
    if (result.ok) json(res, 202, { sessionId: result.sessionId })
    else {
      const status = result.refusal === 'task_closed' ? 409 : result.refusal === 'no_project' ? 422 : 404
      const message = result.message ?? (result.refusal === 'task_closed' ? 'The task is closed.' : result.refusal === 'no_project' ? 'The task has no project to run in.' : result.refusal === 'unknown_space' ? 'No such space.' : 'No such task in this space.')
      json(res, status, { error: { code: result.refusal, message, retry: false } })
    }
    return true
  }

  // What this cockpit keeps for a scheduled task, and the user's own decisions on it: never reachable from a session's tool.
  const record = /^\/api\/v1\/tasks\/([^/]+)\/record(?:\/(approve|reply|limited|same-session|grant|revoke))?$/.exec(pathname)
  if (record && deps.records && ((method === 'GET' && !record[2]) || (method === 'POST' && record[2]))) {
    const taskId = decodeURIComponent(record[1])
    if (method === 'GET') {
      const spaceId = str(new URL(req.url ?? '', 'http://host').searchParams.get('spaceId'))
      if (!spaceId) { json(res, 400, { error: { code: 'invalid', message: 'Name the spaceId.', retry: false } }); return true }
      const view = deps.records.view(spaceId, taskId)
      if ('ok' in view) answerRecord(json, res, view)
      else json(res, 200, view)
      return true
    }
    const body = await readJson(req)
    const spaceId = str(body.spaceId)
    const invalid = (message: string) => { json(res, 400, { error: { code: 'invalid', message, retry: false } }); return true }
    if (!spaceId) return invalid('spaceId is required')
    const action = record[2]
    if (action === 'approve') answerRecord(json, res, deps.records.approve(spaceId, taskId))
    else if (action === 'limited') {
      if (typeof body.limited !== 'boolean') return invalid('limited is true or false')
      answerRecord(json, res, await deps.records.setLimited(spaceId, taskId, body.limited))
    } else if (action === 'same-session') {
      if (typeof body.same !== 'boolean') return invalid('same is true or false')
      answerRecord(json, res, deps.records.setSameSession(spaceId, taskId, body.same))
    } else if (action === 'grant' || action === 'revoke') {
      const tool = body.tool
      if (!(GRANT_TOOLS as readonly unknown[]).includes(tool)) return invalid(`tool is one of ${GRANT_TOOLS.join(', ')}`)
      answerRecord(json, res, action === 'grant'
        ? deps.records.grant(spaceId, taskId, tool as GrantTool, body.minutes === undefined ? GRANT_MINUTES.default : Number(body.minutes), typeof body.reason === 'string' ? body.reason.slice(0, 200) : null)
        : deps.records.revoke(spaceId, taskId, tool as GrantTool))
    } else {
      const channel = CHANNELS.find((c) => c === body.channel)
      const mode = body.mode
      if (!channel || (mode !== 'send' && mode !== 'draft')) return invalid(`channel is one of ${CHANNELS.join(', ')}; mode is send or draft`)
      answerRecord(json, res, deps.records.setReply(spaceId, taskId, channel, mode))
    }
    void deps.board.refresh().catch(() => {})
    return true
  }

  // What closing the task would close with it: the page asks which of them stay.
  const bound = /^\/api\/v1\/tasks\/([^/]+)\/bound$/.exec(pathname)
  if (bound && method === 'GET') {
    const spaceId = str(new URL(req.url ?? '', 'http://host').searchParams.get('spaceId'))
    if (!spaceId) { json(res, 400, { error: { code: 'invalid', message: 'Name the spaceId.', retry: false } }); return true }
    const items = await deps.commands.bound(spaceId, decodeURIComponent(bound[1]))
    if (items) json(res, 200, { items })
    else refuse(json, res, 'no_brain')
    return true
  }

  const task = /^\/api\/v1\/tasks\/([^/]+)\/(mode|review|approve|snooze|close|end-schedule|pause-schedule|resume-schedule|run-now|remove-time|remove-wake|reschedule-wake|set-wake|done|got-it|tell|take|add-step|reopen|follow-up|park|remove-wait)$/.exec(pathname)
  if (task && method === 'POST') {
    const body = await readJson(req)
    const base = { opId: str(body.opId) ?? randomUUID(), spaceId: str(body.spaceId) ?? '' }
    let input: CommandInput
    {
      const taskId = decodeURIComponent(task![1])
      const verb = task![2]
      if (verb === 'mode') {
        const switchTo = readModeSwitch(body, deps.now?.() ?? Date.now(), true)
        if ('error' in switchTo) { refuse(json, res, 'invalid', switchTo.error); return true }
        input = { ...base, kind: 'mode', taskId, switchTo }
      } else if (verb === 'review' || verb === 'approve' || verb === 'close' || verb === 'end-schedule') {
        // keep: the bound decisions and notes that stay valid, a list of ids. Anything else is not a choice the owner made.
        // asked: everything they were shown, so one bound meanwhile is told apart.
        const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every((id) => typeof id === 'string')
        if (body.keep !== undefined && !(ids(body.keep) && ids(body.asked))) { refuse(json, res, 'invalid', 'keep and asked are lists of ids, sent together'); return true }
        const keep = body.keep === undefined ? {} : { keep: body.keep as string[], asked: body.asked as string[] }
        if (verb === 'end-schedule') input = { ...base, kind: 'end_schedule', taskId, ...keep }
        else if (verb === 'close') input = { ...base, kind: 'close', taskId, ...keep, ...(body.endSchedule === true ? { endSchedule: true } : {}) }
        else input = { ...base, kind: 'review', taskId, ...keep, ...(verb === 'approve' ? { keepCheck: true, ...(str(body.waitId) ? { waitId: str(body.waitId) } : {}) } : {}) }
      } else if (verb === 'pause-schedule' || verb === 'resume-schedule' || verb === 'run-now') {
        input = { ...base, kind: verb === 'pause-schedule' ? 'pause_schedule' : verb === 'resume-schedule' ? 'resume_schedule' : 'run_now', taskId }
      } else if (verb === 'remove-time') {
        const cron = str(body.cron)
        if (!cron) { refuse(json, res, 'invalid', 'cron is required: the repeating time to remove'); return true }
        input = { ...base, kind: 'remove_time', taskId, cron }
      } else if (verb === 'remove-wake') {
        input = { ...base, kind: 'remove_wake', taskId }
      } else if (verb === 'reschedule-wake' || verb === 'set-wake') {
        const at = str(body.at)
        if (!at || !Number.isFinite(Date.parse(at))) { refuse(json, res, 'invalid', 'at is required: the new time of the wake-up'); return true }
        input = { ...base, kind: verb === 'set-wake' ? 'set_wake' : 'reschedule_wake', taskId, at }
      } else if (verb === 'done') {
        const waitId = str(body.waitId)
        if (!waitId) { refuse(json, res, 'invalid', 'waitId is required: the step that is done'); return true }
        input = { ...base, kind: 'done', taskId, waitId }
      } else if (verb === 'got-it') {
        const waitId = str(body.waitId)
        if (!waitId) { refuse(json, res, 'invalid', 'waitId is required: the ask you saw'); return true }
        input = { ...base, kind: 'got_it', taskId, waitId }
      } else if (verb === 'tell') {
        const how = TELL_HOWS.find((h) => h === body.how)
        if (!how) { refuse(json, res, 'invalid', `how is one of ${TELL_HOWS.join(', ')}`); return true }
        input = { ...base, kind: 'tell', taskId, tell: how, ...(str(body.waitId) ? { waitId: str(body.waitId) } : {}), ...(typeof body.message === 'string' ? { message: body.message } : {}) }
      } else if (verb === 'take') {
        input = { ...base, kind: 'take', taskId }
      } else if (verb === 'add-step') {
        input = { ...base, kind: 'add_step', taskId, ...(str(body.title) ? { title: str(body.title) } : {}) }
      } else if (verb === 'reopen') {
        const reason = str(body.reason)?.trim().slice(0, 500)
        const message = typeof body.message === 'string' ? body.message : undefined
        input = { ...base, kind: 'reopen', taskId, ...(reason ? { reason } : {}), ...(message !== undefined ? { message } : {}) }
      } else if (verb === 'park') {
        const until = str(body.until)
        if (!until) { refuse(json, res, 'invalid', 'until is required: a date, "open" (no date) or "now" (bring it back)'); return true }
        input = { ...base, kind: 'park', taskId, until }
      } else if (verb === 'remove-wait') {
        const waitId = str(body.waitId)
        if (!waitId) { refuse(json, res, 'invalid', 'waitId is required: the wait on someone outside to remove'); return true }
        input = { ...base, kind: 'remove_wait', taskId, waitId }
      } else if (verb === 'follow-up') {
        input = { ...base, kind: 'follow_up', taskId, ...(typeof body.message === 'string' ? { message: body.message } : {}) }
      } else {
        const key = str(body.key), until = str(body.until)
        if (!key || !until) { refuse(json, res, 'invalid', 'key and until are required'); return true }
        const waitId = str(body.waitId)
        input = { ...base, kind: 'snooze', taskId, snooze: { key, until }, ...(waitId ? { waitId } : {}) }
      }
    }
    answer(json, res, await deps.commands.submit(input))
    void deps.board.refresh().catch(() => {})
    return true
  }
  return false
}
