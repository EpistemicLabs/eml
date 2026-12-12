import { EmlApiError, type EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace, BrainSpaces } from '../brain-space.js'
import { brainIdFromProjectId } from '../project-registry.js'
import type { SessionLedger } from '../session-ledger.js'
import { LEAD_HANDOFF } from '../domain/project-lead.js'
import { MAX_RUNNING, MAX_STANDALONE } from '../domain/runner-gate.js'
import { childrenOf, parentOf } from '../domain/task-relations.js'
import { workerMode, type WorkerTaskHolds } from './worker-task.js'
import { ownerOf, ownersFor, projectScope, type OwnedTask } from '../domain/task-owner.js'
import { DISPLAY_TITLE_MAX, displayTitleOf, kebabTitle, PLACEHOLDER_TITLE } from '../domain/task-title.js'
import { waitsOf } from '../domain/task-waits.js'
import { autonomyName } from '../domain/task-mode.js'
import { BEFORE_IDLE_STOP, FOR_PARENT_RULES, COCKPIT_ROUTES, END_SCHEDULE_FIRST, FOR_REVIEW, STEPS_COVER, STEPS_HOLD_REVIEW, NEW_WORK_AT_STOP, turnEndRules, untilDoneRules, userZoneLine, type EndTurnAccess } from '../domain/turn-end.js'

/**
 * Task system, phase 1 (note task-system-phase-1-build-plan): every session
 * works on a brain task, in every space.
 *
 *   - At session start (task-hook.ts → POST /api/session-task) a session
 *     without a task gets one: a placeholder named after the session. A
 *     worker's task is its own; it is a step of the requester's task only when
 *     the requester asked for that (spawn --step). Who started it is noted.
 *     A job's session works on the job's task instead.
 *   - A session is called by its task: the
 *     heading, the sidebar and the chat show the task's name. When the session
 *     names itself (session-title-cli.ts), only a placeholder takes that name;
 *     a task with a name keeps it. The user renaming the session renames the task.
 *   - Every start, the session reads its task and how it ends a turn (domain/turn-end.ts).
 *
 * In a shared space each member's cockpit acts for its own sessions only: the
 * tasks it creates and reads are those of its ledger's sessions.
 */

export interface SessionTaskDeps {
  ledger: Pick<SessionLedger, 'get' | 'setTask' | 'expectedTaskParent' | 'claimLead'>
  spaces: Pick<BrainSpaces, 'resolve'>
  /** The brain as the space's sessions see it (brain-mcp.ts sessionClient); null when the space has no agent. */
  brain(space: BrainSpace): Pick<EmlApi, 'get' | 'post'> | null
  /**
   * The brain as a session writes to it (brain-mcp.ts sessionWriter): the names the cockpit gives a session's task for it
   * carry the session's id, so they are no news to it (domain/journal-news.ts); null when the space has no agent.
   */
  writer(space: BrainSpace, sessionId: string): Pick<EmlApi, 'post'> | null
  /** The task a job is attached to (domain/job.ts taskId): a run of the job works on it. */
  jobTask?: (jobId: string) => string | null
  /** This cockpit's member: the owner of a session's task when the task it comes from names none. */
  me: string
  /** Whether and how the session can call end_turn (application/turn-context.ts endTurnAccess); one that cannot reads the block. */
  endTurnTool(sessionId: string): EndTurnAccess
  /** The user's time zone as a session is told it, "Asia/Bangkok (UTC+7)" (domain/schedule.ts zoneLabel). */
  zone?: () => string
  /**
   * The space's agent: the agent of every task the cockpit makes for a session, and the one a spawned worker's new
   * task is set autonomous for; null: none known, the task names no agent. With it, the hold that keeps the runner off
   * a worker's task until the worker is on it (application/worker-task.ts).
   */
  spaceAgent?(spaceId: string | null): string | null
  workerHolds?: Pick<WorkerTaskHolds, 'start'>
  now?: () => Date
}

interface Task extends OwnedTask {
  id: string
  title: string | null
  content: string
  status: string
  properties?: { stage?: string; checkpoint?: string; depends_on?: string[]; goal?: string; agent?: string; mode?: string; display_title?: string; outcome?: string; waits?: unknown; waiting_on?: unknown; assignee_ids?: string[] }
  relations?: Array<{ relation: string; source_id: string; target_id: string }>
  entries?: JournalLine[]
}

