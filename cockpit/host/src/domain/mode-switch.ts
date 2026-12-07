import { waitKind, type WaitingOn } from './task-turn.js'
import type { ModeFields, ScheduleFields, TaskMode } from './task-mode.js'
import { cronInWords } from './run-text.js'
import { JOB_LIMITS } from './job.js'
import { isTimeZone, formatInZone, unknownTimeZone } from './schedule.js'
import { readAt } from './schedule-tool.js'
import { addCron, cronRefusal, cronZoneRefusal, ScheduleError, setWake } from './task-schedule.js'
import { waitsBody, waitsOf, type Wait } from './task-waits.js'
import { PLACEHOLDER_TITLE } from './task-title.js'

/**
 * Switch a task's mode (brain schema 27, decision task-agent-and-mode-fields): its agent works on it autonomous (on
 * its own) or with you (with its owner in the chat); the owner stays. This file plans the change; the use case
 * (application/task-commands.ts) carries it out and keeps it undoable.
 *
 *   autonomous   writes mode autonomous with the checkpoint (core gives the task a start request at the write's
 *                time, and the runner starts its agent). With a schedule it starts at its time instead: one time is
 *                the task's wake-up for its agent (it replaces the one it had), a repeat one more repeating time; core
 *                gives no request then. The status stays: it never goes back to planned.
 *   with you     writes mode with_you: the agent no longer works on it alone, its agent and checkpoint stay. The
 *                task's own open session is the owner's from the end of the agent's turn (decision
 *                session-kind-follows-task-delegate); without one, a session starts in `desk` with the owner in the
 *                chat when one is named, else nothing starts. A planned task moves to active when a session starts.
 *
 * The task's schedule is its own field: a switch leaves it as it is, except that autonomous at a time adds to it.
 *
 * An open question is never dropped: a plan that clears a question waiting on the owner puts it into the journal and
 * into the agent's brief in the same step.
 */

/** When the agent works on the task on its own: one time (at, an instant) or a repeat rule (cron, read in timeZone). */
export type ScheduleSpec = { timeZone: string } & ({ at: string; cron?: undefined } | { cron: string; at?: undefined })

/** What a switch's schedule may be (domain/job.ts JOB_LIMITS). */
export interface ScheduleSpecLimits { minGapMs: number; maxAheadMs: number }

/**
 * A switch's schedule as the page sends it ({ timeZone, at | cron }), checked: `at` is read in the
 * zone when it names no offset and comes back as an instant. Undefined when none is given; `error` says what is wrong.
 */
export function readScheduleSpec(input: unknown, now: number, limits: ScheduleSpecLimits): ScheduleSpec | undefined | { error: string } {
  const s = input && typeof input === 'object' ? input as Record<string, unknown> : null
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
  const timeZone = text(s?.timeZone)
  if (!s || !timeZone) return undefined
  if (!isTimeZone(timeZone)) return { error: unknownTimeZone(timeZone) }
  const at = text(s.at), cron = text(s.cron)
  if (at && !cron) {
    const read = readAt(at, timeZone, now, limits.maxAheadMs)
    return 'error' in read ? read : { at: read.at, timeZone }
  }
  if (cron && !at) {
    const refusal = cronRefusal(cron, timeZone, now, limits.minGapMs)
    return refusal ? { error: refusal } : { cron, timeZone }
  }
  return undefined
}

export const TASK_MODES: readonly TaskMode[] = ['autonomous', 'with_you']

export interface ModeRequest {
  mode: TaskMode
  /** The task's agent: one of the space's agents (the owner's). */
  agent: string
  /** Autonomous: where the agent stops; the task's, else after. */
  checkpoint?: string
  /** Autonomous: start at a time instead of now. */
  schedule?: ScheduleSpec
  /** With you: the desk a new session opens in when the task has no open session of its own. */
  desk?: string
  /** Autonomous now: start a new session even when the task has its own open session to continue (domain/own-session.ts). */
  fresh?: boolean
  /** The agent CLI the task's runs use (brain schema 26): one of TASK_PROVIDERS, null for the cockpit's default; absent leaves it. */
  provider?: string | null
  /** The task's goal and name, set with the switch on a task that has none (Start on a task nobody started). */
  goal?: string
  name?: string
}

