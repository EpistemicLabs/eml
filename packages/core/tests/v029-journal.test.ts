import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { EML, CURRENT_BRAIN_SCHEMA_VERSION } from '../src'
import { applyMigration } from '../src/database'
import { verify } from '../src/log/rebuild'
import { stateDump, stateHash } from '../src/log/snapshot'
import { renderChange } from '../src/changes'
import { readObject } from '../src/objects'

const readObjectJournal = (eml: EML, id: string) => (readObject(eml, 'mission', { id }) as { journal: unknown[] }).journal
import { createObject, validNote, validTask, writes } from './fixtures'

// Schema 29 (the journal; task brain-journal-layer): every entry names its
// writer, a change is data rendered into words at read time, a note has its
// kind and an agent's note says how it knows. The migration keeps every old
// entry's words and gives the changes the readers look for their field.

const NOW = '2026-12-11T12:00:00.000Z'
const AT = '2026-12-10T09:00:00.000Z'
const BRAIN = '1d6f5c2a-9b1e-4c3d-8e7f-a1b2c3d4e5f6'

/** A brain at schema 28 with a task whose journal holds the change and note lines the readers parsed before 29. */
function brainAt28(file: string): void {
  const db = new Database(file)
  const rows: string[] = []
  rows.push(`INSERT INTO missions (id, name, mode, created_at, updated_at) VALUES ('m', 'M', 'grows', '${AT}', '${AT}');`)
  rows.push(`INSERT INTO engrams (id, type, scope, title, content, status, properties, created_at, updated_at, rev, ord)
    VALUES ('t', 'task', 'mission.m', 't', 'the task', 'active', '{"mode":"with_you"}', '${AT}', '${AT}', 9, 1),
           ('d', 'decision', 'mission.m', 'd', 'the decision', 'resolved', '{}', '${AT}', '${AT}', 2, 2);`)
  // three logs: one of a session that ran on t, one in the mission without a run, one in global
  rows.push(`INSERT INTO engrams (id, type, scope, title, content, status, properties, ingested_by, agent, session_id, created_at, updated_at, rev, ord)
    VALUES ('log-run', 'log', 'mission.m', 'session-a', '## START HERE\n**WHAT:** built it', 'active', '{"what":"built it","landed":"x","next":"y"}', 'lara', 'juno', 'sess-a', '${AT}', '${AT}', 1, 3),
           ('log-m', 'log', 'mission.m', 'session-b', 'mission only', 'active', '{}', 'lara', 'juno', 'sess-b', '${AT}', '${AT}', 1, 4),
           ('log-g', 'log', 'global', 'session-c', 'global words', 'active', '{"what":"w","landed":"l","next":"n"}', 'lara', NULL, NULL, '${AT}', '${AT}', 1, 5);`)
  rows.push(`INSERT INTO engrams_fts (id, content, scope, title) VALUES ('log-run', 'x', 'mission.m', 'session-a'), ('log-m', 'x', 'mission.m', 'session-b'), ('log-g', 'global words', 'global', 'session-c');`)
  rows.push(`INSERT INTO relations (id, source_id, target_id, relation, detection_method, created_at, ord)
    VALUES ('r1', 'log-run', 't', 'refines', 'agent_declared', '${AT}', 1), ('r2', 'd', 'log-run', 'supports', 'manual', '${AT}', 2),
           ('r3', 'd', 'log-m', 'supports', 'manual', '${AT}', 3), ('r4', 'log-g', 'd', 'refines', 'manual', '${AT}', 4);`)
  const lines: Array<[string, string, string]> = [
    ['t', 'change', 'created (planned · stage planning)'],
    ['t', 'change', 'stage none → planning'],
    ['t', 'change', 'status planned → active'],
    ['t', 'change', 'waits → lara · review, juno · go'],
    ['t', 'change', 'waits → none'],
    ['t', 'change', 'waiting on lara · which way? → nobody'],
    ['t', 'change', 'resolved: shipped: it works'],
    ['t', 'change', 'reopened (active)'],
    ['t', 'change', 'superseded by abc'],
    ['t', 'change', 'priority none → high'],
    ['t', 'note', '### Handoff\nResult: done'],
    ['t', 'note', 'Parked by the owner until 2026-12-12.'],
    ['t', 'note', 'Turn end: juno set the wake-up for Fri 12 Dec 10:00.'],
    ['t', 'note', 'Go answered by lara: "yes"'],
    ['t', 'note', 'lara got it: the review.'],
    ['t', 'note', 'Started by the task runner.'],
    ['t', 'note', 'I read the code.'],
    ['t', 'note', 'All sub-tasks done: its last sub-task closed, so the task comes back to lara for review.'],
    ['t', 'note', 'All steps done: its last step closed, and the task has a check-back of its own, so nobody is asked.'],
    ['t', 'note', 'Run reviewed by the owner: looks good. The check still to come stays.'],
    ['t', 'note', 'From step Build (s1): closed: done [hand-back hb-7]'],
    ['t', 'note', 'Was set to end after 3 more runs. That limit no longer exists: its repeating times go on.'],
    ['d', 'change', 'closed with task t'],
    ['t', 'change', 'run sess-a started (runner, agent, juno)'],
  ]
  lines.forEach(([engram, kind, text], i) => {
    rows.push(`INSERT INTO entries (id, engram_id, kind, at, text, ord) VALUES ('e${i + 1}', '${engram}', '${kind}', '${AT}', '${text.replace(/'/g, "''")}', ${i + 1});`)
  })
  applyMigration(db, 28, readFileSync(join(__dirname, 'fixtures', 'brain-v28.sql'), 'utf-8') + '\n' + rows.join('\n'), () => AT, BRAIN, true)
  db.close()
}

