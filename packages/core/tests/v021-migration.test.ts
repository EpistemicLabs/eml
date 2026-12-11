import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { EML, CURRENT_BRAIN_SCHEMA_VERSION, initControlDatabase, runForwardMigrations } from '../src'
import { GENESIS_PREV_HASH, chainHash, sha256Hex } from '@engramprotocol/protocol/log'
import { decodeSnapshot, stateDump, stateHash, type StateDump } from '../src/log/snapshot'
import { before27, before28, before29, createV20Brain } from './fixtures'

// Schema 21 (release F2): the op log. The step adds op_log and op_snapshots
// and changes no row but a task's assignee (assignee_id → assignee_ids); in the same transaction the runner writes the genesis —
// seq 1 with the hash of the brain's state and that state as the snapshot.

const NOW = '2026-10-26T12:00:00.000Z'
const ID = '3b241101-e2bb-4255-8caf-4136c566a962'

/** The state without ord, agent and the relation brain columns (schema 21 adds them; every other value stays as it was). */
function withoutNew(dump: StateDump): StateDump {
  return Object.fromEntries(Object.entries(withoutLaterTables(before27(dump))).map(([t, rows]) => [t, rows.map(({ ord: _o, agent: _a, source_brain: _s, target_brain: _t, ...row }) => row)]))
}

/** The state without the tables later schemas add (23: runs) — the state the genesis of schema 21 holds. */
function withoutLaterTables(dump: StateDump): StateDump {
  const { runs: _runs, ...rest } = dump
  return rest
}

/** ord is 1, 2, … in the rows' rowid order on engrams, relations and entries. */
function expectOrdInRowidOrder(db: Database.Database): void {
  for (const table of ['engrams', 'relations', 'entries']) {
    const ords = (db.prepare(`SELECT ord FROM ${table} ORDER BY rowid`).all() as Array<{ ord: number }>).map(r => r.ord)
    expect(ords, table).toEqual(ords.map((_, i) => i + 1))
  }
}

function read<T>(file: string, fn: (db: Database.Database) => T): T {
  const db = new Database(file, { readonly: true })
  try { return fn(db) } finally { db.close() }
}

/**
 * The genesis starts the log, its chain link is valid, and it and its snapshot
 * hold the brain's state. In a fresh brain it is the only entry, at the current
 * schema. A brain migrated from schema 20 got it at schema 21, and each later
 * step added its checkpoint (schema 22 changes no state row, so it names the
 * same state; schema 23 adds the runs table, so its checkpoint names the state
 * with it).
 */
function expectGenesis(file: string, brain?: string, schema = 21): void {
  read(file, db => {
    const log = db.prepare('SELECT * FROM op_log ORDER BY seq').all() as Array<Record<string, any>>
    const steps = Array.from({ length: CURRENT_BRAIN_SCHEMA_VERSION - schema }, (_, i) => schema + 1 + i)
    expect(log).toHaveLength(1 + steps.length)
    const g = log[0]
    expect(g.seq).toBe(1)
    expect(g.prev_hash).toBe(GENESIS_PREV_HASH)
    expect(g.payload_hash).toBe(sha256Hex(g.payload))
    expect(g.hash).toBe(chainHash(g.prev_hash, g.seq, g.at, g.payload_hash))
    expect(g.signature).toBeNull()
    // what the genesis held: the state without what schema 23 added (no task of the fixture carries a delegate or a wait)
    // (schema 27 gives every task its mode: the states before it are without)
    // (schema 28 turns the projects into missions: the states before it hold projects)
    const now = schema >= 29 ? stateDump(db) : schema >= 28 ? before29(stateDump(db)) : schema >= 27 ? before28(stateDump(db)) : before27(stateDump(db))
    const atGenesis = schema >= 23 ? now : withoutLaterTables(now)
    const state = stateHash(atGenesis)
    const stateAt = (step: number) => (step >= 29 ? stateHash(stateDump(db)) : step >= 28 ? stateHash(before29(stateDump(db))) : step >= 27 ? stateHash(before28(stateDump(db))) : step >= 23 ? stateHash(now) : state)
    const payload = JSON.parse(g.payload)
    expect(payload).toMatchObject({ schema, call: 'brain.genesis', args: { state_hash: state }, op_id: g.op_id })
    expect(payload.args.brain).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    if (brain !== undefined) expect(payload.args.brain).toBe(brain)
    expect(payload.provenance).toEqual({ handle: null, agent: null, ingestion_method: 'other', session_id: null, model: null, harness: null })

    steps.forEach((step, i) => {
      expect(JSON.parse(log[1 + i].payload)).toMatchObject({ schema: step, call: 'brain.checkpoint', args: { seq: 1 + i, state_hash: stateAt(step) } })
    })

    const snaps = db.prepare('SELECT * FROM op_snapshots ORDER BY seq').all() as Array<Record<string, any>>
    expect(snaps.map(({ seq, schema, state_hash }) => ({ seq, schema, state_hash })))
      .toEqual([schema, ...steps].map((step, i) => ({ seq: 1 + i, schema: step, state_hash: i === 0 ? state : stateAt(step) })))
    const snapshot = decodeSnapshot(snaps[0].data)
    expect(stateHash(snapshot)).toBe(state)
    expect(snapshot).toEqual(JSON.parse(JSON.stringify(atGenesis)))
  })
}