/** The switch starts the agent now (autonomous, no schedule). */
export const startsNow = (req: Pick<ModeRequest, 'mode' | 'schedule'>): boolean => req.mode === 'autonomous' && !req.schedule
/** The switch starts the agent at a time (autonomous with a schedule). */
export const startsLater = (req: Pick<ModeRequest, 'mode' | 'schedule'>): boolean => req.mode === 'autonomous' && Boolean(req.schedule)

export interface ModeTask {
  id: string
  status: string
  /** The kebab title and the name people read: a placeholder name (domain/task-title.ts) is no name yet. */
  title?: string | null
  displayTitle?: string
  owner?: string
  agent?: string
  mode?: string
  checkpoint?: string
  /** The task's waits (brain schema 23); without them, the one waitingOn stands for. */
  waits?: Wait[]
  waitingOn?: WaitingOn
  schedule?: ScheduleFields | null
  goal?: string
  /** The agent CLI the task names (brain schema 26), null for none; absent on a command stored before 26. */
  provider?: string | null
}

export type ModeRefusal =
  | 'task_closed'
  | 'agent_not_in_space'
  | 'schedule_required'
  /** The schedule cannot be added to the task's: not a time, or the task has as many repeating times as it can hold. */
  | 'schedule_invalid'
  /** A repeating time written in another zone than the task's repeating times are read in (the answer's message names it). */
  | 'schedule_zone'
  /** Autonomous on a task without a goal: an agent alone needs to know what done means. */
  | 'needs_goal'
  /** Autonomous on a task without a name of its own (a session's placeholder). */
  | 'not_ready'
  /** Autonomous on another member's task in a shared space: only its owner sets it. */
  | 'not_owner'

export const NEEDS_GOAL = 'An autonomous task needs a goal: what has to be true for it to be done.'

export interface TaskPatch {
  status?: string
  agent?: string
  mode?: TaskMode
  checkpoint?: string | null
  /** The start request to restore on undo; a switch itself never writes it (core does). */
  requested_at?: string | null
  /** A new start request on a task that is autonomous already (core: start=true). */
  start?: true
  schedule?: ScheduleFields | null
  waits?: Wait[] | null
  goal?: string
  display_title?: string
  provider?: string | null
}

/** The agent CLIs a task can name (brain schema 26, core TASK_PROVIDERS). */
export const TASK_PROVIDERS: readonly string[] = ['claude', 'codex', 'qwen']

export interface ModePlan {
  patch: TaskPatch
  journal: string
  carriedQuestion?: string
  /** What the agent reads first when it starts. */
  brief?: string
  /** With you: a new session in `desk`, or the task's own session (`sessionId`), opened in `desk` when named. */
  session?: { desk?: string; sessionId?: string }
}

export interface ModeContext {
  /** The agents of the task's space. */
  agents: string[]
  /** The time of the switch (ISO): what a schedule is checked against. */
  now: string
  /** The task's own open session (domain/own-session.ts), or null: with you opens it instead of starting one. */
  ownSession?: string | null
  /** This cockpit's member, and whether the space is shared: in a shared space only the owner sets autonomous. */
  me?: string
  shared?: boolean | null
}

const CHECKPOINTS = new Set(['before', 'after', 'none'])

