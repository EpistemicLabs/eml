import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { EML, CURRENT_BRAIN_SCHEMA_VERSION, hygieneCheck, missionBlock } from '../src'
import { applyMigration } from '../src/database'
import { verify } from '../src/log/rebuild'
import { stateDump, stateHash } from '../src/log/snapshot'
import { validNote, writes } from './fixtures'

// Schema 28 (missions and workspaces; decision missions-replace-projects-with-workspaces):
// every project becomes a mission with mode grows (description → intent,
// parent_project → parent_mission), a KPI the cockpit kept in the metadata moves
// into kpi, every scope project.<id> becomes mission.<id> in engrams and the
// search index, the workspace tables start empty, and a closed task loses its
// waits. Neither rev nor updated_at changes, every device derives the same rows,
// and the runner writes the checkpoint a rebuild at 28 starts from.

const NOW = '2026-12-09T12:00:00.000Z'
const AT = '2026-12-08T09:00:00.000Z'
const BRAIN = '0d6f5c2a-9b1e-4c3d-8e7f-a1b2c3d4e5f6'

/** A brain at schema 27: projects with and without a goal, a parent, a cockpit KPI; engrams in their scopes; a closed task that still waits. */
function brainAt27(file: string): void {
  const db = new Database(file)
  const rows: string[] = []
  const project = (id: string, extra: Record<string, string | null>) => {
    const cols = { id: `'${id}'`, name: `'${id.toUpperCase()}'`, status: `'active'`, created_at: `'${AT}'`, updated_at: `'${AT}'`, ...extra }
    rows.push(`INSERT INTO projects (${Object.keys(cols).join(', ')}) VALUES (${Object.values(cols).join(', ')});`)
  }
  project('eml', { goal: `'one memory for every agent'`, description: `'the product'`, owner: `'lara'` })
  project('eml-code', { parent_project: `'eml'`, metadata: `'${JSON.stringify({ repo: 'x/y', kpi_label: 'Users', kpi_unit: 'users', kpi_start: '0', kpi_value: '270', kpi_target: ' 1000 ' })}'` })
  project('outreach', { metadata: `'${JSON.stringify({ kpi_label: 'Calls', kpi_target: 'many' })}'` })
  project('old', { status: `'archived'`, ended_at: `'2026-11-01'` })
  let ord = 0
  const engram = (id: string, type: string, scope: string, status: string, props: Record<string, unknown>) => {
    ord++
    rows.push(`INSERT INTO engrams (id, type, scope, title, content, status, properties, created_at, updated_at, rev, ord)
      VALUES ('${id}', '${type}', '${scope}', '${id}', 'about ${id}', '${status}', '${JSON.stringify(props)}', '${AT}', '${AT}', 2, ${ord});`)
    rows.push(`INSERT INTO engrams_fts (id, content, scope, title) VALUES ('${id}', 'about ${id}', '${scope}', '${id}');`)
  }
  engram('n-eml', 'note', 'project.eml', 'active', {})
  engram('r-code', 'rule', 'project.eml-code', 'active', { applies: 'always', why: 'w', agreed: 'yes' })
  engram('n-global', 'note', 'global', 'active', {})
  engram('n-like', 'note', 'agent.projectx', 'active', {})
  const wait = { id: 'w1', who: 'lara', why: 'which way?' }
  engram('t-open', 'task', 'project.eml', 'active', { mode: 'with_you', waits: [wait], waiting_on: { who: 'lara', why: 'which way?' } })
  engram('t-closed', 'task', 'project.eml', 'resolved', { mode: 'with_you', outcome: 'done', waits: [wait], waiting_on: { who: 'lara', why: 'which way?' } })
  rows.push(`INSERT INTO agents (id, name, created_at) VALUES ('projectx', 'X', '${AT}');`)
  applyMigration(db, 27, readFileSync(join(__dirname, 'fixtures', 'brain-v27.sql'), 'utf-8') + '\n' + rows.join('\n'), () => AT, BRAIN, true)
  db.close()
}

