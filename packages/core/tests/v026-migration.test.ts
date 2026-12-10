import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { EML, CURRENT_BRAIN_SCHEMA_VERSION } from '../src'
import { applyMigration } from '../src/database'
import { verify } from '../src/log/rebuild'
import { stateDump, stateHash } from '../src/log/snapshot'
import { before28, writes } from './fixtures'

// Schema 26 (a task names its agent CLI): a task can carry provider (claude ·
// codex · qwen). The step changes no table and no row; the version moves so a
// replica at 25 does not replay a write that names one, and the runner writes
// the checkpoint a rebuild at 26 starts from.

const NOW = '2026-12-02T12:00:00.000Z'
const AT = '2026-12-01T09:00:00.000Z'
const BRAIN = '3b9c7a12-5d4e-4f60-8a1b-2c3d4e5f6a70'

/** A brain at schema 25 holding one task, its genesis over that state. */
function brainAt25(file: string): void {
  const db = new Database(file)
  const props = { goal: 'done', delegate: 'atlas', checkpoint: 'after', delegation: { agent: 'atlas', checkpoint: 'after', requested_at: AT } }
  const row = `INSERT INTO engrams (id, type, scope, title, content, status, properties, created_at, updated_at, rev, ord)
     VALUES ('task-1', 'task', 'global', 'task-one', 'do it', 'active', '${JSON.stringify(props)}', '${AT}', '${AT}', 2, 1);`
  applyMigration(db, 25, readFileSync(join(__dirname, 'fixtures', 'brain-v25.sql'), 'utf-8') + '\n' + row, () => AT, BRAIN, true)
  db.close()
}

describe('v0.26 migration — a task names its agent CLI', () => {
  let dir: string
  let eml: EML
  let db: Database.Database
  let before: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eml-v026-mig-'))
    const file = join(dir, 'v25.db')
    brainAt25(file)
    const raw = new Database(file)
    before = JSON.stringify(stateDump(raw))
    raw.close()
    eml = new EML({ namespace: 'test', dbPath: file, clock: () => NOW, brainId: BRAIN })
    db = (eml as any).db as Database.Database
  })
  afterEach(() => {
    eml.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('brings the brain to the current schema; only schema 27 changes a row (the task\'s agent and mode), and schema 28 the projects', () => {
    expect((db.prepare('SELECT MAX(version) AS v FROM _eml_migrations').get() as { v: number }).v).toBe(CURRENT_BRAIN_SCHEMA_VERSION)
    const was = JSON.parse(before) as Record<string, Array<Record<string, unknown>>>
    const now = before28(stateDump(db) as unknown as Record<string, Array<Record<string, unknown>>>)
    const withoutProps = (d: Record<string, Array<Record<string, unknown>>>) => ({ ...d, engrams: d.engrams.map(({ properties: _p, ...row }) => row) })
    expect(withoutProps(now)).toEqual(withoutProps(was))
    expect(JSON.parse(now.engrams[0].properties as string)).toEqual({ goal: 'done', checkpoint: 'after', agent: 'atlas', mode: 'autonomous', requested_at: AT })
  })

  it('takes a provider on a task, journals it, clears it with null, and refuses an unknown one', () => {
    const juno = eml.env({ handle: 'juno' })
    writes(eml).trackTask('task-1', { provider: 'codex' }, juno)
    expect(eml.engrams.getRaw('task-1')!.properties!.provider).toBe('codex')
    expect(eml.engrams.entries('task-1', ['change']).map(e => e.text)).toContain('provider none → codex')
    writes(eml).trackTask('task-1', { provider: null }, juno)
    expect(eml.engrams.getRaw('task-1')!.properties!.provider).toBeUndefined()
    expect(() => writes(eml).trackTask('task-1', { provider: 'gpt' }, juno)).toThrow(/provider/)
  })

  it('a change of mode leaves the provider alone', () => {
    const juno = eml.env({ handle: 'juno' })
    writes(eml).trackTask('task-1', { provider: 'qwen' }, juno)
    writes(eml).trackTask('task-1', { mode: 'with_you', text: 'with its owner' }, juno)
    expect(eml.engrams.getRaw('task-1')!.properties!.provider).toBe('qwen')
  })

  it('the checkpoint of schema 26 names the state; the log verifies and goes on', () => {
    const log = db.prepare('SELECT seq, payload FROM op_log ORDER BY seq').all() as Array<{ seq: number, payload: string }>
    const payloads = log.map(e => JSON.parse(e.payload))
    expect(payloads.find(p => p.schema === 26 && p.call === 'brain.checkpoint')).toMatchObject({ schema: 26, call: 'brain.checkpoint' })
    // (schema 27 rewrites the task: its checkpoint, the last one, names the state now)
    expect(payloads[payloads.length - 1]).toMatchObject({ schema: CURRENT_BRAIN_SCHEMA_VERSION, call: 'brain.checkpoint', args: { state_hash: stateHash(stateDump(db)) } })
    writes(eml).trackTask('task-1', { provider: 'claude' }, eml.env({ handle: 'juno' }))
    expect(verify(db)).toMatchObject({ ok: true, entries: log.length + 1 })
  })
})