export function planModeSwitch(task: ModeTask, req: ModeRequest, ctx: ModeContext): { ok: true; plan: ModePlan } | { ok: false; refusal: ModeRefusal; message?: string } {
  if (task.status === 'resolved' || task.status === 'invalidated') return { ok: false, refusal: 'task_closed' }
  if (!ctx.agents.includes(req.agent)) return { ok: false, refusal: 'agent_not_in_space' }
  const autonomous = req.mode === 'autonomous'
  if (autonomous && ctx.shared !== false && ctx.me && task.owner && task.owner !== ctx.me) {
    return { ok: false, refusal: 'not_owner', message: `Only ${task.owner} sets their task autonomous.` }
  }
  // The agent works on it alone: only a task with a name and a goal (decision task-agent-and-mode-fields).
  const given: { goal?: string; displayTitle?: string } = autonomous ? { ...(req.goal?.trim() && !task.goal?.trim() ? { goal: req.goal.trim() } : {}), ...(req.name?.trim() && !hasName(task) ? { displayTitle: req.name.trim() } : {}) } : {}
  if (autonomous && !({ ...task, ...given }).goal?.trim()) return { ok: false, refusal: 'needs_goal', message: NEEDS_GOAL }
  if (autonomous && !hasName({ ...task, ...given })) return { ok: false, refusal: 'not_ready' }

  // Only what the task lacks: a goal or a name it has is not rewritten here.
  const patch: TaskPatch = { ...(given.goal ? { goal: given.goal } : {}), ...(given.displayTitle ? { display_title: given.displayTitle } : {}) }
  const lines: string[] = []
  const schedule = task.schedule ?? null
  const checkpoint = autonomous ? (req.checkpoint && CHECKPOINTS.has(req.checkpoint) ? req.checkpoint : task.checkpoint && CHECKPOINTS.has(task.checkpoint) ? task.checkpoint : 'after') : undefined
  // The agent CLI its runs use: written only when the switch changes it.
  const provider = autonomous && req.provider !== undefined && (req.provider === null || TASK_PROVIDERS.includes(req.provider)) && (req.provider ?? null) !== (task.provider ?? null) ? req.provider : undefined
  if (provider !== undefined) patch.provider = provider
  if (req.agent !== task.agent) patch.agent = req.agent
  if (autonomous) {
    // Switching to autonomous is the start request (core writes it); on a task that is autonomous already, a new one
    // (start), unless the task runs at its own times: its schedule starts it then.
    if (task.mode !== 'autonomous') patch.mode = 'autonomous'
    else if (!req.schedule && !runsOnSchedule(task.schedule ?? null, req.agent)) patch.start = true
    if (checkpoint !== task.checkpoint) patch.checkpoint = checkpoint
  }
  // Its schedule starts it at its time; core gives no request then.
  if (req.schedule && autonomous) {
    const spec = req.schedule
    // The same rule as the schedule tool's: a repeating time joins the task's others only in their zone.
    const theirs = spec.cron !== undefined ? cronZoneRefusal(schedule, spec.timeZone) : null
    if (theirs) return { ok: false, refusal: 'schedule_zone', message: `Times of this task are in ${theirs}, and this one was given in ${spec.timeZone}: give it in ${theirs}.` }
    const close = spec.cron !== undefined ? cronRefusal(spec.cron, spec.timeZone, Date.parse(ctx.now), JOB_LIMITS.minGapMs, schedule?.crons) : null
    if (close) return { ok: false, refusal: 'schedule_invalid', message: `schedule: ${close}` }
    try {
      patch.schedule = spec.at !== undefined ? setWake(schedule, { at: spec.at, by: req.agent, timeZone: spec.timeZone }) : addCron(schedule, spec.cron, spec.timeZone)
    } catch (err) {
      if (err instanceof ScheduleError) return { ok: false, refusal: 'schedule_invalid' }
      throw err
    }
  }
  const was = task.mode === 'autonomous'
  if (!autonomous) {
    // The agent no longer works on it alone; the task's schedule is the task's and stays.
    if (was) patch.mode = 'with_you'
    if (task.status === 'planned' && (req.desk || ctx.ownSession)) patch.status = 'active'
  }
  if (startsNow(req)) lines.push(`Autonomous: ${req.agent} works on it on its own, checkpoint ${checkpoint}; the owner stays.${req.fresh ? ' It starts in a new session (Start fresh).' : ''}`)
  if (provider !== undefined) lines.push(provider === null ? 'Its runs use the cockpit\'s default agent CLI.' : `Its runs use ${provider}.`)
  if (startsLater(req)) {
    // The line is read as the task's status on the board: a time as people read it, never the stored instant.
    const { at, cron, timeZone } = req.schedule!
    const when = at !== undefined ? `from ${formatInZone(Date.parse(at), timeZone)} (${timeZone})` : `${cronInWords(cron) ?? `on "${cron}"`} (${timeZone})`
    lines.push(`Autonomous, scheduled: ${req.agent} works on it on its own ${when}, checkpoint ${checkpoint}; the owner stays.`)
  }
  if (!autonomous) {
    const where = req.desk ? ` in desk ${req.desk}` : ''
    const kept = was && schedule ? ' Its schedule stays.' : ''
    const stopped = was ? ` ${req.agent} no longer works on it on its own; a turn it is in finishes first.` : ''
    lines.push((ctx.ownSession
      ? `With its owner: taken over in its session${where}.${stopped}`
      : req.desk
        ? `With its owner: working on it with ${req.agent}${where}.${stopped}`
        : `With its owner.${stopped}`) + kept)
  }

  const plan: ModePlan = { patch, journal: '' }
  // The owner's open questions leave the task's waits; every other wait stays.
  const waits = waitsOfTask(task)
  const asked = waits.filter((w) => w.who === task.owner && waitKind(w) === 'question')
  if (asked.length > 0) {
    const question = asked.map((w) => w.why ?? 'an open question (see the session)').join(' · ')
    const left = waits.filter((w) => !asked.includes(w))
    const how = autonomous ? 'set autonomous' : 'switched to with you'
    patch.waits = waitsBody(left).waits
    plan.carriedQuestion = question
    plan.brief = `The owner had an open question when this task was ${how}. Answer or settle it first: "${question}"`
    lines.push(`The open question goes along: "${question}" It goes into ${req.agent}'s brief.`)
  }
  plan.journal = lines.join(' ')
  if (!autonomous && (req.desk || ctx.ownSession)) plan.session = { ...(req.desk ? { desk: req.desk } : {}), ...(ctx.ownSession ? { sessionId: ctx.ownSession } : {}) }
  return { ok: true, plan }
}

