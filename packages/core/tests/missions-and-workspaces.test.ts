import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { EML, CommandError, aliasScope, aliasCommandInput, legacyNamesIn, readObject, renderBrainStateMarkdown, repoUrlProblem } from '../src'
import { validNote, validTask, writes } from './fixtures'

// Schema 28 (decision missions-replace-projects-with-workspaces): the mission
// replaces the project, the workspace holds the repos and folders missions work
// in, the project names work as aliases on the way in, and a closed task waits
// on nobody (next-brain-schema-collection C7).

const create = (eml: EML, object: string, fields: Record<string, unknown>) =>
  eml.apply({ name: 'object.create', input: { object, fields } }).object as any
const update = (eml: EML, object: string, id: string, patch: Record<string, unknown>) =>
  eml.apply({ name: 'object.update', input: { object, id, patch } }).object as any
const refusal = (f: () => unknown): CommandError => {
  try { f() } catch (e) { return e as CommandError }
  throw new Error('not refused')
}

describe('missions', () => {
  let eml: EML
  beforeEach(() => { eml = new EML({ dbPath: ':memory:', namespace: 'test' }) })
  afterEach(() => eml.close())

  it('a new mission needs a goal, a KPI and a mode — the answer names all that is missing', () => {
    const err = refusal(() => create(eml, 'mission', { name: 'Launch' }))
    expect(err.code).toBe('INVALID')
    expect(err.message).toBe('Invalid object: a new mission needs goal (what is true when it is reached, one line), ' +
      'kpi (a number with a target, or at least a target date due), mode (ends: done when its goal is reached · grows: ongoing, milestone by milestone).')
  })

  it('a goal is one line of at most 100 characters; a KPI measures: a target, a target date, or both', () => {
    const base = { name: 'Launch', mode: 'ends', kpi: { due: '2027-03-31' } }
    expect(refusal(() => create(eml, 'mission', { ...base, goal: 'x'.repeat(101) })).message).toMatch(/goal is at most 100 characters/)
    expect(refusal(() => create(eml, 'mission', { ...base, goal: 'live', kpi: { label: 'users' } })).message).toMatch(/a KPI needs target .* or due/)
    expect(refusal(() => create(eml, 'mission', { ...base, goal: 'live', kpi: { target: '1000' } })).message).toMatch(/kpi\.target must be a number/)
    const m = create(eml, 'mission', { ...base, goal: 'the beta is live', kpi: { label: 'Testers', value: 3, target: 20, due: '2027-03-31' } })
    expect(m).toMatchObject({ id: 'launch', mode: 'ends', status: 'active', goal: 'the beta is live', kpi: { label: 'Testers', value: 3, target: 20, due: '2027-03-31' }, workspaces: [] })
  })

  it('goal and KPI change, they are not cleared; done is for a mission that ends and sets ended_at', () => {
    create(eml, 'mission', { name: 'Grow', goal: '1,000 users', kpi: { target: 1000 }, mode: 'grows' })
    expect(refusal(() => update(eml, 'mission', 'grow', { goal: null })).message).toMatch(/a mission's goal cannot be cleared/)
    expect(refusal(() => update(eml, 'mission', 'grow', { kpi: null })).message).toMatch(/a mission's kpi cannot be cleared/)
    expect(refusal(() => update(eml, 'mission', 'grow', { status: 'done' })).message).toMatch(/only a mission with mode ends is done/)
    // a growing mission moves on: the next milestone as its goal
    expect(update(eml, 'mission', 'grow', { goal: '10,000 users', kpi: { value: 1000, target: 10000 }, milestones: [{ title: '1,000 users', state: 'reached' }] }))
      .toMatchObject({ goal: '10,000 users', kpi: { value: 1000, target: 10000 }, milestones: [{ title: '1,000 users', state: 'reached' }] })
    const done = update(eml, 'mission', 'grow', { mode: 'ends', status: 'done' })
    expect(done).toMatchObject({ status: 'done', ended_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) })
    expect(update(eml, 'mission', 'grow', { status: 'active' }).ended_at).toBeNull()
  })

  it('sub-missions and follow-ups name missions of this brain, never the mission itself', () => {
    const base = { goal: 'g', kpi: { due: '2027-01-01' }, mode: 'grows' }
    create(eml, 'mission', { ...base, name: 'Top' })
    expect(create(eml, 'mission', { ...base, name: 'Sub', parent_mission: 'top' }).parent_mission).toBe('top')
    expect(refusal(() => create(eml, 'mission', { ...base, name: 'Lost', parent_mission: 'nowhere' })).message).toMatch(/parent_mission: mission "nowhere" does not exist/)
    expect(create(eml, 'mission', { ...base, name: 'Next', follows: 'sub' }).follows).toBe('sub')
    expect(refusal(() => update(eml, 'mission', 'next', { follows: 'next' })).message).toMatch(/follows cannot be the mission itself/)
    expect(refusal(() => update(eml, 'mission', 'top', { parent_mission: 'sub' })).message).toMatch(/Mission cycle/)
  })

  it('lists active and paused missions by default, done and archived ones with a status filter', () => {
    const base = { goal: 'g', kpi: { due: '2027-01-01' }, mode: 'ends' }
    create(eml, 'mission', { ...base, name: 'A' })
    create(eml, 'mission', { ...base, name: 'B' })
    update(eml, 'mission', 'b', { status: 'done' })
    expect((readObject(eml, 'mission') as any[]).map(m => m.id)).toEqual(['a'])
    expect((readObject(eml, 'mission', { status: 'done' }) as any[]).map(m => m.id)).toEqual(['b'])
  })
})

describe('workspaces', () => {
  let eml: EML
  beforeEach(() => {
    eml = new EML({ dbPath: ':memory:', namespace: 'test' })
    for (const name of ['Code', 'Outreach']) create(eml, 'mission', { name, goal: 'g', kpi: { due: '2027-01-01' }, mode: 'grows' })
  })
  afterEach(() => eml.close())

  it('a workspace serves many missions and a mission uses many workspaces', () => {
    const site = create(eml, 'workspace', { name: 'Website', kind: 'repo', repo_url: 'git@github.com:example/site.git', missions: ['code', 'outreach'] })
    create(eml, 'workspace', { name: 'Repo', kind: 'repo', repo_url: 'https://github.com/example/repo', missions: ['code'] })
    expect(site).toMatchObject({ id: 'website', kind: 'repo', status: 'active', missions: ['code', 'outreach'] })
    expect(eml.missions.get('code')!.workspaces).toEqual(['repo', 'website'])
    expect(eml.missions.get('outreach')!.workspaces).toEqual(['website'])
    expect(update(eml, 'workspace', 'website', { missions: ['outreach'] }).missions).toEqual(['outreach'])
    expect(eml.missions.get('code')!.workspaces).toEqual(['repo'])
    expect(eml.workspaces.list({ mission: 'outreach' }).map(w => w.id)).toEqual(['website'])
  })

  it('eml_show of a mission names its goal, KPI, mode, intent and active workspaces', () => {
    update(eml, 'mission', 'code', { kpi: { label: 'Tests', value: 900, target: 1000 }, intent: 'the brain behind every agent' })
    create(eml, 'workspace', { name: 'Repo', kind: 'repo', repo_url: 'https://github.com/example/repo', missions: ['code'] })
    const md = renderBrainStateMarkdown(eml.engrams.buildBrainState('mission.code'))
    expect(md).toContain('## Mission\n- Goal: g\n- KPI: Tests 900 / 1000 · mode grows · active\n- Intent: the brain behind every agent\n- Workspaces: Repo (https://github.com/example/repo)')
  })

  it('a repo URL carries no credentials and is held by one workspace — a second device finds the first one', () => {
    expect(refusal(() => create(eml, 'workspace', { name: 'Leak', kind: 'repo', repo_url: 'https://me:token@github.com/example/repo.git' })).message).toMatch(/must not carry a user name, password or token/)
    expect(refusal(() => create(eml, 'workspace', { name: 'Leak', kind: 'repo', repo_url: 'ssh://me:pw@host/repo' })).message).toMatch(/must not carry a password/)
    expect(refusal(() => create(eml, 'workspace', { name: 'Odd', kind: 'repo', repo_url: '/Users/someone/repo' })).message).toMatch(/is an https, ssh or git@host:path URL/)
    create(eml, 'workspace', { name: 'Repo', kind: 'repo', repo_url: 'https://github.com/example/repo.git' })
    expect(refusal(() => create(eml, 'workspace', { name: 'Again', kind: 'repo', repo_url: 'https://GitHub.com/example/repo/' })).message).toMatch(/workspace "repo" holds this repo already/)
    expect(eml.workspaces.byRepoUrl('https://github.com/example/repo').map(w => w.id)).toEqual(['repo'])
    expect(repoUrlProblem('git@github.com:example/repo.git')).toBeNull()
  })

  it('a workspace needs a kind; its missions exist', () => {
    expect(refusal(() => create(eml, 'workspace', { name: 'Loose' })).message).toMatch(/a workspace needs kind/)
    expect(refusal(() => create(eml, 'workspace', { name: 'Loose', kind: 'folder', missions: ['nowhere'] })).message).toMatch(/missions: "nowhere" does not exist/)
  })
})

describe('the project names as aliases', () => {
  let eml: EML
  beforeEach(() => { eml = new EML({ dbPath: ':memory:', namespace: 'test' }) })
  afterEach(() => eml.close())

  it('object project, parent_project and description work on the way in; the answer names the mission', () => {
    const top = create(eml, 'project', { name: 'Top', description: 'why it exists', goal: 'g', kpi: { due: '2027-01-01' }, mode: 'grows' })
    expect(top).toMatchObject({ id: 'top', intent: 'why it exists' })
    expect(create(eml, 'project', { name: 'Sub', parent_project: 'top', goal: 'g', kpi: { due: '2027-01-01' }, mode: 'grows' }).parent_mission).toBe('top')
    expect(update(eml, 'project', 'sub', { description: 'changed' }).intent).toBe('changed')
  })

  it('a scope project.<id> lands in mission.<id> on every write that names a scope', () => {
    create(eml, 'mission', { name: 'Code', goal: 'g', kpi: { due: '2027-01-01' }, mode: 'grows' })
    const note = writes(eml).store(validNote({ scope: 'project.code' }))
    expect(note.scope).toBe('mission.code')
    const task = writes(eml).store(validTask({ scope: 'global' }))
    expect(writes(eml).trackTask(task.id, { scope: 'project.code' })!.scope).toBe('mission.code')
    const other = writes(eml).store(validNote({ scope: 'global', title: 'other' }))
    expect(writes(eml).update(other.id, { scope: 'project.code' })!.scope).toBe('mission.code')
  })

  it('rewrites only the project names, and says which old names a call used', () => {
    expect(aliasScope('project.x')).toBe('mission.x')
    expect(aliasScope('agent.projectx')).toBe('agent.projectx')
    const input = { object: 'entity', fields: { description: 'kept' } }
    expect(aliasCommandInput('object.create', input)).toBe(input)
    expect(legacyNamesIn({ scope: 'project.x', object: 'project' })).toEqual(['project.x is now mission.x', 'object project is now object mission'])
  })
})

describe('a closed task waits on nobody (C7)', () => {
  let eml: EML
  beforeEach(() => { eml = new EML({ dbPath: ':memory:', namespace: 'test' }) })
  afterEach(() => eml.close())

  it('closing clears the waits, reopening starts without them, and a reopen may name new ones', () => {
    const task = writes(eml).store(validTask({ scope: 'global', status: 'active' }))
    writes(eml).trackTask(task.id, { waits: [{ id: 'w1', who: 'ada', why: 'which way?' }] })
    const closed = writes(eml).trackTask(task.id, { status: 'resolved', outcome: 'done', text: 'done' })!
    expect(closed.properties?.waits).toBeUndefined()
    expect(closed.properties?.waiting_on).toBeUndefined()
    const reopened = writes(eml).trackTask(task.id, { status: 'active', text: 'again', waits: [{ id: 'w2', who: 'ada', why: 'and now?' }] })!
    expect(reopened.properties?.waits).toEqual([expect.objectContaining({ id: 'w2' })])
    expect(refusal(() => writes(eml).trackTask(task.id, { status: 'resolved', outcome: 'done', text: 'done', waits: [{ id: 'w3', who: 'ada' }] })).message)
      .toMatch(/a closed task waits on nobody/)
  })
})