type Row = { id: string, text: string | null, writer: string, note_kind: string | null, how: string | null, field: string | null, from_value: string | null, to_value: string | null, cause: string | null }

describe('v0.29 migration — the journal', () => {
  let dir: string
  let eml: EML
  let db: Database.Database
  let before: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eml-v029-mig-'))
    const file = join(dir, 'v28.db')
    brainAt28(file)
    const at28 = new Database(file, { readonly: true })
    before = JSON.stringify(at28.prepare('SELECT id, engram_id, kind, at, text, ord FROM entries ORDER BY ord').all())
    at28.close()
    eml = new EML({ namespace: 'test', dbPath: file, clock: () => NOW, brainId: BRAIN })
    db = (eml as any).db as Database.Database
  })
  afterEach(() => {
    eml.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const row = (id: string) => db.prepare('SELECT id, text, writer, note_kind, how, field, from_value, to_value, cause FROM entries WHERE id = ?').get(id) as Row

  it('brings the brain to the current schema; every entry keeps its words, time and place', () => {
    expect((db.prepare('SELECT MAX(version) AS v FROM _eml_migrations').get() as { v: number }).v).toBe(CURRENT_BRAIN_SCHEMA_VERSION)
    expect(JSON.stringify(db.prepare(`SELECT id, object_id AS engram_id, kind, at, text, ord FROM entries WHERE id NOT IN ('log-run', 'log-m') ORDER BY ord`).all())).toBe(before)
  })

  it('a change is the brain\'s; the lines the readers looked for get their field and values', () => {
    expect(row('e1')).toMatchObject({ writer: 'brain', field: 'created' })
    expect(row('e2')).toMatchObject({ field: 'stage', from_value: null, to_value: '"planning"' })
    expect(row('e3')).toMatchObject({ field: 'status', from_value: '"planned"', to_value: '"active"' })
    expect(JSON.parse(row('e4').to_value!)).toEqual([{ who: 'lara', kind: 'review' }, { who: 'juno', kind: 'go' }])
    expect(row('e5')).toMatchObject({ field: 'waits', to_value: '[]' })
    expect(row('e6')).toMatchObject({ field: 'waiting_on' })
    expect(JSON.parse(row('e7').to_value!)).toEqual({ status: 'resolved', outcome: 'shipped: it works' })
    expect(row('e7')).toMatchObject({ field: 'closed' })
    expect(row('e8')).toMatchObject({ field: 'reopened', to_value: '"active"' })
    expect(row('e9')).toMatchObject({ field: 'superseded_by', to_value: '"abc"' })
    expect(row('e10')).toMatchObject({ field: null, text: 'priority none → high' })
    expect(row('e23')).toMatchObject({ writer: 'brain', field: 'status', cause: 'with:t' })
  })

  it('the cockpit\'s own lines are the cockpit\'s with their kind; a handoff and every other note are an agent\'s, how unknown', () => {
    expect(row('e11')).toMatchObject({ writer: 'agent', note_kind: 'handoff', how: null })
    expect(row('e12')).toMatchObject({ writer: 'cockpit', note_kind: 'parked' })
    expect(row('e13')).toMatchObject({ writer: 'cockpit', note_kind: 'wake_up' })
    expect(row('e14')).toMatchObject({ writer: 'cockpit', note_kind: 'go_answered' })
    expect(row('e15')).toMatchObject({ writer: 'cockpit', note_kind: 'got_it' })
    expect(row('e16')).toMatchObject({ writer: 'cockpit', note_kind: 'started' })
    expect(row('e17')).toMatchObject({ writer: 'agent', note_kind: null, how: null })
    expect(row('e18')).toMatchObject({ writer: 'cockpit', note_kind: 'came_back' })
    expect(row('e19')).toMatchObject({ writer: 'cockpit', note_kind: 'left_to_check' })
    expect(row('e20')).toMatchObject({ writer: 'cockpit', note_kind: 'reviewed' })
    expect(row('e21')).toMatchObject({ writer: 'cockpit', note_kind: 'hand_back' })
    expect(JSON.parse((db.prepare(`SELECT data FROM entries WHERE id = 'e21'`).get() as { data: string }).data)).toEqual({ id: 'hb-7' })
    expect(JSON.parse((db.prepare(`SELECT data FROM entries WHERE id = 'e22'`).get() as { data: string }).data)).toEqual({ left: 3 })
    expect(row('e22')).toMatchObject({ writer: 'cockpit', note_kind: 'run_limit' })
  })

  it('a log becomes a handoff in the journal of the task its session ran on, else of its mission; a global one a note', () => {
    expect(db.prepare(`SELECT COUNT(*) AS n FROM engrams WHERE id IN ('log-run', 'log-m')`).get()).toEqual({ n: 0 })
    expect(db.prepare(`SELECT id, type, properties FROM engrams WHERE id = 'log-g'`).get()).toEqual({ id: 'log-g', type: 'note', properties: null })
    const entry = (id: string) => db.prepare('SELECT object_kind, object_id, kind, note_kind, writer, how, cause, op_seq, author, session_id, text FROM entries WHERE id = ?').get(id)
    expect(entry('log-run')).toEqual({ object_kind: 'engram', object_id: 't', kind: 'note', note_kind: 'handoff', writer: 'agent', how: null, cause: 'migration:29', op_seq: null, author: 'lara', session_id: 'sess-a', text: 'session-a\n\n## START HERE\n**WHAT:** built it' })
    expect(entry('log-m')).toMatchObject({ object_kind: 'mission', object_id: 'm', note_kind: 'handoff', text: 'session-b\n\nmission only' })
    expect(eml.engrams.journal({ kind: 'mission', id: 'm' }).map(e => e.id)).toEqual(['log-m'])
    // the relation to the moved log is the task's now; the one into itself and the one to the mission's line went
    expect(db.prepare('SELECT id, source_id, target_id FROM relations ORDER BY ord').all()).toEqual([
      { id: 'r2', source_id: 'd', target_id: 't' }, { id: 'r4', source_id: 'log-g', target_id: 'd' },
    ])
    expect(db.prepare(`SELECT COUNT(*) AS n FROM engrams_fts WHERE id IN ('log-run', 'log-m')`).get()).toEqual({ n: 0 })
  })

  it('the readers find the close and the reopen by field; the checkpoint of 29 names the migrated state; the log verifies and goes on', () => {
    const entries = eml.engrams.entries('t', ['change'])
    expect(entries.filter(e => e.field === 'closed').map(e => e.at)).toEqual([AT])
    expect(entries.find(e => e.field === 'reopened')?.text).toBe('reopened (active)')
    const log = db.prepare('SELECT seq, payload FROM op_log ORDER BY seq').all() as Array<{ seq: number, payload: string }>
    const payloads = log.map(e => JSON.parse(e.payload))
    expect(payloads[payloads.length - 1]).toMatchObject({ schema: 29, call: 'brain.checkpoint', args: { state_hash: stateHash(stateDump(db)) } })
    writes(eml).store(validNote({ scope: 'mission.m', title: 'after-29' }), eml.env({ handle: 'lara' }))
    expect(verify(db)).toMatchObject({ ok: true, entries: log.length + 1 })
    expect(db.pragma('foreign_key_check')).toEqual([])
  })
})