/** A line of the task's journal as the brain gives it (v0.29: a handoff with its kind and parts). */
interface JournalLine { kind?: string; at?: string; text?: string | null; note_kind?: string | null; data?: Record<string, unknown> | null }

/** The most a handoff written before its parts existed (schema 29) shows of its words. */
const STANDING_MAX = 1200

/**
 * Where the task stands: its newest handoff (decision task-block-carries-task-standing) — result, failed, decided,
 * whose move, next check; one written before schema 29 by its words. Empty without one.
 */
export function standingOf(task: Pick<Task, 'entries'>): string[] {
  const handoff = (task.entries ?? []).filter((e) => e.kind === 'note' && e.note_kind === 'handoff').at(-1)
  if (!handoff) return []
  const when = handoff.at ? ` (${handoff.at.slice(0, 16).replace('T', ' ')} UTC)` : ''
  const d = handoff.data
  if (!d) {
    const words = (handoff.text ?? '').trim()
    return words ? [`Where it stands — its newest handoff${when}:`, words.length > STANDING_MAX ? `${words.slice(0, STANDING_MAX - 1)}…` : words] : []
  }
  const part = (label: string, v: unknown) => (typeof v === 'string' && v.trim() ? [`- ${label}: ${v.trim()}`] : [])
  const list = (label: string, v: unknown) => (Array.isArray(v) && v.length > 0 ? [`- ${label}: ${v.map(String).join(' · ')}`] : [])
  return [
    `Where it stands — its newest handoff${when}:`,
    ...part('Result', d.result), ...part('Failed', d.failed), ...part('Decided', d.decided),
    ...part('Ask', d.ask), ...part('Check', d.check), ...list('Questions', d.questions),
  ]
}

/**
 * One session does a task from start to end; a sub-task only for truly separate work, and it
 * stands on its own. Every session reads it, workers included.
 */
export const SPLIT_RULES = [
  '## Splitting work',
  '- One session does this task from start to end. Work with several parts stays here and you do them in order: sequential work, and work that touches the same files as yours or needs your results along the way.',
  '- Make a sub-task (eml_create_task with parent_id) only for truly separate work: it has its own goal, its own result that can be checked without the rest, and ideally files that no other open sub-task touches. If that does not hold, keep the work here.',
  '- Two sub-tasks that would change the same files do not run in parallel: chain them (depends_on) or make them one sub-task.',
  '- A sub-task stands on its own, because a fresh session reads only the sub-task: a goal (one checkable sentence), and content in the brief shape (Came up in · Decided so far · Open questions · Files, links, ids · Not to redo), plus depends_on, mode autonomous and a checkpoint.',
  `- At most ${MAX_RUNNING} sub-tasks of one task run at the same time, and ${MAX_STANDALONE} tasks without a parent per space; further ones wait. Plan a few sub-tasks that are each worth a session, not many small ones.`,
]

/** A worker has nobody to offer a split to: it names new work when its turn ends. */
/**
 * How an agent hands out work (decision agents-start-tasks-not-sessions): never as a session of its own, always as a
 * task the runner starts. A session that already works on the task gets a message instead.
 */
export const HAND_OUT_WORK_RULE = 'Handing out work: you never start a session; work for an agent is a task the runner starts. Part of this task\'s own work: a sub-task (eml_create_task with parent_id). Otherwise find the open task it belongs to (eml_list, eml_recall) and start its agent on it (eml_track_task with mode autonomous — it needs a goal and keeps or gets a checkpoint — or start=true when it is autonomous already, and in text what is new and what needs doing, with its kind and how: the agent starts from the task and its journal); when there is none, create it in the customer\'s or topic\'s project (eml_create_task with mode autonomous, a goal, a checkpoint and a content that stands on its own). A session already works on that task: send it a message (SendMessage) instead.'

export const WORKER_NEW_WORK_RULE = `- New work that is not part of this task: do not start it and do not create a task for it. ${NEW_WORK_AT_STOP}`

type Parent = Pick<Task, 'id' | 'title' | 'properties'>

/** A task nobody has named yet: the cockpit's placeholder anchor and no display title. */
const isPlaceholder = (task: Pick<Task, 'title' | 'properties'>) => task.title !== null && PLACEHOLDER_TITLE.test(task.title) && !task.properties?.display_title

export const placeholderTitle = (sessionId: string, now: Date) =>
  `session-${now.toISOString().slice(0, 10)}-${sessionId.replace(/-/g, '').slice(0, 8)}`

