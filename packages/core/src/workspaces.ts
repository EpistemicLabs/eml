import Database from 'better-sqlite3'
import type { Workspace } from './types'

// --- Workspaces (v0.28) ------------------------------------------------------------
//
// A repo or folder missions work in (decision
// missions-replace-projects-with-workspaces), as every device knows it: its
// name, kind and — for a repo — the URL it is cloned from. Where it lies on a
// device, whether the agent CLIs trust it and the session folder are that
// device's cockpit's (its folder registry): a path is not the same on two
// devices, so it never enters the brain. Missions and workspaces link many to
// many (mission_workspaces); the workspace object's missions field writes the
// links.

export class WorkspaceStore {
  constructor(private db: Database.Database) {}

  get(id: string): Workspace | null {
    const row = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as any
    return row ? this.rowToWorkspace(row) : null
  }

  list(filters?: { status?: 'active' | 'archived', mission?: string }): Workspace[] {
    const where: string[] = []
    const params: unknown[] = []
    if (filters?.status) { where.push('status = ?'); params.push(filters.status) }
    if (filters?.mission) { where.push('id IN (SELECT workspace_id FROM mission_workspaces WHERE mission_id = ?)'); params.push(filters.mission) }
    const sql = `SELECT * FROM workspaces${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY name COLLATE NOCASE, id`
    return (this.db.prepare(sql).all(...params) as any[]).map(r => this.rowToWorkspace(r))
  }

  exists(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(id)
  }

  /** The workspaces with this repo URL (compared without a trailing .git or slash, ignoring case). */
  byRepoUrl(url: string): Workspace[] {
    const key = repoKey(url)
    return (this.db.prepare('SELECT * FROM workspaces WHERE repo_url IS NOT NULL ORDER BY id').all() as any[])
      .filter(r => repoKey(r.repo_url) === key)
      .map(r => this.rowToWorkspace(r))
  }

  /** The ids of the missions that work in a workspace, in id order. */
  missionsOf(id: string): string[] {
    return (this.db.prepare('SELECT mission_id FROM mission_workspaces WHERE workspace_id = ? ORDER BY mission_id').all(id) as Array<{ mission_id: string }>)
      .map(r => r.mission_id)
  }

  rowToWorkspace(row: any): Workspace {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      repo_url: row.repo_url ?? null,
      description: row.description ?? null,
      status: row.status,
      missions: this.missionsOf(row.id),
      created_at: row.created_at,
      updated_at: row.updated_at,
    }
  }
}

/** A repo URL as a comparison key: lower case, without a trailing slash or .git. */
export function repoKey(url: string): string {
  // trailing slashes cut in a loop: a regex on them is slow on input of many slashes
  let key = url.trim().toLowerCase()
  while (key.endsWith('/')) key = key.slice(0, -1)
  return key.endsWith('.git') ? key.slice(0, -4) : key
}

/**
 * A repo URL a workspace may hold: http(s), ssh or scp-like git URLs, without
 * credentials in it (a token or password in a URL would land in every
 * member's brain). Returns the problem, or null.
 */
export function repoUrlProblem(url: string): string | null {
  const u = url.trim()
  if (u === '') return 'repo_url must not be blank.'
  if (u.length > 300) return `repo_url is at most 300 characters (got ${u.length}).`
  if (/^https?:\/\//i.test(u)) {
    let parsed: URL
    try { parsed = new URL(u) } catch { return 'repo_url is not a valid URL.' }
    if (parsed.password || parsed.username) return 'repo_url must not carry a user name, password or token — give the URL without them.'
    return null
  }
  if (/^ssh:\/\/[^@/]*:[^@/]*@/i.test(u)) return 'repo_url must not carry a password — give the URL without it.'
  if (/^ssh:\/\/[^\s]+$/i.test(u) ||/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/.test(u)) return null
  return 'repo_url is an https, ssh or git@host:path URL.'
}
