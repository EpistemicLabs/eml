import { assertObject, checkFields } from '../objects'
import { slugifyTag } from '../tags'
import { slugifySubject } from '../subjects'
import { createMission, createWorkspace, createEntity, createTag, updateTag, createSubject, updateSubject, createUser, createAgent, insertRunRow } from '../write/objects'
import { appendTaskChange } from '../write/task-binding'
import { appendJournal } from '../entries'
import type { Change } from '../changes'
import { isoTimestamp, isBlank } from '../fields'
import { repoUrlProblem, repoKey } from '../workspaces'
import type { MissionKpi, MissionMilestone } from '../types'
import type { Run } from '../runs'
import { CALL_KEYS, keyList, unknownFieldsText, unknownKeys } from '../contract/calls'
import { OBJECT_ID, HANDLE } from '../contract/values'
import { CommandError, inputObject, type CommandContext, type CommandModule } from './types'

/** object.create — `object` names the kind (an entity has a field called kind). */
export interface ObjectCreateInput {
  object: string
  fields: Record<string, unknown>
}

/** object.create — a mission, workspace, entity, tag, subject, user, agent or run. Was createObject and the stores' create. */
export const objectCreate: CommandModule<ObjectCreateInput, { object: unknown, created: boolean }> = {
  name: 'object.create',
  validate(input) {
    const o = inputObject('object.create', input)
    const unknown = unknownKeys(o, CALL_KEYS['object.create'])
    if (unknown.length > 0) throw new CommandError('INVALID', `Invalid command: ${unknownFieldsText(unknown)} — object.create takes ${keyList(CALL_KEYS['object.create'])}.`)
    if (!o.fields || typeof o.fields !== 'object' || Array.isArray(o.fields)) throw new CommandError('INVALID', 'Invalid object: fields must be an object.')
    return o as unknown as ObjectCreateInput
  },
  apply(ctx, input) {
    return createObject(ctx, input.object, input.fields)
  },
}

/**
 * Create an object; only the kind's fields. A mission's, workspace's, entity's,
 * user's or agent's id defaults to the slug of its name. v0.20: the apply of the
 * object.create command, inside its transaction, with the write's timestamp.
 */
function createObject(ctx: CommandContext, object: unknown, input: Record<string, unknown>): { object: unknown, created: boolean } {
  assertObject(object)
  checkFields(object, input, 'create')
  if (object === 'run') return { object: createRun(ctx, input), created: true }
  if (typeof input.name !== 'string' || input.name.trim() === '') throw new Error(`Invalid object: a ${object} needs a name.`)
  const name = input.name.trim()
  const idOf = (what: string) => {
    const id = (input.id as string | undefined) ?? slugifyTag(name)
    if (!OBJECT_ID.test(id)) throw new Error(`Invalid object: ${what} id is letters, digits, - and _ (it becomes the scope ${object}.<id>).`)
    return id
  }
  switch (object) {
    case 'mission': {
      const id = idOf('a mission')
      if (ctx.eml.missions.exists(id)) throw new Error(`Invalid object: mission "${id}" already exists.`)
      if (input.status === 'archived' || input.status === 'done') throw new Error('Invalid object: a new mission is active or paused.')
      const missing = [
        isBlank(input.goal) ? 'goal (what is true when it is reached, one line)' : null,
        input.kpi === undefined ? 'kpi (a number with a target, or at least a target date due)' : null,
        input.mode === undefined ? 'mode (ends: done when its goal is reached · grows: ongoing, milestone by milestone)' : null,
      ].filter(Boolean)
      if (missing.length > 0) throw new Error(`Invalid object: a new mission needs ${missing.join(', ')}.`)
      checkMissionRefs(ctx, id, input)
      const mission = createMission(ctx, {
        id, name, mode: input.mode as 'ends', status: input.status as 'active' | undefined,
        goal: (input.goal as string).trim(), intent: input.intent as string | undefined,
        kpi: input.kpi as MissionKpi, milestones: input.milestones as MissionMilestone[] | undefined,
        owner: input.owner as string | undefined, agent: input.agent as string | undefined,
        autonomy: input.autonomy as 'after' | undefined,
        parent_mission: input.parent_mission as string | undefined, follows: input.follows as string | undefined,
        started_at: input.started_at as string | undefined,
        status_tracks: input.status_tracks as string | undefined, metadata: input.metadata as Record<string, string> | undefined,
      })
      objectJournal(ctx, 'mission', id, [{ field: 'created', to: { status: mission.status, mode: mission.mode } }])
      return { object: mission, created: true }
    }
    case 'workspace': {
      const id = idOf('a workspace')
      if (ctx.eml.workspaces.exists(id)) throw new Error(`Invalid object: workspace "${id}" already exists.`)
      if (!input.kind) throw new Error('Invalid object: a workspace needs kind — repo (a git repository) or folder.')
      checkWorkspace(ctx, id, input)
      const workspace = createWorkspace(ctx, {
        id, name, kind: input.kind as 'repo', repo_url: (input.repo_url as string | undefined)?.trim(),
        description: input.description as string | undefined, status: input.status as 'active' | undefined,
        missions: input.missions as string[] | undefined,
      })
      objectJournal(ctx, 'workspace', id, [{ field: 'created', to: { status: workspace.status, kind: workspace.kind } }])
      return { object: workspace, created: true }
    }
    case 'entity': {
      const id = idOf('an entity')
      if (!input.kind) throw new Error('Invalid object: an entity needs kind — person, org or asset.')
      if (ctx.eml.entities.exists(id)) throw new Error(`Invalid object: entity "${id}" already exists.`)
      const entity = createEntity(ctx, {
        id, name, kind: input.kind as 'person', status: input.status as 'active' | undefined,
        description: input.description as string | undefined, status_tracks: input.status_tracks as string | undefined,
        metadata: input.metadata as Record<string, string> | undefined,
      })
      return { object: entity, created: true }
    }
    case 'tag': {
      const created = !ctx.eml.tags.exists(slugifyTag(name))
      const tag = createTag(ctx, { name, description: input.description as string | undefined })
      if (created && input.status === 'archived') updateTag(ctx, tag.id, { status: 'archived' })
      return { object: ctx.eml.tags.get(tag.id), created }
    }
    case 'subject': {
      const created = !ctx.eml.subjects.exists(slugifySubject(name))
      const subject = createSubject(ctx, { name, description: input.description as string | undefined })
      if (created && input.status === 'closed') updateSubject(ctx, subject.id, { status: 'closed' })
      return { object: ctx.eml.subjects.get(subject.id), created }
    }
    case 'user': {
      const id = idOf('a user')
      if (ctx.eml.users.exists(id)) throw new Error(`Invalid object: user "${id}" already exists.`)
      const user = createUser(ctx, {
        id, name, email: input.email as string | undefined, description: input.description as string | undefined,
        metadata: input.metadata as Record<string, string> | undefined,
      })
      return { object: user, created: true }
    }
    case 'agent': {
      const id = idOf('an agent')
      if (ctx.eml.agents.exists(id)) throw new Error(`Invalid object: agent "${id}" already exists.`)
      const agent = createAgent(ctx, {
        id, name, parent_id: input.parent_id as string | undefined, domains: input.domains as string[] | undefined,
        description: input.description as string | undefined, metadata: input.metadata as Record<string, string> | undefined,
      })
      return { object: agent, created: true }
    }
  }
}