export { displayTitleOf, kebabTitle }

/** How many steps a main task's start context lists; open ones come first. */
const STEPS_LISTED = 30

/**
 * The steps of a main task, as they are now: the open ones, then the closed ones with their outcome. In the chat their
 * results come with each prompt (application/task-reads.ts); a terminal session reads them itself.
 */
export function stepsContext(steps: readonly Task[], chat = true): string[] {
  if (steps.length === 0) return []
  const isOpen = (s: Task) => s.status === 'planned' || s.status === 'active'
  const rank = (s: Task) => (isOpen(s) ? 0 : 1)
  const line = (s: Task) => {
    const other = waitsOf(s.properties)[0]
    const state = isOpen(s) ? (other ? `${s.status}, waits on ${other.who}: ${other.why ?? ''}` : `${s.status}${s.properties?.mode === 'autonomous' && s.properties.agent ? `, ${s.properties.agent} works on it` : ''}`)
        : `${s.status === 'resolved' ? 'done' : s.status === 'invalidated' ? 'dropped' : 'replaced'}${s.properties?.outcome ? `: ${s.properties.outcome}` : ''}`
    return `- ${s.properties?.display_title ?? s.title ?? s.id} (${s.id}): ${state}`
  }
  const sorted = [...steps].sort((a, b) => rank(a) - rank(b))
  return [
    '',
    '## Sub-tasks',
    chat
      ? 'The cockpit reads where they stand, at every level, with each message you get. Their updates wake nobody; you are woken when the last one is done.'
      : 'Their updates wake nobody. Read where they stand (eml_get) before you act on an answer or send, change or publish anything.',
    ...sorted.slice(0, STEPS_LISTED).map(line),
    ...(sorted.length > STEPS_LISTED ? [`- and ${sorted.length - STEPS_LISTED} more`] : []),
  ]
}

/**
 * Who ends the turns of this session: the task's owner, the user in the chat when that is someone else, the agent's
 * handle, whether and how it has the end_turn tool, and the user's time zone.
 */
export interface TurnParty {
  owner: string
  user?: string | null
  agent?: string | null
  tool: EndTurnAccess
  zone?: string | null
}

/**
 * What the session reads at every start: its task, the rules of the task system and how it ends a turn.
 * `unattended`: a worker, with nobody to offer a split to. What an autonomous task does until it is done goes
 * by the task's mode, whoever started the session.
 */
