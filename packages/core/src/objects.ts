import type { EML } from './index'
import { slugifyTag } from './tags'
import { fieldProblem, unknownFieldsError, isBlank, type FieldSpec } from './fields'
import { unknownKeys } from './contract/calls'
import { RUN_ORIGINS, RUN_DRIVERS, RUN_STATES, RUN_END_REASONS, type RunState } from './runs'

// --- Objects (v0.19): mission · workspace · entity · tag · subject · user · agent --
//
// The structure that organizes engrams, read and written through one generic
// path (eml_read_object / eml_create_object / eml_update_object, REST
// /object/<object>). Each kind takes only its own fields; an unknown field
// errors with the list of allowed ones. v0.20: users and agents are objects too
// (decision write-command-set); writes go through the object commands.
// v0.23: a run — one session on a task (runs.ts); only its member writes it.

export const OBJECT_KINDS = ['mission', 'workspace', 'entity', 'tag', 'subject', 'user', 'agent', 'run'] as const
export type ObjectKind = typeof OBJECT_KINDS[number]

type Spec = Record<string, FieldSpec>

/** v0.28: a mission's goal — one line (decision via next-brain-schema-collection: 100 characters). */
export const MISSION_GOAL_MAX = 100
export const MISSION_STATUSES = ['active', 'paused', 'done', 'archived'] as const
export const MISSION_MODES = ['ends', 'grows'] as const
export const MILESTONE_STATES = ['open', 'reached', 'dropped'] as const
export const AUTONOMY_LEVELS = ['before', 'after', 'none'] as const

export const OBJECT_FIELDS: Record<ObjectKind, Spec> = {
  mission: {
    id: { kind: 'text' }, name: { kind: 'text', max: 80 },
    status: { kind: 'enum', values: MISSION_STATUSES },
    mode: { kind: 'enum', values: MISSION_MODES },
    goal: { kind: 'text', max: MISSION_GOAL_MAX, notBlank: true }, intent: { kind: 'text', max: 600, notBlank: true },
    kpi: { kind: 'map', keys: {
      label: { kind: 'text', max: 60, notBlank: true }, unit: { kind: 'text', max: 20, notBlank: true },
      start: { kind: 'number' }, value: { kind: 'number' }, target: { kind: 'number' }, due: { kind: 'date' },
    } },
    milestones: { kind: 'map[]', entries: { min: 0, max: 20 }, keys: {
      title: { kind: 'text', max: 120, required: true }, goal: { kind: 'text', max: MISSION_GOAL_MAX, notBlank: true },
      state: { kind: 'enum', values: MILESTONE_STATES, required: true }, due: { kind: 'date' },
    } },
    owner: { kind: 'text' }, agent: { kind: 'text' },
    autonomy: { kind: 'enum', values: AUTONOMY_LEVELS },
    parent_mission: { kind: 'text' }, follows: { kind: 'text' }, started_at: { kind: 'date' },
    status_tracks: { kind: 'text' }, metadata: { kind: 'map' },
  },
  workspace: {
    id: { kind: 'text' }, name: { kind: 'text', max: 80 },
    kind: { kind: 'enum', values: ['repo', 'folder'] },
    repo_url: { kind: 'text' }, description: { kind: 'text', max: 300, notBlank: true },
    status: { kind: 'enum', values: ['active', 'archived'] },
    missions: { kind: 'text[]', entries: { min: 0, max: 50 } },
  },
  entity: {
    id: { kind: 'text' }, name: { kind: 'text' },
    kind: { kind: 'enum', values: ['person', 'org', 'asset'] },
    status: { kind: 'enum', values: ['active', 'archived'] },
    description: { kind: 'text' }, status_tracks: { kind: 'text' }, metadata: { kind: 'map' },
  },
  tag: {
    name: { kind: 'text' }, description: { kind: 'text' },
    status: { kind: 'enum', values: ['active', 'archived'] },
  },
  subject: {
    name: { kind: 'text' }, description: { kind: 'text' },
    status: { kind: 'enum', values: ['active', 'closed'] },
  },
  user: {
    id: { kind: 'text' }, name: { kind: 'text' }, email: { kind: 'text' },
    description: { kind: 'text' }, metadata: { kind: 'map' },
  },
  agent: {
    id: { kind: 'text' }, name: { kind: 'text' }, parent_id: { kind: 'text' },
    domains: { kind: 'text[]' }, description: { kind: 'text' }, metadata: { kind: 'map' },
  },
  run: {
    id: { kind: 'text' }, task_id: { kind: 'text' }, member: { kind: 'text' }, agent: { kind: 'text' },
    origin: { kind: 'enum', values: RUN_ORIGINS }, driver: { kind: 'enum', values: RUN_DRIVERS },
    state: { kind: 'enum', values: RUN_STATES },
    started_at: { kind: 'date' }, last_activity_at: { kind: 'date' }, ended_at: { kind: 'date' },
    end_reason: { kind: 'enum', values: RUN_END_REASONS }, result: { kind: 'text' },
  },
}

