import {
  Mission, MissionInput, MissionUpdate, Workspace, WorkspaceInput, WorkspaceUpdate, Entity, EntityInput, EntityUpdate, User, UserInput, UserUpdate,
  Agent, AgentInput, AgentUpdate, Tag, TagInput, TagUpdate, Subject, SubjectInput, SubjectUpdate,
} from '../types'
import { slugifyTag } from '../tags'
import { slugifySubject } from '../subjects'
import type Database from 'better-sqlite3'
import type { WriteContext } from './context'
import type { Run, RunRow } from '../runs'

// The rows of the object stores (mission, workspace, entity, user, agent, tag, subject):
// the object commands write them, with the write's one timestamp. The stores
// on EML keep the reads.
//
// v0.21: each table has one row writer that takes the row as stored — the one
// INSERT of that table. create* fill in the write's time and the defaults; the
// cross-brain import passes rows as they are.

export interface MissionRow {
  id: string, name: string, status: string, mode: string, goal: string | null, intent: string | null,
  kpi: string | null, milestones: string | null, owner: string | null, agent: string | null, autonomy: string | null,
  parent_mission: string | null, follows: string | null, started_at: string | null, ended_at: string | null,
  metadata: string | null, status_tracks: string | null, created_at: string, updated_at: string,
}
export interface WorkspaceRow {
  id: string, name: string, kind: string, repo_url: string | null, description: string | null, status: string,
  created_at: string, updated_at: string,
}
export interface MissionWorkspaceRow { mission_id: string, workspace_id: string, created_at: string }
export interface EntityRow {
  id: string, name: string, kind: string, status: string, description: string | null, metadata: string | null,
  status_tracks: string | null, created_at: string, updated_at: string,
}
export interface UserRow {
  id: string, name: string, email: string | null, description: string | null, metadata: string | null,
  created_at: string, updated_at: string,
}
export interface AgentRow {
  id: string, name: string, parent_id: string | null, domains: string | null, description: string | null,
  metadata: string | null, created_at: string,
}
export interface TagRow { id: string, name: string, description: string | null, status: string, created_at: string }
export interface SubjectRow { id: string, name: string, description: string | null, status: string, created_at: string, updated_at: string }

export function insertMissionRow(db: Database.Database, row: MissionRow): void {
  db.prepare(`
    INSERT INTO missions (
      id, name, status, mode, goal, intent, kpi, milestones, owner, agent, autonomy,
      parent_mission, follows, started_at, ended_at, metadata, status_tracks,
      created_at, updated_at
    ) VALUES (@id, @name, @status, @mode, @goal, @intent, @kpi, @milestones, @owner, @agent, @autonomy,
      @parent_mission, @follows, @started_at, @ended_at, @metadata, @status_tracks, @created_at, @updated_at)
  `).run(row)
}

export function insertWorkspaceRow(db: Database.Database, row: WorkspaceRow): void {
  db.prepare(`
    INSERT INTO workspaces (id, name, kind, repo_url, description, status, created_at, updated_at)
    VALUES (@id, @name, @kind, @repo_url, @description, @status, @created_at, @updated_at)
  `).run(row)
}

export function insertMissionWorkspaceRow(db: Database.Database, row: MissionWorkspaceRow): void {
  db.prepare('INSERT INTO mission_workspaces (mission_id, workspace_id, created_at) VALUES (@mission_id, @workspace_id, @created_at)').run(row)
}

export function insertEntityRow(db: Database.Database, row: EntityRow): void {
  db.prepare(`
    INSERT INTO entities (id, name, kind, status, description, metadata, status_tracks, created_at, updated_at)
    VALUES (@id, @name, @kind, @status, @description, @metadata, @status_tracks, @created_at, @updated_at)
  `).run(row)
}

export function insertUserRow(db: Database.Database, row: UserRow): void {
  db.prepare(`
    INSERT INTO users (id, name, email, description, metadata, created_at, updated_at)
    VALUES (@id, @name, @email, @description, @metadata, @created_at, @updated_at)
  `).run(row)
}

export function insertAgentRow(db: Database.Database, row: AgentRow): void {
  db.prepare(`
    INSERT INTO agents (id, name, parent_id, domains, description, metadata, created_at)
    VALUES (@id, @name, @parent_id, @domains, @description, @metadata, @created_at)
  `).run(row)
}

export function insertTagRow(db: Database.Database, row: TagRow): void {
  db.prepare(`INSERT INTO tags (id, name, description, status, created_at) VALUES (@id, @name, @description, @status, @created_at)`).run(row)
}

export function insertSubjectRow(db: Database.Database, row: SubjectRow): void {
  db.prepare(`INSERT INTO subjects (id, name, description, status, created_at, updated_at) VALUES (@id, @name, @description, @status, @created_at, @updated_at)`).run(row)
}