/**
 * v0.23: a run — one session on a task (runs.ts). Its id is its session's id,
 * or <session id>_<start ms> for a later run of the same session;
 * task_id names a task of this brain; member is the writer's own handle
 * (in a shared brain the op's author, so a member starts runs only for
 * themself); origin and driver say who started it and who drives it. state
 * defaults to running, started_at to the write's time, last_activity_at to
 * started_at. A run created ended (a crash found late) gets ended_at, the
 * write's time unless given. end_reason only on an ended run. The start is
 * journaled on the task.
 */
function createRun(ctx: CommandContext, input: Record<string, unknown>): Run {
  const problems: string[] = []
  for (const k of ['id', 'task_id', 'member', 'origin', 'driver'] as const) {
    if (typeof input[k] !== 'string' || (input[k] as string).trim() === '') problems.push(`a run needs ${k}.`)
  }
  if (problems.length > 0) throw new Error(`Invalid object: ${problems.join(' ')}`)
  const id = input.id as string
  if (!OBJECT_ID.test(id)) throw new Error('Invalid object: a run id is letters, digits, - and _ (the session id).')
  const handle = ctx.stamp.actor.handle
  if (handle === null) throw new Error('Invalid object: a run is written by its member — this write has no handle.')
  if (input.member !== handle) throw new Error(`Invalid object: a run's member is the member who writes it (${handle}), not ${String(input.member)}.`)
  if (input.agent !== undefined && input.agent !== null && !HANDLE.test(input.agent as string)) {
    throw new Error('Invalid object: a run\'s agent is 1–63 characters of a-z, 0-9, _ and -.')
  }
  const task = ctx.db.prepare('SELECT type FROM engrams WHERE id = ?').get(input.task_id) as { type: string } | undefined
  if (task?.type !== 'task') throw new Error(`Invalid object: task_id ${String(input.task_id)} is not a task of this brain.`)
  if (ctx.eml.runs.exists(id)) throw new Error(`Invalid object: run "${id}" already exists.`)
  const at = ctx.stamp.at
  const ts = (k: string) => typeof input[k] === 'string' ? isoTimestamp(input[k] as string) : null
  const state = (input.state as Run['state'] | undefined) ?? 'running'
  if (state !== 'ended' && input.end_reason != null) throw new Error('Invalid object: end_reason is for an ended run.')
  if (state !== 'ended' && input.ended_at != null) throw new Error('Invalid object: ended_at is for an ended run.')
  const startedAt = ts('started_at') ?? at
  const run: Run = {
    id, task_id: input.task_id as string, member: handle, agent: (input.agent as string | undefined) ?? null,
    origin: input.origin as Run['origin'], driver: input.driver as Run['driver'], state,
    started_at: startedAt, last_activity_at: ts('last_activity_at') ?? startedAt,
    ended_at: state === 'ended' ? (ts('ended_at') ?? at) : null,
    end_reason: state === 'ended' ? ((input.end_reason as Run['end_reason'] | undefined) ?? null) : null,
    result: (input.result as string | undefined) ?? null,
    created_at: at, updated_at: at,
  }
  insertRunRow(ctx.db, run)
  appendTaskChange(ctx, run.task_id, { field: 'run', to: { id, event: 'started', origin: run.origin, driver: run.driver, agent: run.agent, ended: run.state === 'ended', end_reason: run.end_reason } })
  return ctx.eml.runs.get(id)!
}