/** Fields that cannot be cleared or changed after create. */
export const FIXED_ON_UPDATE: Record<ObjectKind, readonly string[]> = {
  mission: ['id'], workspace: ['id'], entity: ['id'], tag: [], subject: [], user: ['id'], agent: ['id'],
  run: ['id', 'task_id', 'member', 'origin', 'started_at'],
}

export function assertObject(object: unknown): asserts object is ObjectKind {
  if (!(OBJECT_KINDS as readonly unknown[]).includes(object)) {
    throw new Error(`Invalid object: unknown object "${String(object)}". One of ${OBJECT_KINDS.join(', ')}.`)
  }
}

export function checkFields(object: ObjectKind, input: Record<string, unknown>, mode: 'create' | 'update'): void {
  const spec = OBJECT_FIELDS[object]
  const unknown = unknownKeys(input, spec)
  if (unknown.length > 0) {
    const e = unknownFieldsError(object, unknown, Object.keys(spec).filter(k => mode === 'create' || !FIXED_ON_UPDATE[object].includes(k)))
    throw new Error(e.message.replace(/^Invalid engram:/, 'Invalid object:'))
  }
  const problems: string[] = []
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue
    if (v === null) {
      if (k === 'name' || k === 'status' || k === 'kind' || k === 'driver' || k === 'state' || k === 'mode') problems.push(`${k} cannot be cleared.`)
      // v0.28: a mission's goal and KPI are required — they change, they are not removed
      else if (object === 'mission' && (k === 'goal' || k === 'kpi')) problems.push(`a mission's ${k} cannot be cleared — give the new one.`)
      continue
    }
    const p = fieldProblem(k, spec[k], v)
    if (p) problems.push(p)
    else if (spec[k].notBlank && isBlank(v)) problems.push(`${k} must not be blank.`)
  }
  if (mode === 'update') {
    const fixed = FIXED_ON_UPDATE[object].filter(k => input[k] !== undefined)
    if (fixed.length > 0) problems.push(`${fixed.join(', ')} cannot change.`)
  }
  if (problems.length > 0) throw new Error(`Invalid object: ${problems.join(' ')}`)
}

export function diffOf(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, [unknown, unknown]> {
  const diff: Record<string, [unknown, unknown]> = {}
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (k === 'updated_at' || k === 'engram_count') continue
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) diff[k] = [before[k] ?? null, after[k] ?? null]
  }
  return diff
}

/**
 * v0.21: a member of a shared brain as its server knows it from the member
 * set — its handle (null while this device cannot open it yet) and whether it
 * is this device's own member. A shared brain holds no user objects: its
 * users are its members.
 */
export interface SpaceMember {
  handle: string | null
  self: boolean
}

/** An agent that works in a brain: its object's fields, when it has one, and the handles it has written for. */
export interface SpaceAgent {
  id: string
  name: string
  works_for: string[]
  [field: string]: unknown
}

/**
 * Who works in a brain — what eml_read_object lists as users and agents and
 * what a task's assignee_ids may name. A private brain: its user objects, and
 * its agent objects with the agents that have written in it. A shared brain
 * (`members` given): its members, and the agents that have written in it —
 * each with the handles it wrote for.
 */
export function spacePeople(eml: EML, members?: SpaceMember[]): { users: Array<Record<string, unknown>>, agents: SpaceAgent[] } {
  const users = members !== undefined
    ? members.filter(m => m.handle !== null).map(m => ({ id: m.handle as string, name: m.handle as string, ...(m.self ? { self: true } : {}) }))
    : eml.users.list().map(u => ({ ...u, engram_count: scopeCount(eml, `user.${u.id}`) }))
  const agents = new Map<string, SpaceAgent>()
  if (members === undefined) {
    for (const a of eml.agents.list()) agents.set(a.id, { ...a, works_for: [], engram_count: scopeCount(eml, `agent.${a.id}`) })
  }
  for (const { agent, handle } of eml.engrams.writingAgents()) {
    const a = agents.get(agent) ?? { id: agent, name: agent, works_for: [] }
    if (!a.works_for.includes(handle)) a.works_for.push(handle)
    agents.set(agent, a)
  }
  return { users, agents: [...agents.values()].sort((a, b) => a.id.localeCompare(b.id)) }
}