const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v))

export function createMission(ctx: WriteContext, input: MissionInput): Mission {
  const at = ctx.stamp.at
  if (input.parent_mission) {
    ctx.missions.assertNoCycle(input.id, input.parent_mission)
  }
  insertMissionRow(ctx.db, {
    id: input.id,
    name: input.name,
    status: input.status ?? 'active',
    mode: input.mode,
    goal: input.goal ?? null,
    intent: input.intent ?? null,
    kpi: json(input.kpi),
    milestones: json(input.milestones),
    owner: input.owner ?? null,
    agent: input.agent ?? null,
    autonomy: input.autonomy ?? null,
    parent_mission: input.parent_mission ?? null,
    follows: input.follows ?? null,
    started_at: input.started_at ?? null,
    ended_at: input.ended_at ?? null,
    metadata: json(input.metadata),
    status_tracks: input.status_tracks ?? null,
    created_at: at, updated_at: at,
  })
  return ctx.missions.get(input.id)!
}

const MISSION_COLUMNS = ['name', 'status', 'mode', 'goal', 'intent', 'owner', 'agent', 'autonomy', 'parent_mission', 'follows', 'started_at', 'ended_at', 'status_tracks'] as const
const MISSION_JSON_COLUMNS = ['kpi', 'milestones', 'metadata'] as const

export function updateMission(ctx: WriteContext, id: string, patch: MissionUpdate): Mission | null {
  const at = ctx.stamp.at
  const existing = ctx.db.prepare('SELECT * FROM missions WHERE id = ?').get(id) as any
  if (!existing) return null

  if (patch.parent_mission !== undefined && patch.parent_mission !== null) {
    ctx.missions.assertNoCycle(id, patch.parent_mission)
  }

  const fields: string[] = []
  const params: any[] = []
  for (const c of MISSION_COLUMNS) {
    if (patch[c] !== undefined) { fields.push(`${c} = ?`); params.push(patch[c]) }
  }
  for (const c of MISSION_JSON_COLUMNS) {
    if (patch[c] !== undefined) { fields.push(`${c} = ?`); params.push(json(patch[c])) }
  }

  if (fields.length === 0) return ctx.missions.rowToMission(existing)

  fields.push('updated_at = ?')
  params.push(at, id)
  ctx.db.prepare(`UPDATE missions SET ${fields.join(', ')} WHERE id = ?`).run(...params)
  return ctx.missions.get(id)
}

export function createWorkspace(ctx: WriteContext, input: WorkspaceInput): Workspace {
  const at = ctx.stamp.at
  insertWorkspaceRow(ctx.db, {
    id: input.id,
    name: input.name,
    kind: input.kind,
    repo_url: input.repo_url ?? null,
    description: input.description ?? null,
    status: input.status ?? 'active',
    created_at: at, updated_at: at,
  })
  if (input.missions) setWorkspaceMissions(ctx, input.id, input.missions)
  return ctx.workspaces.get(input.id)!
}

export function updateWorkspace(ctx: WriteContext, id: string, patch: WorkspaceUpdate): Workspace | null {
  const existing = ctx.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as any
  if (!existing) return null
  const fields: string[] = []
  const params: any[] = []
  for (const c of ['name', 'kind', 'repo_url', 'description', 'status'] as const) {
    if (patch[c] !== undefined) { fields.push(`${c} = ?`); params.push(patch[c]) }
  }
  const linksChange = patch.missions !== undefined
    && JSON.stringify([...new Set(patch.missions ?? [])].sort()) !== JSON.stringify(ctx.workspaces.missionsOf(id))
  if (linksChange) setWorkspaceMissions(ctx, id, patch.missions ?? [])
  if (fields.length > 0 || linksChange) {
    fields.push('updated_at = ?')
    params.push(ctx.stamp.at, id)
    ctx.db.prepare(`UPDATE workspaces SET ${fields.join(', ')} WHERE id = ?`).run(...params)
  }
  return ctx.workspaces.get(id)
}

/** The missions a workspace serves, replaced as a whole: links that stay keep their created_at. */
function setWorkspaceMissions(ctx: WriteContext, workspaceId: string, missions: readonly string[]): void {
  const want = new Set(missions)
  const have = new Set(ctx.workspaces.missionsOf(workspaceId))
  for (const m of have) {
    if (!want.has(m)) ctx.db.prepare('DELETE FROM mission_workspaces WHERE mission_id = ? AND workspace_id = ?').run(m, workspaceId)
  }
  for (const m of [...want].sort()) {
    if (!have.has(m)) insertMissionWorkspaceRow(ctx.db, { mission_id: m, workspace_id: workspaceId, created_at: ctx.stamp.at })
  }
}

