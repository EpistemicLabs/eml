/**
 * Workspaces in the brain (brain schema 28, decision missions-replace-projects-with-workspaces; Dominik
 * 2026-12-09: option A). The brain holds what every device knows of a repo or folder a mission works in —
 * name, kind, the repo's URL — and which missions it serves. Where it lies on this device, whether the agent
 * CLIs trust it and the session folder stay here, in the space's folder registry (project-registry.ts), whose
 * entry names the workspace it is (workspaceId).
 *
 * The cockpit registers a folder once it is a mission's: after the update that brought schema 28 (every
 * linked folder the registry has), and whenever a folder is linked. A repo another device registered
 * already is found by its URL and linked to, not made twice (the brain refuses a second workspace with the
 * same URL). A folder the cockpit made for its own sessions is no workspace. Nothing here changes a session's
 * working folder; failures are logged and tried again at the next start or link.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import type { BrainSpace } from './brain-space.js'
import { COCKPIT_HOME } from './paths.js'
import type { ProjectEntry } from './project-registry.js'

const run = promisify(execFile)

export interface BrainWorkspace {
  id: string
  name: string
  kind: 'repo' | 'folder'
  repo_url: string | null
  status: 'active' | 'archived'
  missions: string[]
}

/** A non-2xx answer of the brain; 503 is a shared brain not connected to its relay yet (it takes no write). */
export class BrainWriteError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

/** The brain's workspace objects over loopback + Bearer, like the project list (brain-projects.ts). */
export class BrainWorkspacesClient {
  constructor(private loopbackUrl: string, private token: string) {}

