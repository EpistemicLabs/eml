import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { EML, CURRENT_BRAIN_SCHEMA_VERSION, hygieneCheck } from '../src'
import { applyMigration } from '../src/database'
import { verify } from '../src/log/rebuild'
import { stateDump, stateHash } from '../src/log/snapshot'
import { before28, validNote, writes } from './fixtures'

// Schema 27 (a task's agent and mode; decision task-agent-and-mode-fields): the
// step turns every task's delegate and delegation into the task fields agent,
// mode and requested_at. A task handed to its delegate — a start request, or a
// schedule it runs on — is autonomous; everything else is with_you. A task
// without a delegate gets the one agent that wrote for its owner. Neither rev
// nor updated_at changes, every device derives the same rows, and the runner
// writes the checkpoint a rebuild at 27 starts from.

const NOW = '2026-12-07T12:00:00.000Z'
const AT = '2026-12-06T09:00:00.000Z'
const WAKE = '2026-12-09T02:00:00.000Z'
const BRAIN = '0d6f5c2a-9b1e-4c3d-8e7f-a1b2c3d4e5f6'

type Props = Record<string, any>

/** The tasks schema 26 stored, by title: their properties, and who wrote them. */
const TASKS: Record<string, { props: Props, by?: string, status?: string }> = {
  requested: { props: { goal: 'done', delegate: 'atlas', checkpoint: 'before', assignee_ids: ['lara'], delegation: { agent: 'atlas', checkpoint: 'before', requested_at: AT }, provider: 'codex' } },
  'requested-no-checkpoint': { props: { delegate: 'atlas', assignee_ids: ['lara'], delegation: { agent: 'atlas', requested_at: AT } } },
  'not-requested': { props: { delegate: 'atlas', checkpoint: 'after', assignee_ids: ['lara'], delegation: { agent: 'atlas', checkpoint: 'after' } } },
  routine: { props: { delegate: 'atlas', checkpoint: 'none', assignee_ids: ['lara'], delegation: { agent: 'atlas', checkpoint: 'none' }, schedule: { crons: ['0 8 * * *'] } } },
  'agent-wake-up': { props: { delegate: 'atlas', assignee_ids: ['lara'], delegation: { agent: 'atlas' }, schedule: { at: WAKE, by: 'atlas' } } },
  reminder: { props: { delegate: 'atlas', assignee_ids: ['lara'], delegation: { agent: 'atlas' }, schedule: { at: WAKE, by: 'lara' } } },
  'owner-one-agent': { props: { priority: 'high', assignee_ids: ['lara'] } },
  'author-one-agent': { props: { checkpoint: 'after' }, by: 'lara' },
  'owner-two-agents': { props: { assignee_ids: ['ben'] } },
  'owner-no-agent': { props: { assignee_ids: ['nobody'] } },
  'other-members-agent': { props: { delegate: 'scout', checkpoint: 'after', assignee_ids: ['lara'], delegation: { agent: 'scout', checkpoint: 'after', requested_at: AT } } },
  closed: { props: { delegate: 'atlas', checkpoint: 'after', assignee_ids: ['lara'], delegation: { agent: 'atlas', checkpoint: 'after', requested_at: AT } }, status: 'resolved' },
}

/** A brain at schema 26 holding TASKS, notes that say who each agent wrote for, and a note with a delegate-looking property. */
function brainAt26(file: string): void {
  const db = new Database(file)
  const rows: string[] = []
  const engram = (id: string, type: string, title: string, status: string, props: Props, by: string | null, agent: string | null) => rows.push(
    `INSERT INTO engrams (id, type, scope, title, content, status, properties, ingested_by, agent, created_at, updated_at, rev, ord)
     VALUES ('${id}', '${type}', 'global', '${title}', 'x', '${status}', '${JSON.stringify(props)}', ${by ? `'${by}'` : 'NULL'}, ${agent ? `'${agent}'` : 'NULL'}, '${AT}', '${AT}', 3, ${rows.length + 1});`)
  for (const [title, t] of Object.entries(TASKS)) engram(`task-${title}`, 'task', title, t.status ?? 'active', t.props, t.by ?? 'lara', null)
  // atlas wrote for lara; ben has two agents; scout works for ben
  engram('note-atlas', 'note', 'by-atlas', 'active', {}, 'lara', 'atlas')
  engram('note-scout', 'note', 'by-scout', 'active', {}, 'ben', 'scout')
  engram('note-rover', 'note', 'by-rover', 'active', {}, 'ben', 'rover')
  engram('note-1', 'note', 'not-a-task', 'active', { detail: 'x', delegate: 'atlas' }, 'lara', null)
  applyMigration(db, 26, readFileSync(join(__dirname, 'fixtures', 'brain-v26.sql'), 'utf-8') + '\n' + rows.join('\n'), () => AT, BRAIN, true)
  db.close()
}