export function taskContext(task: Task, placeholder: boolean, turn: TurnParty, unattended = false, parent: Parent | null = null, steps: string[] = []): string {
  const state = [task.status, task.properties?.stage, task.properties?.checkpoint ? autonomyName(task.properties.checkpoint) : null, task.properties?.agent ? `agent ${task.properties.agent}` : null, task.properties?.mode === 'autonomous' ? 'autonomous' : 'with you'].filter(Boolean).join(' · ')
  return [
    '# Your task (cockpit task system)',
    task.properties?.display_title
      ? `This session works on task **${task.properties.display_title}** (${task.title ?? task.id} · ${task.id}) [${state}]`
      : `This session works on task **${task.title ?? task.id}** · ${task.id} [${state}]`,
    task.content,
    task.properties?.goal
      ? `Goal: ${task.properties.goal}`
      : 'Goal: not set yet. Propose one checkable sentence for when this task is done and set it (eml_track_task goal).',
    ...standingOf(task),
    ...(parent ? [`Sub-task of **${parent.properties?.display_title ?? parent.title ?? parent.id}** (${parent.id}).${parent.properties?.goal ? ` Parent goal: ${parent.properties.goal}` : ''}`] : []),
    ...steps,
    ...(task.properties?.display_title && !placeholder ? [] : [
      'Name: as soon as the goal is clear, give the task the name people read in their lists with eml_track_task display_title: verb + object + scope, about 60 characters, the customer or product named, the distinguishing words first (e.g. "Fix missing stock answers in Acme\'s chat assistant", not "acme-stock" or "Session 23 Nov").',
    ]),
    ...(placeholder ? [
      '',
      'The cockpit created this task for the session with a placeholder name; give it its name as above.',
      'If the work belongs to an open task that already exists, tell the user and propose to continue there instead.',
    ] : []),
    'The cockpit calls this session by its task\'s name (heading, sidebar, chat): it has no name of its own. Name or rename the task with eml_track_task display_title; the session follows.',
    '',
    '## Rules',
    '- Progress, plans and decisions of this session go to this task: eml_track_task, eml_note / eml_decide with task_id.',
    `- ${HAND_OUT_WORK_RULE}`,
    '- A task has an owner and an agent: assignee_ids names the person who owns it, agent the one of their agents that works on it, and mode says how — autonomous (the agent works on its own; the runner starts it) or with_you (with its owner in the chat). Only the owner, or their agent, sets autonomous. Never put an agent into assignee_ids.',
    '- The autonomy level (the field checkpoint) says how much an autonomous agent does on its own before it stops for its owner: level 1 = before: plan first, ask before acting (it prepares, asks for the go as a question and stops until it has it) · level 2 = after: act, then ask for review · level 3 = none: run on its own. It counts only while the task is autonomous.',
    '- Planned sub-tasks of this task: eml_create_task with parent_id, depends_on, mode autonomous, a goal and a checkpoint (before · after · none); the runner starts them.',
    '- A task you create that an agent can do gets mode autonomous, a goal and a checkpoint (default after; before when the owner should see the plan before anything is done): the runner starts it at once, also as a standalone task. Leave it with_you only when the person does it themselves or the user says so. Name the mode and autonomy level you set in your reply.',
    '- A sub-task is done when it is closed: eml_track_task with status resolved and the outcome. The runner starts every sub-task once the sub-tasks in its depends_on are done; a sub-task with autonomy level 3 (checkpoint none) also runs to its end without anyone, so plan with care.',
    `- ${STEPS_HOLD_REVIEW}. A turn needs no check when it ${STEPS_COVER}.`,
    '- Never suggest closing a task that has a wake-up or a schedule: its check-back is still to come.',
    `- Closing: a task with autonomy level 1 or 2 (checkpoint before or after) you never close on your own. ${FOR_REVIEW[0].toUpperCase()}${FOR_REVIEW.slice(1)}; its owner closes it, or tells you explicitly in the chat to close it, and only then you do. Code work is ready for review only once it runs in the user's cockpit (merged, released and installed), not when its PR is open or merged. A task with autonomy level 3 (checkpoint none) you close yourself when it is done. A task with repeating times (a routine) no run closes, whatever its autonomy level: once its goal is reached, ${END_SCHEDULE_FIRST}; its owner closes it. A wake-up (a check-back) keeps no task open: it ends when the task closes.`,
    '- Outputs (texts, drafts, results) go into the brain only when the task asks for it.',
    `- ${COCKPIT_ROUTES}`,
    '- When the work drifts from the task\'s name (the scope changed), rename it: eml_track_task display_title, with text saying why (and its kind and how). The journal keeps the old name; the kebab title stays.',
    ...(unattended ? [] : [
      '- New work the user brings up that is not part of this task: offer to split it off before you start on it, once per topic; do not create a task for it yourself. Call offer_split (name the open task it belongs to, if one exists); without it (the terminal fallback) ask in one line whether to split it off (the user does it from the chat). If they keep it here, carry on and do not offer it again.',
      '- Sub-tasks of this task\'s own work, and a task the user explicitly asks you to note, you create yourself; the chat shows each new task to the user with Undo.',
    ]),
    ...(unattended ? [WORKER_NEW_WORK_RULE] : []),
    '',
    ...SPLIT_RULES,
    // Only a step leaves something for a main task; a session without end_turn has nothing to say it with.
    ...(parent && turn.tool !== false ? ['', FOR_PARENT_RULES] : []),
    ...(task.properties?.mode === 'autonomous' ? ['', untilDoneRules(task.properties.checkpoint)] : []),
    // A session without end_turn (Claude Code in the terminal fallback) has no turn routing: only the time zone.
    ...(turn.tool !== false ? ['', turnEndRules({ ...turn, tool: turn.tool })] : turn.zone ? ['', userZoneLine(turn.zone)] : []),
  ].join('\n')
}

export interface SessionTask {
  /** The context a session's start hook prints; empty for an unknown session or a space without a bound agent. Creates the task when there is none. */
  context(sessionId: string): Promise<string>
  /** The session named itself: a placeholder task takes the name. */
  named(sessionId: string, title: string): Promise<void>
  /** The user renamed the session: its task takes the name, with one journal entry per change. False when the session has no task here; throws when the brain refuses (renameRefusal maps it). */
  renamed(sessionId: string, title: string): Promise<boolean>
  /** Before an idle stop: the prompt asking where the task stands, or null (no brain, no task, or a worker: the next-step check looks after its stops). */
  handoffBeforeStop(sessionId: string): string | null
}