  private async call(method: string, route: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`${this.loopbackUrl}${route}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const text = await res.text()
    const parsed = text ? JSON.parse(text) as Record<string, unknown> : {}
    if (!res.ok) throw new BrainWriteError(res.status, `brain ${method} ${route} → ${res.status}${typeof parsed.error === 'string' ? `: ${parsed.error}` : ''}`)
    return parsed
  }

  /** Every workspace, archived ones too. */
  async list(): Promise<BrainWorkspace[]> {
    const [active, archived] = await Promise.all(['active', 'archived'].map((s) => this.call('GET', `/object/workspace?status=${s}`)))
    return [...((active as { objects?: BrainWorkspace[] }).objects ?? []), ...((archived as { objects?: BrainWorkspace[] }).objects ?? [])]
  }

  async create(fields: { id: string; name: string; kind: 'repo' | 'folder'; repo_url?: string; missions: string[] }): Promise<BrainWorkspace> {
    return ((await this.call('POST', '/object/workspace', fields)) as { object: BrainWorkspace }).object
  }

  async setMissions(id: string, missions: string[]): Promise<BrainWorkspace> {
    return ((await this.call('PUT', `/object/workspace/${encodeURIComponent(id)}`, { missions })) as { object: BrainWorkspace }).object
  }
}

/** A repo URL as the brain may hold it: without a user name, password or token (`git@host:path` keeps its git user). */
export function withoutCredentials(url: string): string {
  const u = url.trim()
  if (/^(https?|ssh):\/\//i.test(u)) {
    try {
      const parsed = new URL(u)
      parsed.username = ''
      parsed.password = ''
      return parsed.toString().replace(/\/$/, '')
    } catch { return u }
  }
  return u
}

/** A repo URL as a comparison key: lower case, without a trailing slash or .git (core workspaces.ts repoKey). */
export function repoKey(url: string): string {
  // trailing slashes cut in a loop: a regex on them is slow on input of many slashes
  let key = url.trim().toLowerCase()
  while (key.endsWith('/')) key = key.slice(0, -1)
  return key.endsWith('.git') ? key.slice(0, -4) : key
}

/** The folder's origin URL without credentials, or null: not a git repo, no origin, git missing or slow. */
export async function originOf(dir: string): Promise<string | null> {
  if (!fs.existsSync(path.join(dir, '.git'))) return null
  try {
    const { stdout } = await run('git', ['-C', dir, 'remote', 'get-url', 'origin'], { timeout: 3000 })
    const url = stdout.trim()
    return url ? withoutCredentials(url) : null
  } catch {
    return null
  }
}

/** A folder the cockpit made itself (inside its home): its sessions' folder, no workspace of the user's. */
export function isCockpitFolder(dir: string): boolean {
  const rel = path.relative(COCKPIT_HOME, dir)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** An id the brain does not have yet, from the folder's name (letters, digits, - and _). */
export function workspaceIdFor(dir: string, taken: ReadonlySet<string>): string {
  const base = path.basename(dir).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'workspace'
  let id = base
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
  return id
}

/**
 * Registers the folder of one mission's registry entry as a workspace of that mission: the workspace this device
 * knows it as, else the one another device registered for the same repo, else a new one. Returns its id, or null
 * when the entry has no folder of the user's.
 */
export async function registerWorkspace(space: Pick<BrainSpace, 'registry'> & { workspaces: BrainWorkspacesClient }, entry: ProjectEntry, known?: BrainWorkspace[]): Promise<string | null> {
  if (entry.kind !== 'brain' || !entry.brainProjectId || !entry.path || isCockpitFolder(entry.path)) return null
  const mission = entry.brainProjectId
  const all = known ?? await space.workspaces.list()
  const repoUrl = await originOf(entry.path)
  const found = (entry.workspaceId ? all.find((w) => w.id === entry.workspaceId) : undefined)
    ?? (repoUrl ? all.find((w) => w.repo_url !== null && repoKey(w.repo_url) === repoKey(repoUrl)) : undefined)
  let workspace: BrainWorkspace
  if (found) {
    workspace = found.missions.includes(mission) ? found : await space.workspaces.setMissions(found.id, [...found.missions, mission])
    all.splice(all.indexOf(found), 1, workspace)
  } else {
    const id = workspaceIdFor(entry.path, new Set(all.map((w) => w.id)))
    workspace = await space.workspaces.create({
      id, name: path.basename(entry.path), kind: repoUrl ? 'repo' : 'folder', ...(repoUrl ? { repo_url: repoUrl } : {}), missions: [mission],
    })
    all.push(workspace)
  }
  if (entry.workspaceId !== workspace.id) space.registry.setWorkspace(entry.projectId, workspace.id)
  return workspace.id
}

/** Every linked folder of the space's registry that is not registered yet (at start, after the update to schema 28). */
/**
 * What a registration run did: how many folders it registered, and whether the brain took no write yet (a
 * shared brain not connected to its relay answers 503) — then the caller tries again once it is live.
 */
export interface Registered { registered: number; notLive: boolean }

export async function registerWorkspaces(space: Pick<BrainSpace, 'registry' | 'id'> & { workspaces: BrainWorkspacesClient, projects?: Pick<BrainSpace['projects'], 'list'> }): Promise<Registered> {
  let pending = space.registry.list().filter((e) => e.kind === 'brain' && e.brainProjectId && e.path && !e.workspaceId && !isCockpitFolder(e.path))
  if (pending.length === 0) return { registered: 0, notLive: false }
  // an entry of a mission the brain does not have (gone, or a copied brain) waits: the brain would refuse it
  if (space.projects) {
    const missions = new Set((await space.projects.list()).map((m) => m.id))
    pending = pending.filter((e) => missions.has(e.brainProjectId as string))
    if (pending.length === 0) return { registered: 0, notLive: false }
  }
  const known = await space.workspaces.list()
  let registered = 0
  for (const entry of pending) {
    try {
      if (await registerWorkspace(space, entry, known)) registered++
    } catch (err) {
      // a shared brain not live yet takes none of them: the caller tries again later, without a line per folder
      if (err instanceof BrainWriteError && err.status === 503) return { registered, notLive: true }
      console.log(`[workspaces] ${space.id}: ${entry.projectId} not registered: ${(err as Error).message}`)
    }
  }
  return { registered, notLive: false }
}

/**
 * registerWorkspaces, again every `everyMs` while the space's shared brain is not live yet (after a start the
 * relay connects a little later), up to `tries` times. A private brain is done after one run.
 */
export function registerWhenLive(
  space: Parameters<typeof registerWorkspaces>[0] & { name: string },
  log: (line: string) => void,
  opts: { everyMs?: number, tries?: number } = {},
): void {
  const everyMs = opts.everyMs ?? 60_000
  let left = opts.tries ?? 60
  const run = () => {
    left--
    registerWorkspaces(space)
      .then(({ registered, notLive }) => {
        if (registered > 0) log(`space ${space.name}: ${registered} folder${registered === 1 ? '' : 's'} registered as workspace${registered === 1 ? '' : 's'}`)
        if (notLive && left > 0) setTimeout(run, everyMs).unref?.()
        else if (notLive) log(`space ${space.name}: workspaces not registered — its shared brain did not go live; the next start tries again`)
      })
      .catch((err: Error) => log(`space ${space.name}: workspaces not registered: ${err.message}`))
  }
  run()
}