/** The handles a task's assignee_ids may name in a brain: its users and agents (spacePeople). */
export function knownAssignees(eml: EML, members?: SpaceMember[]): Set<string> {
  const { users, agents } = spacePeople(eml, members)
  return new Set([...users.map(u => u.id as string), ...agents.map(a => a.id)])
}

/** How many engrams live in a mission's / entity's scope. */
function scopeCount(eml: EML, scope: string): number {
  return eml.engrams.countInScope(scope)
}

/**
 * Without id: the objects of a kind with their usage (engram count). Archived
 * or closed ones only with a status filter. With id: one object with all its
 * fields, or null.
 */
export function readObject(eml: EML, object: unknown, opts: { id?: string, status?: string, kind?: string, members?: SpaceMember[], latest?: boolean | number } = {}): unknown {
  assertObject(object)
  // v0.23: the newest runs of each task, whatever their state (runs.ts latestPerTask); runs only. true is one per task.
  if (opts.latest !== undefined && opts.latest !== false) {
    if (object !== 'run') throw new Error('Invalid object: latest lists the newest run of each task; it is for runs only.')
    const n = opts.latest === true ? 1 : opts.latest
    if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error('Invalid object: latest is true or a whole number from 1 to 50 (runs per task).')
    return eml.runs.latestPerTask(n)
  }
  // An entity list can be narrowed by kind (person · org · asset); the other objects have none.
  if (opts.kind !== undefined) {
    if (object !== 'entity') throw new Error('Invalid object: kind filters entities only.')
    if (!['person', 'org', 'asset'].includes(opts.kind)) throw new Error('Invalid object: kind is one of person, org, asset.')
  }
  if (opts.id !== undefined) {
    switch (object) {
      case 'mission': {
        const m = eml.missions.get(opts.id)
        // v0.29: one mission comes with its journal
        return m ? { ...m, engram_count: scopeCount(eml, `mission.${m.id}`), journal: eml.engrams.journal({ kind: 'mission', id: m.id }) } : null
      }
      case 'workspace': {
        const w = eml.workspaces.get(opts.id)
        return w ? { ...w, journal: eml.engrams.journal({ kind: 'workspace', id: w.id }) } : null
      }
      case 'entity': {
        const e = eml.entities.get(opts.id)
        return e ? { ...e, engram_count: scopeCount(eml, `entity.${e.id}`) } : null
      }
      case 'tag': return eml.tags.get(slugifyTag(opts.id))
      case 'subject': return eml.subjects.get(opts.id)
      case 'user': return spacePeople(eml, opts.members).users.find(u => u.id === opts.id) ?? null
      case 'agent': return spacePeople(eml, opts.members).agents.find(a => a.id === opts.id) ?? null
      case 'run': return eml.runs.get(opts.id)
    }
  }
  const statuses: Record<ObjectKind, readonly string[]> = {
    mission: MISSION_STATUSES, workspace: ['active', 'archived'], entity: ['active', 'archived'], tag: ['active', 'archived'], subject: ['active', 'closed'],
    user: [], agent: [], run: RUN_STATES,
  }
  if (opts.status !== undefined && !statuses[object].includes(opts.status)) {
    throw new Error(statuses[object].length === 0
      ? `Invalid object: ${object === 'agent' ? 'an' : 'a'} ${object} has no status.`
      : `Invalid object: status for ${object} is one of ${statuses[object].join(', ')}.`)
  }
  switch (object) {
    case 'mission': {
      // done and archived missions only with a status filter
      const all = eml.missions.list(opts.status ? { status: opts.status as 'active' } : undefined)
      return all.filter(m => opts.status || (m.status !== 'archived' && m.status !== 'done')).map(m => ({ ...m, engram_count: scopeCount(eml, `mission.${m.id}`) }))
    }
    case 'workspace':
      return eml.workspaces.list({ status: (opts.status ?? 'active') as 'active' })
    case 'entity':
      return eml.entities.list({ status: (opts.status ?? 'active') as 'active', ...(opts.kind ? { kind: opts.kind as 'person' } : {}) }).map(e => ({ ...e, engram_count: scopeCount(eml, `entity.${e.id}`) }))
    case 'tag':
      return eml.tags.list((opts.status ?? 'active') as 'active')
    case 'subject':
      return eml.subjects.list((opts.status ?? 'active') as 'active')
    case 'user':
      return spacePeople(eml, opts.members).users
    case 'agent':
      return spacePeople(eml, opts.members).agents
    case 'run':
      return eml.runs.list(opts.status ? { state: opts.status as RunState } : {})
  }
}