/**
 * Why a session's rename did not reach its task, as the page gets it: whether trying again can help, and nothing of
 * the brain's own wording. Nothing was changed in any of these cases.
 */
export function renameRefusal(err: unknown): { status: number; code: string; message: string } {
  const status = err instanceof EmlApiError ? err.status : 0
  if (status === 404) return { status: 404, code: 'TASK_NOT_FOUND', message: 'The session\'s task no longer exists. Nothing was changed.' }
  if (status >= 400 && status < 500) return { status: 422, code: 'TASK_NAME_REFUSED', message: 'The brain does not take this name for the task. Nothing was changed.' }
  return { status: 502, code: 'BRAIN_UNAVAILABLE', message: 'The brain did not answer. Nothing was changed; try again.' }
}

export function createSessionTask(deps: SessionTaskDeps): SessionTask {
  const now = () => deps.now?.() ?? new Date()
  // One creation per session, also when two starts race (startup and a quick resume).
  const creating = new Map<string, Promise<string | null>>()

  const target = (sessionId: string) => {
    const entry = deps.ledger.get(sessionId)
    if (!entry) return null
    const space = deps.spaces.resolve(entry.spaceId)
    const brain = deps.brain(space)
    const writer = deps.writer(space, sessionId)
    return brain && writer ? { entry, brain, writer } : null
  }

  const create = async (sessionId: string, brain: Pick<EmlApi, 'get' | 'post'>): Promise<string | null> => {
    const entry = deps.ledger.get(sessionId)!
    const parentTask = deps.ledger.expectedTaskParent(sessionId)
    const requester = entry.parentSessionId ? deps.ledger.get(entry.parentSessionId) : undefined
    const brainId = entry.projectId ? brainIdFromProjectId(entry.projectId) : null
    // Where it came from is history, not structure: noted, not a parent task.
    const from = entry.parentSessionId
      ? ` Started by session ${requester?.title ?? requester?.agentTitle ?? entry.parentSessionId}${requester?.taskId ? ` (its task ${requester.taskId})` : ''}.`
      : ''
    // The task it comes from (its parent, else the requester's task) lends its owners, and its project when the
    // session's own project is not one of the brain (a folder-only project, or one the brain does not know).
    const originId = parentTask ?? requester?.taskId ?? null
    const origin = originId ? await brain.get(`/engram/${originId}`).catch(() => null) as (OwnedTask & { scope?: string }) | null : null
    // Every task the cockpit makes names its agent: the space's, the agent of this session.
    const agent = deps.spaceAgent?.(entry.spaceId) ?? null
    // A worker a session started works on its new task on its own (application/worker-task.ts workerMode). Its
    // session exists already, so the request is its creation: the run it writes, started then, closes the request. It
    // runs here, with this member's agent, so its owner is this member: in a shared space only the owner sets a task
    // autonomous.
    const worker = entry.worker && entry.parentSessionId && !entry.jobId
    const handed = worker && agent ? workerMode(deps.workerHolds, agent, entry.createdAt) : null
    const body = {
      title: placeholderTitle(sessionId, now()),
      content: `The work of cockpit session ${sessionId}; the task gets its name once the work is clear.${from}`,
      status: 'active',
      assignee_ids: handed ? [deps.me] : ownersFor(origin, deps.me),
      ...(parentTask ? { parent_id: parentTask } : {}),
      ...(handed ? handed.fields : agent ? { agent, mode: 'with_you' } : {}),
    }
    const post = (scope: string) => brain.post('/engram/task', { ...body, scope }) as Promise<Task>
    const own = brainId ? `mission.${brainId}` : null
    const fallback = projectScope(origin?.scope)
    const task = own
      ? await post(own).catch((err) => { if (fallback && fallback !== own) return post(fallback); throw err })
      : fallback ? await post(fallback) : null
    // No project to file it in: the session works without a task rather than with one outside every project.
    if (!task) return null
    handed?.bind(task.id)
    deps.ledger.setTask(sessionId, task.id, true)
    return task.id
  }

  const rename = async (task: Task, title: string, sessionId: string, brain: Pick<EmlApi, 'post'>) => {
    const name = kebabTitle(title)
    if (!name) return
    // The anchor is the name as kebab, cut short; the name people read is the session's whole name.
    const display = displayTitleOf(title)
    await brain.post(`/task/${task.id}/track`, { title: name, ...(display ? { display_title: display } : {}), content: `${title} (cockpit session ${sessionId}).`, text: 'Named after its session.' })
  }

  return {
    handoffBeforeStop(sessionId) {
      // A project lead leaves the project's status, in any space; the cycle planner's work is in the tasks already.
      const lead = deps.ledger.claimLead(sessionId)
      if (lead) return lead.projectId.startsWith('cycle:') ? null : LEAD_HANDOFF
      const t = target(sessionId)
      if (!t?.entry.taskId || t.entry.worker) return null
      return BEFORE_IDLE_STOP
    },

    async context(sessionId) {
      // A project lead works on no task of its own: its first message says what it does.
      if (deps.ledger.claimLead(sessionId)) return ''
      const t = target(sessionId)
      if (!t) return ''
      let taskId = t.entry.taskId
      const jobTask = !taskId && t.entry.jobId ? deps.jobTask?.(t.entry.jobId) ?? null : null
      if (jobTask) {
        deps.ledger.setTask(sessionId, jobTask)
        taskId = jobTask
      }
      if (!taskId) {
        const running = creating.get(sessionId) ?? create(sessionId, t.brain).finally(() => creating.delete(sessionId))
        creating.set(sessionId, running)
        taskId = await running
      }
      if (!taskId) return ''
      let task = await t.brain.get(`/engram/${taskId}`, { with_relations: 'true' }) as Task
      // A session that has a name already (it named itself before its task was made) lends it now.
      const name = t.entry.title ?? t.entry.agentTitle
      if (name && isPlaceholder(task) && deps.ledger.get(sessionId)?.taskAuto) {
        await rename(task, name, sessionId, t.writer)
        task = await t.brain.get(`/engram/${taskId}`, { with_relations: 'true' }) as Task
      }
      // A step reads its parent's name and goal; a parent it cannot read is left out.
      const parentId = parentOf(task)
      const parent = parentId ? await (t.brain.get(`/engram/${parentId}`) as Promise<Task>).catch(() => null) : null
      // Its steps, live; one that cannot be read is left out.
      const steps = (await Promise.all(childrenOf(task).map((id) => (t.brain.get(`/engram/${id}`) as Promise<Task>).catch(() => null)))).filter((s): s is Task => s !== null)
      const entry = deps.ledger.get(sessionId)
      const space = deps.spaces.resolve(entry?.spaceId ?? null)
      const agent = space.agent
      // The task's owner reviews and closes it; the user in the chat answers its questions (application/turn-context.ts).
      const owner = space.shared === false ? deps.me : ownerOf(task) ?? deps.me
      return taskContext(task, isPlaceholder(task), { owner, user: deps.me, agent, tool: deps.endTurnTool(sessionId), zone: deps.zone?.() ?? null }, entry?.worker === true, parent, stepsContext(steps, entry?.runtime === 'sdk'))
    },

    async renamed(sessionId, title) {
      const t = target(sessionId)
      if (!t?.entry.taskId) return false
      const display = displayTitleOf(title) ?? title.replace(/\s+/g, ' ').trim().slice(0, DISPLAY_TITLE_MAX)
      if (!display) return false
      const task = await t.brain.get(`/engram/${t.entry.taskId}`) as Task
      // A placeholder also loses its anchor, so the session's own naming no longer counts it as unnamed.
      const anchor = isPlaceholder(task) ? kebabTitle(title) : null
      // The same name again (a second click, a retry after a timeout) writes nothing.
      if (!anchor && task.properties?.display_title === display) return true
      await t.writer.post(`/task/${task.id}/track`, { display_title: display, ...(anchor ? { title: anchor } : {}), text: 'Renamed from its session\'s heading in the cockpit.' })
      return true
    },

    async named(sessionId, title) {
      const t = target(sessionId)
      if (!t?.entry.taskId || !t.entry.taskAuto) return
      const task = await t.brain.get(`/engram/${t.entry.taskId}`) as Task
      // The session or the user named it already: theirs stays, and the session's own name is not used.
      if (!isPlaceholder(task)) return
      await rename(task, title, sessionId, t.writer)
    },
  }
}