describe('v0.21 migration — the op log starts with a genesis', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'eml-v021-mig-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('a fresh brain starts its log with the genesis of the empty brain', () => {
    const file = join(dir, 'fresh.db')
    new EML({ namespace: 'test', dbPath: file, clock: () => NOW }).close()
    expectGenesis(file, undefined, CURRENT_BRAIN_SCHEMA_VERSION)
    read(file, db => {
      expect(Object.values(stateDump(db)).every(rows => rows.length === 0)).toBe(true)
      expect((db.prepare('SELECT at FROM op_log WHERE seq = 1').get() as { at: string }).at).toBe(NOW)
    })
  })

  it('through initDatabase: no value of a state row changes (ord is added, in rowid order; agent is added, NULL), and the genesis holds the brain as it was', () => {
    const file = join(dir, 'v20.db')
    createV20Brain(file)
    const before = read(file, db => stateDump(db))
    new EML({ namespace: 'test', dbPath: file, clock: () => NOW }).close()
    expectGenesis(file)
    read(file, db => {
      expect((db.prepare('SELECT MAX(version) AS v FROM _eml_migrations').get() as { v: number }).v).toBe(CURRENT_BRAIN_SCHEMA_VERSION)
      expect(withoutNew(stateDump(db))).toEqual(before)
      expectOrdInRowidOrder(db)
      for (const table of ['engrams', 'entries']) expect((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE agent IS NOT NULL`).get() as { n: number }).n, table).toBe(0)
      // the fixture fills every state table, so the comparison covers them all
      expect(Object.entries(before).filter(([, rows]) => rows.length === 0).map(([t]) => t)).toEqual([])
    })
  })

  it('a task\'s one assignee becomes a list of that handle, before the genesis; a blank one is dropped', () => {
    const file = join(dir, 'v20.db')
    createV20Brain(file)
    const db = new Database(file)
    const task = db.prepare(`INSERT INTO engrams (id, type, scope, title, content, status, properties, created_at, updated_at, rev)
      VALUES (?, 'task', 'global', ?, 'do it', 'active', ?, '${NOW}', '${NOW}', 1)`)
    task.run('t-one', 'one', JSON.stringify({ assignee_id: 'dominik', priority: 'high' }))
    task.run('t-blank', 'blank', JSON.stringify({ assignee_id: '  ' }))
    db.close()
    new EML({ namespace: 'test', dbPath: file, clock: () => NOW }).close()
    expectGenesis(file)
    read(file, db => {
      const props = (id: string) => JSON.parse((db.prepare('SELECT properties FROM engrams WHERE id = ?').get(id) as { properties: string }).properties)
      // (schema 27 gives every task its mode)
      expect(props('t-one')).toEqual({ priority: 'high', assignee_ids: ['dominik'], mode: 'with_you' })
      expect(props('t-blank')).toEqual({ mode: 'with_you' })
      expect(props('t-1')).toEqual({ stage: 'planning', mode: 'with_you' })
    })
  })

  it('through the forward-migration pipeline', () => {
    const dataDir = join(dir, 'data')
    mkdirSync(join(dataDir, 'brains'), { recursive: true })
    const file = join(dataDir, 'brains', 'b1.db')
    createV20Brain(file)
    const before = read(file, db => stateDump(db))
    const control = initControlDatabase(':memory:')
    try {
      control.prepare(`INSERT INTO users (id, email) VALUES ('u1', 'a@b.de')`).run()
      control.prepare(`INSERT INTO brains (id, name, owner_id, brain_file, schema_version) VALUES ('${ID}', 'test', 'u1', 'brains/b1.db', 20)`).run()
      const report = runForwardMigrations({ control, dataDir, clock: () => NOW })
      expect(report.outcomes[0]).toMatchObject({ status: 'migrated', kind: 'migrated', appliedVersions: [21, 22, 23, 24, 25, 26, 27, 28, 29] })
    } finally { control.close() }
    expectGenesis(file, ID)
    read(file, db => { expect(withoutNew(stateDump(db))).toEqual(before); expectOrdInRowidOrder(db) })
  }, process.platform === 'win32' ? 15_000 : 5_000)

  // Three disk-backed fixtures can exceed Vitest's default on the Windows runner.
  it('the genesis is a function of the brain\'s id, the time and the state: the preflight and the live run write the same entry', () => {
    const a = join(dir, 'a.db'); const b = join(dir, 'b.db'); const c = join(dir, 'c.db')
    createV20Brain(a); createV20Brain(b); createV20Brain(c)
    new EML({ namespace: 'test', dbPath: a, clock: () => NOW, brainId: ID }).close()
    new EML({ namespace: 'test', dbPath: b, clock: () => NOW, brainId: ID }).close()
    new EML({ namespace: 'test', dbPath: c, clock: () => NOW }).close()
    const entry = (file: string) => read(file, db => db.prepare('SELECT * FROM op_log WHERE seq = 1').get() as { op_id: string })
    expect(entry(b)).toEqual(entry(a))
    expect(entry(c).op_id).not.toBe(entry(a).op_id)
  }, process.platform === 'win32' ? 15_000 : 5_000)

  it('two new brains in the same millisecond get their own ids and genesis op_ids', () => {
    const a = new EML({ namespace: 'test', dbPath: ':memory:', clock: () => NOW })
    const b = new EML({ namespace: 'test', dbPath: ':memory:', clock: () => NOW })
    const genesis = (eml: EML) => ((eml as any).db.prepare('SELECT op_id FROM op_log WHERE seq = 1').get() as { op_id: string }).op_id
    expect(a.brainId()).not.toBe(b.brainId())
    expect(genesis(a)).not.toBe(genesis(b))
    a.close(); b.close()
  })

  it('a migrated brain keeps its one genesis on the next open', () => {
    const file = join(dir, 'v20.db')
    createV20Brain(file)
    new EML({ namespace: 'test', dbPath: file, clock: () => NOW }).close()
    new EML({ namespace: 'test', dbPath: file, clock: () => '2026-10-27T08:00:00.000Z' }).close()
    expectGenesis(file)
  })

  it('the step, its ledger row and the genesis commit together: a failure leaves the brain at 20 without a log', () => {
    const file = join(dir, 'v20.db')
    createV20Brain(file)
    const before = read(file, db => stateDump(db))
    expect(() => new EML({ namespace: 'test', dbPath: file, clock: () => { throw new Error('clock down') } })).toThrow('clock down')
    read(file, db => {
      expect((db.prepare('SELECT MAX(version) AS v FROM _eml_migrations').get() as { v: number }).v).toBe(20)
      expect(db.prepare(`SELECT name FROM sqlite_master WHERE name IN ('op_log', 'op_snapshots')`).all()).toEqual([])
      expect(stateDump(db)).toEqual(before)
    })
    new EML({ namespace: 'test', dbPath: file, clock: () => NOW }).close()
    expectGenesis(file)
  })
})
