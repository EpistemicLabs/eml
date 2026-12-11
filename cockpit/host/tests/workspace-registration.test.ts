import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ProjectRegistry } from '../src/project-registry.js'
import {
  BrainWriteError, type BrainWorkspace, isCockpitFolder, registerWhenLive, registerWorkspace, registerWorkspaces, repoKey, withoutCredentials, workspaceIdFor,
} from '../src/workspace-registration.js'
import { COCKPIT_HOME } from '../src/paths.js'

// Brain schema 28: the cockpit registers the folders its missions run in as workspaces in the brain — the
// brain holds name, kind and repo URL, the path stays in this device's registry (workspace-registration.ts).

/** A stand-in for the brain's workspace objects, with the brain's rule that a repo URL is held once. */
function fakeBrain(start: BrainWorkspace[] = []) {
  const all = start.map((w) => ({ ...w, missions: [...w.missions] }))
  const calls: string[] = []
  return {
    all, calls,
    async list() { calls.push('list'); return all.map((w) => ({ ...w, missions: [...w.missions] })) },
    async create(f: { id: string; name: string; kind: 'repo' | 'folder'; repo_url?: string; missions: string[] }) {
      calls.push(`create ${f.id}`)
      if (f.repo_url && all.some((w) => w.repo_url && repoKey(w.repo_url) === repoKey(f.repo_url!))) throw new Error('held already')
      const w: BrainWorkspace = { id: f.id, name: f.name, kind: f.kind, repo_url: f.repo_url ?? null, status: 'active', missions: [...f.missions] }
      all.push(w)
      return { ...w }
    },
    async setMissions(id: string, missions: string[]) {
      calls.push(`missions ${id} ${missions.join(',')}`)
      const w = all.find((x) => x.id === id)!
      w.missions = [...missions]
      return { ...w }
    },
  }
}