/**
 * v0.28: what a mission's fields must hold beyond their shape (create and
 * update): a KPI measures — a target or a target date; the parent and the
 * mission it follows exist and are not itself; an agent or owner is a handle.
 */
export function checkMissionRefs(ctx: CommandContext, id: string, input: Record<string, unknown>): void {
  const problems: string[] = []
  const kpi = input.kpi as MissionKpi | undefined | null
  if (kpi && kpi.target === undefined && kpi.due === undefined) problems.push('a KPI needs target (the number to reach) or due (the target date), or both.')
  for (const k of ['parent_mission', 'follows'] as const) {
    const ref = input[k]
    if (typeof ref !== 'string') continue
    if (ref === id) problems.push(`${k} cannot be the mission itself.`)
    else if (!ctx.eml.missions.exists(ref)) problems.push(`${k}: mission "${ref}" does not exist.`)
  }
  for (const k of ['owner', 'agent'] as const) {
    if (typeof input[k] === 'string' && !HANDLE.test(input[k] as string)) problems.push(`${k} is a handle: 1–63 characters of a-z, 0-9, _ and -.`)
  }
  if (problems.length > 0) throw new Error(`Invalid object: ${problems.join(' ')}`)
}

/**
 * v0.28: what a workspace's fields must hold beyond their shape (create and
 * update): a repo URL without credentials, held by no other workspace (two
 * devices that link the same repo find one workspace); its missions exist.
 */
export function checkWorkspace(ctx: CommandContext, id: string, input: Record<string, unknown>): void {
  const problems: string[] = []
  if (typeof input.repo_url === 'string') {
    const p = repoUrlProblem(input.repo_url)
    if (p) problems.push(p)
    else {
      const other = ctx.eml.workspaces.byRepoUrl(input.repo_url).find(w => w.id !== id)
      if (other) problems.push(`workspace "${other.id}" holds this repo already (${repoKey(input.repo_url)}) — link its missions there.`)
    }
  }
  if (Array.isArray(input.missions)) {
    const unknown = (input.missions as string[]).filter(m => !ctx.eml.missions.exists(m))
    if (unknown.length > 0) problems.push(`missions: ${unknown.map(m => `"${m}"`).join(', ')} ${unknown.length > 1 ? 'do' : 'does'} not exist.`)
  }
  if (problems.length > 0) throw new Error(`Invalid object: ${problems.join(' ')}`)
}

/** Long fields of a mission or workspace: their change says only whether there is a value (the op holds the text). */
const LONG_FIELDS = new Set(['goal', 'intent', 'description', 'status_tracks', 'metadata'])
/** Fields its journal does not track: the time it was written, what is derived. */
const UNTRACKED = new Set(['updated_at', 'created_at', 'engram_count', 'ended_at', 'workspaces'])

/** v0.29: the changes a write made to a mission or a workspace, as lines of its journal (one per field, in the diff's order). */
export function objectJournal(ctx: CommandContext, kind: 'mission' | 'workspace', id: string, changes: Change[]): void {
  for (const change of changes) appendJournal(ctx.db, { kind, id }, { kind: 'change', change }, ctx.stamp)
}

/** A diff (objects.ts diffOf) as changes: long values as markers. */
export function changesOfDiff(diff: Record<string, [unknown, unknown]>): Change[] {
  const has = (v: unknown) => (v === undefined || v === null ? null : true)
  return Object.entries(diff).filter(([k]) => !UNTRACKED.has(k)).map(([field, [from, to]]) =>
    LONG_FIELDS.has(field) ? { field, from: has(from), to: has(to) } : { field, from: from ?? null, to: to ?? null })
}