describe('v0.28 migration — projects become missions', () => {
  let dir: string
  let eml: EML
  let db: Database.Database
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eml-v028-mig-'))
    const file = join(dir, 'v27.db')
    brainAt27(file)
    eml = new EML({ namespace: 'test', dbPath: file, clock: () => NOW, brainId: BRAIN })
    db = (eml as any).db as Database.Database
  })
  afterEach(() => {
    eml.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('brings the brain to schema 28: projects is gone, missions and the workspace tables are there', () => {
    expect(CURRENT_BRAIN_SCHEMA_VERSION).toBe(28)
    expect((db.prepare('SELECT MAX(version) AS v FROM _eml_migrations').get() as { v: number }).v).toBe(28)
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('projects', 'missions', 'workspaces', 'mission_workspaces') ORDER BY name`).all() as Array<{ name: string }>).map(r => r.name)
    expect(tables).toEqual(['mission_workspaces', 'missions', 'workspaces'])
    expect(db.prepare('SELECT COUNT(*) AS n FROM workspaces').get()).toEqual({ n: 0 })
  })

  it('every project is a mission that grows: goal kept, description as intent, parent as parent_mission', () => {
    expect(eml.missions.get('eml')).toMatchObject({ mode: 'grows', status: 'active', goal: 'one memory for every agent', intent: 'the product', owner: 'lara', parent_mission: null, kpi: null, milestones: null, agent: null, autonomy: null, follows: null, workspaces: [] })
    expect(eml.missions.get('eml-code')).toMatchObject({ mode: 'grows', goal: null, parent_mission: 'eml' })
    expect(eml.missions.get('old')).toMatchObject({ status: 'archived', ended_at: '2026-11-01' })
    expect(db.prepare(`SELECT updated_at FROM missions WHERE id = 'eml'`).get()).toEqual({ updated_at: AT })
  })

  it('a KPI the cockpit kept in the metadata moves into kpi when its target is a number; the rest of the metadata stays', () => {
    expect(eml.missions.get('eml-code')).toMatchObject({ kpi: { label: 'Users', unit: 'users', start: 0, value: 270, target: 1000 }, metadata: { repo: 'x/y' } })
    expect(eml.missions.get('outreach')).toMatchObject({ kpi: null, metadata: { kpi_label: 'Calls', kpi_target: 'many' } })
  })

  it('every project.<id> scope is mission.<id>, in the engrams and the search index; other scopes stay', () => {
    const scopes = Object.fromEntries((db.prepare('SELECT id, scope, rev, updated_at FROM engrams ORDER BY id').all() as Array<{ id: string, scope: string, rev: number, updated_at: string }>).map(r => [r.id, [r.scope, r.rev, r.updated_at]]))
    expect(scopes).toEqual({
      'n-eml': ['mission.eml', 2, AT], 'r-code': ['mission.eml-code', 2, AT], 'n-global': ['global', 2, AT],
      'n-like': ['agent.projectx', 2, AT], 't-open': ['mission.eml', 2, AT], 't-closed': ['mission.eml', 2, AT],
    })
    expect(eml.engrams.query({ scope: 'mission.eml', search: 'about' }).map(e => e.id).sort()).toEqual(['n-eml', 't-closed', 't-open'])
    expect(db.prepare(`SELECT COUNT(*) AS n FROM engrams_fts WHERE scope LIKE 'project.%'`).get()).toEqual({ n: 0 })
  })

  it('a closed task waits on nobody; an open one keeps its waits', () => {
    const props = (id: string) => JSON.parse((db.prepare('SELECT properties FROM engrams WHERE id = ?').get(id) as { properties: string }).properties)
    expect(props('t-closed')).toEqual({ mode: 'with_you', outcome: 'done' })
    expect(props('t-open').waits).toHaveLength(1)
  })

  it('the old names still work on the way in: a write to project.<id> lands in mission.<id>', () => {
    const note = writes(eml).store(validNote({ scope: 'project.eml', title: 'by-old-name' }), eml.env({ handle: 'lara' }))
    expect(note.scope).toBe('mission.eml')
  })

  it('the hygiene check asks for a goal and a KPI of every open mission without one', () => {
    const check = hygieneCheck(eml).checks.find(c => c.id === 'mission-goal-and-kpi')!
    expect(check).toMatchObject({ kind: 'migration', decides: 'user', since_schema: 28 })
    expect(Object.fromEntries(check.findings.map(f => [f.id, [f.type, f.scope, f.reason]]))).toEqual({
      eml: ['mission', 'mission.eml', 'a mission with no KPI.'],
      'eml-code': ['mission', 'mission.eml-code', 'a mission with no goal.'],
      outreach: ['mission', 'mission.outreach', 'a mission with no goal and no KPI.'],
    })
  })

  it('the mission block says what a migrated mission still lacks, and inherits the rules of its parent', () => {
    const md = missionBlock(eml, 'eml-code')!.markdown
    expect(md).toContain('- Goal: none yet — brain hygiene asks its owner')
    expect(md).toContain('- KPI: Users 270 / 1000 users · mode grows')
    expect(missionBlock(eml, 'eml')!.markdown).toContain('# Mission — mission.eml (EML)')
  })

  it('every device derives the same rows: two copies migrate to one state hash', () => {
    const hashes = ['a.db', 'b.db'].map(name => {
      const copy = join(dir, name)
      brainAt27(copy)
      const other = new EML({ namespace: 'test', dbPath: copy, clock: () => NOW, brainId: BRAIN })
      const h = other.stateHash()
      other.close()
      return h
    })
    expect(hashes[0]).toBe(hashes[1])
    expect(hashes[0]).toBe(eml.stateHash())
  }, process.platform === 'win32' ? 15_000 : 5_000)

  it('leaves no table behind, and the checkpoint of schema 28 names the migrated state; the log verifies and goes on', () => {
    expect(db.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'm28_%'").all()).toEqual([])
    const log = db.prepare('SELECT seq, payload FROM op_log ORDER BY seq').all() as Array<{ seq: number, payload: string }>
    const payloads = log.map(e => JSON.parse(e.payload))
    expect(payloads[payloads.length - 1]).toMatchObject({ schema: 28, call: 'brain.checkpoint', args: { state_hash: stateHash(stateDump(db)) } })
    writes(eml).store(validNote({ scope: 'mission.eml', title: 'after-28' }), eml.env({ handle: 'lara' }))
    expect(verify(db)).toMatchObject({ ok: true, entries: log.length + 1 })
    expect(db.pragma('foreign_key_check')).toEqual([])
  })
})