describe('workspace registration', () => {
  let home: string
  beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(), 'eml-ws-'))) })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  const repo = (name: string, origin?: string) => {
    const dir = join(home, name)
    mkdirSync(dir, { recursive: true })
    execFileSync('git', ['init', '-q', dir])
    if (origin) execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin])
    return dir
  }

  it('registers a linked repo once, with its origin URL without credentials, and remembers it in the registry', async () => {
    const registry = new ProjectRegistry(join(home, 'projects.json'))
    const entry = registry.ensureBrain('eml-code', 'EML Code')
    registry.update(entry.projectId, { path: repo('eml', 'https://me:token@github.com/example/eml.git') })
    const brain = fakeBrain()
    expect(await registerWorkspaces({ id: 'main', registry, workspaces: brain as never })).toEqual({ registered: 1, notLive: false })
    expect(brain.all).toEqual([{ id: 'eml', name: 'eml', kind: 'repo', repo_url: 'https://github.com/example/eml.git', status: 'active', missions: ['eml-code'] }])
    expect(registry.get('bp-eml-code')?.workspaceId).toBe('eml')
    // the next start has nothing to do
    expect(await registerWorkspaces({ id: 'main', registry, workspaces: brain as never })).toEqual({ registered: 0, notLive: false })
    expect(brain.calls.filter((c) => c.startsWith('create'))).toEqual(['create eml'])
  })

  it('a second device finds the repo another device registered, by its URL, and only adds its mission', async () => {
    const registry = new ProjectRegistry(join(home, 'projects.json'))
    const entry = registry.ensureBrain('eml-site', 'EML site')
    registry.update(entry.projectId, { path: repo('website', 'git@github.com:example/eml.git') })
    const brain = fakeBrain([{ id: 'eml-repo', name: 'EML repo', kind: 'repo', repo_url: 'git@GitHub.com:example/eml', status: 'active', missions: ['eml-code'] }])
    expect(await registerWorkspace({ registry, workspaces: brain as never }, registry.get('bp-eml-site')!)).toBe('eml-repo')
    expect(brain.all[0].missions).toEqual(['eml-code', 'eml-site'])
    expect(registry.get('bp-eml-site')?.workspaceId).toBe('eml-repo')
  })

  it('a folder without git is a folder workspace; a cockpit-made folder and a folder-only entry are none', async () => {
    const registry = new ProjectRegistry(join(home, 'projects.json'))
    const plain = join(home, 'Customer Notes')
    mkdirSync(plain)
    registry.update(registry.ensureBrain('acme', 'Acme').projectId, { path: plain })
    registry.create(repo('loose'))
    const brain = fakeBrain([{ id: 'customer-notes', name: 'x', kind: 'folder', repo_url: null, status: 'active', missions: [] }])
    await registerWorkspaces({ id: 'main', registry, workspaces: brain as never })
    expect(brain.all.map((w) => [w.id, w.kind, w.missions])).toEqual([['customer-notes', 'folder', []], ['customer-notes-2', 'folder', ['acme']]])
    expect(isCockpitFolder(join(COCKPIT_HOME, 'workspaces', 'acme'))).toBe(true)
    expect(isCockpitFolder(plain)).toBe(false)
  })

  it('leaves an entry of a mission the brain does not have alone', async () => {
    const registry = new ProjectRegistry(join(home, 'projects.json'))
    registry.update(registry.ensureBrain('gone', 'Gone').projectId, { path: repo('gone') })
    registry.update(registry.ensureBrain('here', 'Here').projectId, { path: repo('here') })
    const brain = fakeBrain()
    const projects = { list: async () => [{ id: 'here', name: 'Here', status: 'active' as const, goal: null }] }
    expect(await registerWorkspaces({ id: 'main', registry, workspaces: brain as never, projects })).toEqual({ registered: 1, notLive: false })
    expect(brain.all.map((w) => w.missions)).toEqual([['here']])
  })

  it('a shared brain not live yet: nothing registered, and it is tried again until the brain takes it', async () => {
    const registry = new ProjectRegistry(join(home, 'projects.json'))
    registry.update(registry.ensureBrain('eml-code', 'EML Code').projectId, { path: repo('eml', 'https://github.com/example/eml') })
    const brain = fakeBrain()
    let live = false
    const shared = { ...brain, async create(f: Parameters<typeof brain.create>[0]) {
      if (!live) throw new BrainWriteError(503, 'brain POST /object/workspace → 503: This shared brain is read-only right now')
      return brain.create(f)
    } }
    expect(await registerWorkspaces({ id: 'team', registry, workspaces: shared as never })).toEqual({ registered: 0, notLive: true })
    const lines: string[] = []
    registerWhenLive({ id: 'team', name: 'Team', registry, workspaces: shared as never }, (l) => lines.push(l), { everyMs: 10, tries: 5 })
    await new Promise((r) => setTimeout(r, 25))
    live = true
    await new Promise((r) => setTimeout(r, 60))
    expect(brain.all.map((w) => w.id)).toEqual(['eml'])
    expect(lines).toEqual(['space Team: 1 folder registered as workspace'])
  })

  it('another folder for the mission forgets the workspace of the old one', () => {
    const registry = new ProjectRegistry(join(home, 'projects.json'))
    const entry = registry.ensureBrain('eml-code', 'EML Code')
    registry.update(entry.projectId, { path: repo('one') })
    registry.setWorkspace(entry.projectId, 'one')
    registry.update(entry.projectId, { path: repo('two') })
    expect(registry.get(entry.projectId)?.workspaceId).toBeUndefined()
  })

  it('URLs: credentials go, an scp-like git URL keeps its user; ids step around the taken ones', () => {
    expect(withoutCredentials('https://user:pw@example.com/r.git')).toBe('https://example.com/r.git')
    expect(withoutCredentials('ssh://git:pw@host/r')).toBe('ssh://host/r')
    expect(withoutCredentials('git@github.com:example/r.git')).toBe('git@github.com:example/r.git')
    expect(workspaceIdFor('/x/My Repo!', new Set(['my-repo']))).toBe('my-repo-2')
  })
})