describe('v0.27 migration — a task\'s agent and mode', () => {
  let dir: string
  let eml: EML
  let db: Database.Database
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eml-v027-mig-'))
    const file = join(dir, 'v26.db')
    brainAt26(file)
    eml = new EML({ namespace: 'test', dbPath: file, clock: () => NOW, brainId: BRAIN })
    db = (eml as any).db as Database.Database
  })
  afterEach(() => {
    eml.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const row = (id: string) => db.prepare('SELECT properties, rev, updated_at FROM engrams WHERE id = ?').get(id) as { properties: string, rev: number, updated_at: string }
  const props = (title: string): Props => JSON.parse(row(`task-${title}`).properties)

  it('brings the brain to the current schema', () => {
    expect((db.prepare('SELECT MAX(version) AS v FROM _eml_migrations').get() as { v: number }).v).toBe(CURRENT_BRAIN_SCHEMA_VERSION)
  })

  it('a task with a start request is autonomous: its agent, its checkpoint (after when it had none) and its request', () => {
    expect(props('requested')).toEqual({ goal: 'done', checkpoint: 'before', assignee_ids: ['lara'], provider: 'codex', agent: 'atlas', mode: 'autonomous', requested_at: AT })
    expect(props('requested-no-checkpoint')).toEqual({ assignee_ids: ['lara'], agent: 'atlas', mode: 'autonomous', checkpoint: 'after', requested_at: AT })
  })

  it('a task that runs on its schedule is autonomous without a request; a person\'s reminder does not count', () => {
    expect(props('routine')).toMatchObject({ agent: 'atlas', mode: 'autonomous', checkpoint: 'none' })
    expect(props('routine').requested_at).toBeUndefined()
    expect(props('agent-wake-up')).toMatchObject({ agent: 'atlas', mode: 'autonomous', checkpoint: 'after' })
    expect(props('reminder')).toEqual({ assignee_ids: ['lara'], schedule: { at: WAKE, by: 'lara' }, agent: 'atlas', mode: 'with_you' })
  })

  it('a delegate the runner never started works with its owner: its agent stays, nothing starts', () => {
    expect(props('not-requested')).toEqual({ checkpoint: 'after', assignee_ids: ['lara'], agent: 'atlas', mode: 'with_you' })
  })

  it('a task without a delegate gets the one agent that wrote for its owner (else its author); none when there are several or none', () => {
    expect(props('owner-one-agent')).toEqual({ priority: 'high', assignee_ids: ['lara'], agent: 'atlas', mode: 'with_you' })
    expect(props('author-one-agent')).toEqual({ checkpoint: 'after', agent: 'atlas', mode: 'with_you' })
    expect(props('owner-two-agents')).toEqual({ assignee_ids: ['ben'], mode: 'with_you' })
    expect(props('owner-no-agent')).toEqual({ assignee_ids: ['nobody'], mode: 'with_you' })
  })

  it('a delegate of another member is kept as the agent; closed tasks come along; a note is not touched', () => {
    expect(props('other-members-agent')).toMatchObject({ agent: 'scout', mode: 'autonomous' })
    expect(props('closed')).toMatchObject({ agent: 'atlas', mode: 'autonomous', requested_at: AT })
    expect(JSON.parse(row('note-1').properties)).toEqual({ detail: 'x', delegate: 'atlas' })
  })

  it('no task keeps delegate or delegation, and neither rev nor updated_at changes', () => {
    for (const title of Object.keys(TASKS)) {
      expect(Object.keys(props(title)).filter(k => k === 'delegate' || k === 'delegation'), title).toEqual([])
      expect([row(`task-${title}`).rev, row(`task-${title}`).updated_at], title).toEqual([3, AT])
    }
  })

  it('the hygiene check asks about a task without an agent, an agent of another member and an autonomous task without a goal', () => {
    const check = hygieneCheck(eml).checks.find(c => c.id === 'task-agent-and-mode')!
    expect(check).toMatchObject({ kind: 'migration', decides: 'user', since_schema: 27 })
    const reasons = Object.fromEntries(check.findings.map(f => [f.title, f.reason]))
    expect(reasons).toEqual({
      'owner-two-agents': 'an open task with no agent.',
      'owner-no-agent': 'an open task with no agent.',
      'other-members-agent': 'an open task with an agent (scout) that does not work for its owner lara and mode autonomous without a goal.',
      'requested-no-checkpoint': 'an open task with mode autonomous without a goal.',
      routine: 'an open task with mode autonomous without a goal.',
      'agent-wake-up': 'an open task with mode autonomous without a goal.',
    })
  })

  it('the migrated state is what core settles: a write after it keeps the agent, mode and request', () => {
    const lara = eml.env({ handle: 'lara' })
    writes(eml).trackTask('task-requested', { checkpoint: 'after' }, lara)
    expect(eml.engrams.getRaw('task-requested')!.properties).toMatchObject({ agent: 'atlas', mode: 'autonomous', checkpoint: 'after', requested_at: AT })
    writes(eml).trackTask('task-requested', { mode: 'with_you' }, lara)
    expect(eml.engrams.getRaw('task-requested')!.properties!.requested_at).toBeUndefined()
  })

  it('every device derives the same rows: two copies migrate to one state hash', () => {
    const hashes = ['a.db', 'b.db'].map(name => {
      const copy = join(dir, name)
      brainAt26(copy)
      const other = new EML({ namespace: 'test', dbPath: copy, clock: () => NOW, brainId: BRAIN })
      const h = other.stateHash()
      other.close()
      return h
    })
    expect(hashes[0]).toBe(hashes[1])
    expect(hashes[0]).toBe(eml.stateHash())
  }, process.platform === 'win32' ? 15_000 : 5_000)

  it('leaves no table behind, and the checkpoint of schema 27 names the migrated state; the log verifies and goes on', () => {
    expect(db.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'm27_%'").all()).toEqual([])
    const log = db.prepare('SELECT seq, payload FROM op_log ORDER BY seq').all() as Array<{ seq: number, payload: string }>
    const payloads = log.map(e => JSON.parse(e.payload))
    // (schema 28 turns the projects into missions after it)
    expect(payloads.find(p => p.schema === 27 && p.call === 'brain.checkpoint')).toMatchObject({ args: { state_hash: stateHash(before28(stateDump(db))) } })
    writes(eml).store(validNote({ scope: 'global', title: 'after-27' }), eml.env({ handle: 'lara' }))
    expect(verify(db)).toMatchObject({ ok: true, entries: log.length + 1 })
  })
})