export function createEntity(ctx: WriteContext, input: EntityInput): Entity {
  const at = ctx.stamp.at
  insertEntityRow(ctx.db, {
    id: input.id,
    name: input.name,
    kind: input.kind,
    status: input.status ?? 'active',
    description: input.description ?? null,
    metadata: input.metadata ? JSON.stringify(input.metadata) : null,
    status_tracks: input.status_tracks ?? null,
    created_at: at, updated_at: at,
  })
  return ctx.entities.get(input.id)!
}

export function updateEntity(ctx: WriteContext, id: string, patch: EntityUpdate): Entity | null {
  const at = ctx.stamp.at
  const existing = ctx.db.prepare('SELECT * FROM entities WHERE id = ?').get(id) as any
  if (!existing) return null

  const fields: string[] = []
  const params: any[] = []

  if (patch.name !== undefined)        { fields.push('name = ?');        params.push(patch.name) }
  if (patch.kind !== undefined)        { fields.push('kind = ?');        params.push(patch.kind) }
  if (patch.description !== undefined) { fields.push('description = ?'); params.push(patch.description) }
  if (patch.status !== undefined)      { fields.push('status = ?');      params.push(patch.status) }
  if (patch.metadata !== undefined)    { fields.push('metadata = ?');    params.push(patch.metadata === null ? null : JSON.stringify(patch.metadata)) }
  if (patch.status_tracks !== undefined) { fields.push('status_tracks = ?'); params.push(patch.status_tracks) }

  if (fields.length === 0) return ctx.entities.rowToEntity(existing)

  fields.push('updated_at = ?')
  params.push(at, id)
  ctx.db.prepare(`UPDATE entities SET ${fields.join(', ')} WHERE id = ?`).run(...params)
  return ctx.entities.get(id)
}

export function createUser(ctx: WriteContext, input: UserInput): User {
  const at = ctx.stamp.at
  insertUserRow(ctx.db, {
    id: input.id,
    name: input.name,
    email: input.email ?? null,
    description: input.description ?? null,
    metadata: input.metadata ? JSON.stringify(input.metadata) : null,
    created_at: at, updated_at: at,
  })
  return ctx.users.get(input.id)!
}

export function updateUser(ctx: WriteContext, id: string, patch: UserUpdate): User | null {
  const at = ctx.stamp.at
  const existing = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any
  if (!existing) return null

  const fields: string[] = []
  const params: any[] = []

  if (patch.name !== undefined)              { fields.push('name = ?');              params.push(patch.name) }
  if (patch.email !== undefined)             { fields.push('email = ?');             params.push(patch.email) }
  if (patch.description !== undefined)       { fields.push('description = ?');       params.push(patch.description) }
  if (patch.metadata !== undefined)          { fields.push('metadata = ?');          params.push(JSON.stringify(patch.metadata)) }

  if (fields.length === 0) return ctx.users.rowToUser(existing)

  fields.push('updated_at = ?')
  params.push(at, id)
  ctx.db.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).run(...params)
  return ctx.users.get(id)
}

export function createAgent(ctx: WriteContext, input: AgentInput): Agent {
  const at = ctx.stamp.at
  insertAgentRow(ctx.db, {
    id: input.id,
    name: input.name,
    parent_id: input.parent_id ?? null,
    domains: input.domains ? JSON.stringify(input.domains) : null,
    description: input.description ?? null,
    metadata: input.metadata ? JSON.stringify(input.metadata) : null,
    created_at: at,
  })
  return ctx.agents.get(input.id)!
}

export function updateAgent(ctx: WriteContext, id: string, patch: AgentUpdate): Agent | null {
  const existing = ctx.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as any
  if (!existing) return null

  const fields: string[] = []
  const params: any[] = []

  if (patch.name !== undefined)              { fields.push('name = ?');              params.push(patch.name) }
  if (patch.parent_id !== undefined)         { fields.push('parent_id = ?');         params.push(patch.parent_id) }
  if (patch.domains !== undefined)           { fields.push('domains = ?');           params.push(JSON.stringify(patch.domains)) }
  if (patch.description !== undefined)       { fields.push('description = ?');       params.push(patch.description) }
  if (patch.metadata !== undefined)          { fields.push('metadata = ?');          params.push(JSON.stringify(patch.metadata)) }

  if (fields.length === 0) return ctx.agents.rowToAgent(existing)

  params.push(id)
  ctx.db.prepare(`UPDATE agents SET ${fields.join(', ')} WHERE id = ?`).run(...params)
  return ctx.agents.get(id)
}

/**
 * Register a tag. The slug id is derived from `name`. Re-creating an existing
 * slug is a no-op that returns the existing tag (reuse, not duplicate) — this
 * is what lets the write-side recall-first discipline stay cheap.
 */