describe('the journal of schema 29', () => {
  let dir: string
  let eml: EML
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eml-v029-'))
    eml = new EML({ namespace: 'test', dbPath: join(dir, 'b.db') })
    createObject(eml, 'mission', { id: 'm', name: 'M' })
  })
  afterEach(() => {
    eml.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const agent = () => eml.env({ handle: 'lara', agent: 'juno', session_id: 's', ingestion_method: 'mcp' })
  const cockpit = () => eml.env({ handle: 'lara', ingestion_method: 'direct' })
  const track = (id: string, input: Record<string, unknown>, env = agent()) => eml.apply({ name: 'task.track', input: { id, ...input } }, env)
  const refusal = (fn: () => unknown) => { try { fn() } catch (e) { return (e as Error).message } return null }

  it('an agent\'s note names its kind and how it knows; without them the brain refuses it', () => {
    const t = writes(eml).store(validTask({ scope: 'mission.m' }), agent())
    expect(refusal(() => track(t.id, { text: 'x', kind: 'progress' }))).toMatch(/a note needs how — how you know what text says: observed/)
    expect(refusal(() => track(t.id, { text: 'x', how: 'observed' }))).toMatch(/a note needs its kind — progress, decision, blocker, handoff, correction/)
    expect(refusal(() => track(t.id, { text: 'x', kind: 'parked', how: 'observed' }))).toMatch(/a note needs its kind/)
    expect(refusal(() => track(t.id, { kind: 'progress', how: 'observed' }))).toMatch(/pass them with text/)
    track(t.id, { text: 'the tests pass', kind: 'progress', how: 'observed' })
    const note = eml.engrams.entries(t.id, ['note']).at(-1)!
    expect(note).toMatchObject({ writer: 'agent', note_kind: 'progress', how: 'observed', text: 'the tests pass' })
  })

  it('the cockpit\'s lines are the cockpit\'s, with their kind and parts and no how; a handoff is the agent\'s, whoever carries it', () => {
    const t = writes(eml).store(validTask({ scope: 'mission.m' }), cockpit())
    track(t.id, { text: 'Named after its session.' }, cockpit())
    track(t.id, { text: 'Parked by the owner until 2026-12-12.', kind: 'parked', data: { until: '2026-12-12' } }, cockpit())
    expect(refusal(() => track(t.id, { text: 'x', how: 'observed' }, cockpit()))).toMatch(/the cockpit's own lines and a person's words take none/)
    track(t.id, { text: 'Result: done', kind: 'handoff', data: { result: 'done', checked: ['the build'] } }, cockpit())
    const notes = eml.engrams.entries(t.id, ['note'])
    expect(notes.map(n => [n.writer, n.note_kind])).toEqual([['cockpit', 'note'], ['cockpit', 'parked'], ['agent', 'handoff']])
    expect(notes[1].data).toEqual({ until: '2026-12-12' })
  })

  it('a person\'s words through the cockpit\'s page are the person\'s: no kind, no how', () => {
    const person = () => eml.env({ handle: 'lara', ingestion_method: 'person' })
    const t = writes(eml).store(validTask({ scope: 'mission.m' }), person())
    track(t.id, { text: 'I talked to Acme.' }, person())
    expect(refusal(() => track(t.id, { text: 'x', how: 'told' }, person()))).toMatch(/a person's words take none/)
    expect(refusal(() => track(t.id, { text: 'x', kind: 'progress' }, person()))).toMatch(/a person's note takes no kind/)
    expect(eml.engrams.entries(t.id, ['note']).at(-1)).toMatchObject({ writer: 'person', note_kind: 'note', how: null, author: 'lara' })
    expect((eml as any).db.prepare('SELECT ingestion_method FROM engrams WHERE id = ?').get(t.id)).toEqual({ ingestion_method: 'person' })
  })

  it('a change is data, written by the brain, and reads as the words it always had', () => {
    const t = writes(eml).store(validTask({ scope: 'mission.m', status: 'planned' }), agent())
    track(t.id, { status: 'active', stage: 'implementation', priority: 'high', text: 'go', kind: 'progress', how: 'decided' })
    track(t.id, { waits: [{ id: 'w', who: 'lara', kind: 'review', why: 'look' }] }, cockpit())
    track(t.id, { status: 'resolved', outcome: 'done', text: 'finished', kind: 'handoff' }, cockpit())
    track(t.id, { status: 'active', text: 'again' }, cockpit())
    const changes = eml.engrams.entries(t.id, ['change'])
    expect(changes.every(c => c.writer === 'brain' && c.field !== null)).toBe(true)
    expect(changes.map(c => c.text)).toEqual([
      'created (planned)', 'status planned → active', 'stage none → implementation', 'priority none → high',
      'waiting on nobody → lara · look', 'waits → lara · review', 'resolved: done', 'waiting on lara · look → nobody', 'reopened (active)',
    ])
    expect(changes.find(c => c.field === 'closed')?.to).toEqual({ status: 'resolved', outcome: 'done' })
    const raw = (eml as any).db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE kind = 'change' AND text IS NOT NULL`).get()
    expect(raw).toEqual({ n: 0 })
  })

  it('a mission has a journal: its changes, and notes through journal.append; every line names its op', () => {
    createObject(eml, 'mission', { id: 'n', name: 'N' }, agent())
    eml.apply({ name: 'object.update', input: { object: 'mission', id: 'n', patch: { status: 'paused', goal: 'the new goal' } } }, cockpit())
    expect(refusal(() => eml.apply({ name: 'journal.append', input: { object: 'mission', id: 'n', text: 'x', kind: 'handoff' } }, agent()))).toBeNull()
    expect(refusal(() => eml.apply({ name: 'journal.append', input: { object: 'mission', id: 'n', text: 'x', kind: 'progress' } }, agent()))).toMatch(/a note needs how/)
    eml.apply({ name: 'journal.append', input: { object: 'mission', id: 'n', text: 'went on', kind: 'progress', how: 'observed' } }, agent())
    const journal = eml.engrams.journal({ kind: 'mission', id: 'n' })
    expect(journal.map(e => [e.writer, e.field ?? e.note_kind, e.text])).toEqual([
      ['brain', 'created', 'created (active)'], ['brain', 'status', 'status active → paused'], ['brain', 'goal', 'goal changed'],
      ['agent', 'handoff', 'x'], ['agent', 'progress', 'went on'],
    ])
    const seqs = (eml as any).db.prepare('SELECT seq FROM op_log ORDER BY seq').all().map((r: { seq: number }) => r.seq)
    expect(journal.every(e => seqs.includes(e.op_seq))).toBe(true)
    expect(journal.map(e => e.op_seq)).toEqual([...journal.map(e => e.op_seq)].sort((a, b) => a! - b!))
    expect(readObjectJournal(eml, 'n')).toHaveLength(5)
  })

  it('renders every change field as the words the journal had before 29', () => {
    expect(renderChange({ field: 'waiting_on', from: { who: 'lara', why: 'which way?' }, to: null })).toBe('waiting on lara · which way? → nobody')
    expect(renderChange({ field: 'goal', from: null, to: true })).toBe('goal set')
    expect(renderChange({ field: 'goal', from: true, to: true })).toBe('goal changed')
    expect(renderChange({ field: 'goal', from: true, to: null })).toBe('goal cleared')
    expect(renderChange({ field: 'start_request', to: true })).toBe('start requested')
    expect(renderChange({ field: 'schedule', from: null, to: { crons: ['0 8 * * *'], time_zone: 'UTC' } })).toBe('schedule none → crons 0 8 * * * (UTC)')
    expect(renderChange({ field: 'bound', to: { type: 'decision', id: 'd', label: 'x' } })).toBe('decision taken: x (d)')
    expect(renderChange({ field: 'run', to: { id: 'r', event: 'started', origin: 'runner', driver: 'agent', agent: 'juno', ended: false } })).toBe('run r started (runner, agent, juno)')
    expect(renderChange({ field: 'status', from: 'active', to: 'invalidated', cause: 'with:t' })).toBe('closed with task t')
    expect(renderChange({ field: 'corrected', to: { fields: ['what', 'next'], session: 's2' } })).toBe('what, next corrected from session s2')
  })
})