/** The task runs at its own times: repeating times, or a wake-up for its agent (core task-state.ts runsOnSchedule). */
function runsOnSchedule(schedule: ScheduleFields | null, agent: string): boolean {
  return Boolean(schedule && ((schedule.crons?.length ?? 0) > 0 || (schedule.at !== undefined && schedule.by === agent)))
}

/** A task can be set autonomous: it has a goal and a name (not the placeholder a session's task starts with). */
export function readyForAutonomous(task: Pick<ModeTask, 'title' | 'displayTitle' | 'goal'>): boolean {
  return Boolean(task.goal?.trim()) && hasName(task)
}

/** The task has a name of its own, not the placeholder a session's task starts with. */
function hasName(task: Pick<ModeTask, 'title' | 'displayTitle'>): boolean {
  return Boolean(task.displayTitle?.trim()) || !PLACEHOLDER_TITLE.test(task.title ?? '')
}

/**
 * What a continued session reads first about a question carried over when the task was set autonomous: it asked that
 * question itself, so it settles it, or asks again what only the owner can answer.
 */
export const continuedBrief = (question: string): string =>
  `Your question was still open when the owner set this task autonomous: "${question}". Settle it yourself where you can; ask it again only if only the owner can answer it.`

const waitsOfTask = (task: ModeTask): Wait[] => task.waits ?? waitsOf({ waiting_on: task.waitingOn })

/** The task's mode fields as a board or the brain gives them, for a ModeTask. */
export const modeFieldsOf = (p: ModeFields | null | undefined): Pick<ModeTask, 'agent' | 'mode' | 'checkpoint'> & { requestedAt?: string } => ({
  ...(p?.agent ? { agent: p.agent } : {}),
  mode: p?.mode === 'autonomous' ? 'autonomous' : 'with_you',
  ...(p?.checkpoint ? { checkpoint: p.checkpoint } : {}),
  ...(p?.requested_at ? { requestedAt: p.requested_at } : {}),
})

/** The change that puts a task back as it was before a switch: its mode, checkpoint, request and schedule. */
export function planUndo(before: ModeTask & { requestedAt?: string }): { patch: TaskPatch; journal: string } {
  const autonomous = before.mode === 'autonomous'
  return {
    patch: {
      mode: autonomous ? 'autonomous' : 'with_you',
      ...(before.agent ? { agent: before.agent } : {}),
      checkpoint: before.checkpoint ?? null,
      ...(autonomous ? { requested_at: before.requestedAt ?? null } : {}),
      schedule: before.schedule ?? null,
      waits: waitsBody(waitsOfTask(before)).waits,
      status: before.status,
      ...(before.provider !== undefined ? { provider: before.provider } : {}),
    },
    journal: 'Mode switch undone; the task is back as it was.',
  }
}