export function createTag(ctx: WriteContext, input: TagInput): Tag {
  const at = ctx.stamp.at
  const id = slugifyTag(input.name)
  if (!id) {
    throw new Error(
      `invalid tag name "${input.name}" — must contain at least one letter or digit`
    )
  }
  const existing = ctx.tags.get(id)
  if (existing) return existing
  insertTagRow(ctx.db, { id, name: input.name.trim(), description: input.description ?? null, status: 'active', created_at: at })
  return ctx.tags.get(id)!
}

/**
 * v0.19: rename (the id stays), describe, archive or restore. An archived tag
 * stays on the engrams that carry it but cannot be assigned anew.
 */
export function updateTag(ctx: WriteContext, id: string, patch: TagUpdate): Tag | null {
  if (!ctx.tags.exists(id)) return null
  const fields: string[] = []
  const params: unknown[] = []
  if (patch.name !== undefined) {
    if (!patch.name.trim()) throw new Error('invalid tag name — must not be empty')
    fields.push('name = ?'); params.push(patch.name.trim())
  }
  if (patch.description !== undefined) { fields.push('description = ?'); params.push(patch.description) }
  if (patch.status !== undefined) {
    if (patch.status !== 'active' && patch.status !== 'archived') throw new Error('invalid tag status — active or archived')
    fields.push('status = ?'); params.push(patch.status)
  }
  if (fields.length > 0) ctx.db.prepare(`UPDATE tags SET ${fields.join(', ')} WHERE id = ?`).run(...params, id)
  return ctx.tags.get(id)
}

/**
 * Register a subject. The slug id is derived from `name`. Re-creating an
 * existing slug is a no-op that returns the existing subject (reuse, not
 * duplicate) — it neither reopens a closed subject nor overwrites its description.
 */
export function createSubject(ctx: WriteContext, input: SubjectInput): Subject {
  const at = ctx.stamp.at
  const id = slugifySubject(input.name)
  if (!id) {
    throw new Error(
      `invalid subject name "${input.name}" — must contain at least one letter or digit`
    )
  }
  const existing = ctx.subjects.get(id)
  if (existing) return existing
  insertSubjectRow(ctx.db, { id, name: input.name.trim(), description: input.description ?? null, status: 'active', created_at: at, updated_at: at })
  return ctx.subjects.get(id)!
}

/**
 * Update name / description / status (close or reopen). The id (slug) is
 * stable — renaming changes the display name only, never the reference.
 * Throws on an unknown subject.
 */
export function updateSubject(ctx: WriteContext, id: string, patch: SubjectUpdate): Subject {
  const at = ctx.stamp.at
  const slug = slugifySubject(id)
  if (!ctx.subjects.exists(slug)) throw new Error(`subject "${id}" not found`)
  const fields: string[] = []
  const params: any[] = []
  if (patch.name !== undefined) {
    const name = patch.name.trim()
    if (!name) throw new Error('subject name must not be empty')
    fields.push('name = ?'); params.push(name)
  }
  if (patch.description !== undefined) { fields.push('description = ?'); params.push(patch.description) }
  if (patch.status !== undefined) {
    if (patch.status !== 'active' && patch.status !== 'closed') {
      throw new Error(`invalid subject status "${patch.status}" — must be active or closed`)
    }
    fields.push('status = ?'); params.push(patch.status)
  }
  if (fields.length > 0) {
    fields.push('updated_at = ?')
    ctx.db.prepare(`UPDATE subjects SET ${fields.join(', ')} WHERE id = ?`).run(...params, at, slug)
  }
  return ctx.subjects.get(slug)!
}

/** v0.23: the one INSERT of the runs table. */
export function insertRunRow(db: Database.Database, row: RunRow): void {
  db.prepare(`
    INSERT INTO runs (id, task_id, member, agent, origin, driver, state, started_at, last_activity_at, ended_at, end_reason, result, created_at, updated_at)
    VALUES (@id, @task_id, @member, @agent, @origin, @driver, @state, @started_at, @last_activity_at, @ended_at, @end_reason, @result, @created_at, @updated_at)
  `).run(row)
}

/** v0.23: a run's changeable columns; null clears one. */
export type RunPatch = Partial<Pick<Run, 'agent' | 'driver' | 'state' | 'last_activity_at' | 'ended_at' | 'end_reason' | 'result'>>
export function updateRunRow(ctx: WriteContext, id: string, patch: RunPatch): void {
  const fields: string[] = []
  const params: unknown[] = []
  for (const k of ['agent', 'driver', 'state', 'last_activity_at', 'ended_at', 'end_reason', 'result'] as const) {
    if (patch[k] !== undefined) { fields.push(`${k} = ?`); params.push(patch[k]) }
  }
  if (fields.length === 0) return
  fields.push('updated_at = ?')
  ctx.db.prepare(`UPDATE runs SET ${fields.join(', ')} WHERE id = ?`).run(...params, ctx.stamp.at, id)
}
