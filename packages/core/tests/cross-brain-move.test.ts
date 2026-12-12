import { describe, it, expect, afterAll } from 'vitest'
import { createHash } from 'crypto'
import { existsSync, mkdtempSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { EML, CommandError } from '../src'
import { listEntries } from '../src/entries'
import { verify } from '../src/log/rebuild'
import { MOVED_COLUMNS, brainRef, exportSet, setHash, type MovedRows } from '../src/log/move'
import { moveEngrams, planMove } from '../src/log/move-engrams'
import type { Env } from '../src/env'
import { createObject, updateObject, validDecision, validProfile, validRule, validStatus, validTask, writes } from './fixtures'

// v0.21 (spec cross-brain-move-spec, block 2): a set of engrams is exported
// from one brain as rows and imported into another as they are — ids,
// authorship, times, rev, journals, the relations inside the set, tags,
// subjects and the scope objects they need.

function brain(name: string, start = '2026-10-20T08:00:00.000Z'): EML {
  let t = Date.parse(start)
  let n = 0
  return new EML({
    dbPath: ':memory:', namespace: name,
    clock: () => new Date(t++).toISOString(),
    newId: () => `${createHash('sha1').update(name).digest('hex').slice(0, 8)}-0000-4000-8000-${(n++).toString(16).padStart(12, '0')}`,
  })
}

const raw = (eml: EML): Database.Database => (eml as any).db
const ids = (eml: EML, where = '1 = 1'): string[] => (raw(eml).prepare(`SELECT id FROM engrams WHERE ${where} ORDER BY ord`).all() as Array<{ id: string }>).map(r => r.id)
const opCount = (eml: EML) => (raw(eml).prepare('SELECT COUNT(*) AS n FROM op_log').get() as { n: number }).n

/** The import's input for `set` from `source`. */
const importOf = (source: EML, set: ReturnType<typeof exportSet>) => ({ source: brainRef(raw(source)), set_hash: set.set_hash, rows: set.rows })

function reject(f: () => unknown): CommandError {
  try { f() } catch (e) { if (e instanceof CommandError) return e; throw e }
  throw new Error('not rejected')
}

/**
 * A source brain: project p (child of project root) with a task and its
 * journal, a sub-task (part_of), a decision bound to the task, a superseded
 * decision, a rule outside the set that a learning's evidence names, and a
 * note outside the set related both ways.
 */
function source() {
  const eml = brain('source')
  const kai = eml.env({ handle: 'kai', session_id: 's1', model: 'm1', harness: 'h1', ingestion_method: 'mcp' })
  const ada = eml.env({ handle: 'ada', session_id: 's2', ingestion_method: 'direct' })
  createObject(eml, 'mission', { id: 'root', name: 'Root' }, kai)
  createObject(eml, 'mission', { id: 'p', name: 'P', parent_mission: 'root', metadata: { repo: 'r' }, status_tracks: 'the launch of P, in prose', started_at: '2026-03-15' }, kai)
  createObject(eml, 'mission', { id: 'elsewhere', name: 'Elsewhere' }, kai)
  createObject(eml, 'agent', { id: 'juno', name: 'Juno' }, kai)
  createObject(eml, 'user', { id: 'ada', name: 'Ada' }, kai)
  createObject(eml, 'tag', { name: 'ops', description: 'source ops' }, kai)
  createObject(eml, 'subject', { name: 'launch' }, kai)
  const task = writes(eml).store(validTask({ scope: 'mission.p', title: 'hub', status: 'active', tags: ['ops'], subjects: ['launch'] }), kai)
  const sub = writes(eml).store(validTask({ scope: 'mission.p', title: 'sub', parent_id: task.id }), kai)
  const bound = writes(eml).store(validDecision({ scope: 'mission.p', title: 'bound', task_id: task.id, properties: { binding: 'task' } }), ada)
  const old = writes(eml).store(validDecision({ scope: 'mission.p', title: 'old' }), kai)
  const next = writes(eml).store(validDecision({ scope: 'mission.p', title: 'next', supersedes: [old.id] }), ada)
  writes(eml).trackTask(sub.id, { status: 'resolved', outcome: 'done', text: 'finished' }, ada)
  writes(eml).trackTask(task.id, { text: 'progress', stage: 'implementation' }, kai)
  const rule = writes(eml).store(validRule({ scope: 'mission.elsewhere', title: 'outside-rule' }), kai)
  const learned = writes(eml).learn({ scope: 'agent.juno', title: 'ask-first', content: 'Ask first.', source: 'user', happened: 'once', quote: 'ask', rule_id: rule.id }, kai)
  if (!learned.written) throw new Error('learning not written')
  const outside = writes(eml).store(validDecision({ scope: 'mission.elsewhere', title: 'outside' }), kai)
  writes(eml).relate({ source_id: outside.id, target_id: task.id, relation: 'supports', detection_method: 'manual' }, kai)
  writes(eml).relate({ source_id: next.id, target_id: outside.id, relation: 'related_to', detection_method: 'manual' }, kai)
  const set = [task.id, sub.id, bound.id, old.id, next.id, learned.engram.id]
  return { eml, set, task, sub, bound, old, next, rule, learned: learned.engram, outside }
}

/** v0.29: a set's rows without the op each journal line names — the import's op in the target, its own op in the source. */
const withoutSeq = (r: MovedRows) => ({ ...r, entries: r.entries.map(({ op_seq: _s, ...e }) => e), mission_entries: r.mission_entries.map(({ op_seq: _s, ...e }) => e) })

describe('exportSet', () => {
  it('carries every stored column but ord', () => {
    const eml = brain('cols')
    for (const [table, cols] of Object.entries(MOVED_COLUMNS)) {
      const stored = (raw(eml).prepare('SELECT name FROM pragma_table_info(?)').all(table === 'mission_entries' ? 'entries' : table) as Array<{ name: string }>).map(c => c.name).filter(c => c !== 'ord')
      expect([...cols].sort(), table).toEqual(stored.sort())
    }
    eml.close()
  })

  it('the rows of the set and what moves with them, in a fixed order; the rest listed', () => {
    const s = source()
    const set = exportSet(raw(s.eml), [...s.set].reverse())
    const { rows } = set
    expect(rows.engrams.map(e => e.id)).toEqual(ids(s.eml).filter(id => s.set.includes(id)))
    expect(rows.engrams.every(e => !('ord' in e))).toBe(true)
    // the project with its parent first; the learning's agent
    expect(rows.missions.map(p => p.id)).toEqual(['root', 'p'])
    expect(rows.users).toEqual([])
    expect(rows.entities).toEqual([])
    expect(rows.agents.map(a => a.id)).toEqual(['juno'])
    expect(rows.tags).toEqual([expect.objectContaining({ id: 'ops', description: 'source ops' })])
    expect(rows.subjects.map(x => x.id)).toEqual(['launch'])
    // relations inside the set: part_of, the task binding, supersedes
    expect(rows.relations.some(r => r.source_id === s.bound.id && r.target_id === s.task.id)).toBe(true)
    expect(rows.relations.some(r => r.relation === 'part_of' && r.source_id === s.sub.id && r.target_id === s.task.id)).toBe(true)
    expect(rows.relations.some(r => r.relation === 'supersedes' && r.source_id === s.next.id && r.target_id === s.old.id)).toBe(true)
    // entries by ord, the journal with its authors; v0.29: the carried missions' journals apart
    const ords = (raw(s.eml).prepare(`SELECT id FROM entries WHERE object_kind = 'engram' AND object_id IN (SELECT value FROM json_each(?)) ORDER BY ord`).all(JSON.stringify(rows.engrams.map(e => e.id))) as Array<{ id: string }>).map(r => r.id)
    expect(rows.mission_entries.map(e => e.object_id)).toEqual(expect.arrayContaining(['root', 'p']))
    expect(rows.entries.map(e => e.id)).toEqual(ords)
    expect(rows.entries.some(e => e.author === 'ada' && e.text === 'finished')).toBe(true)
    // crossing relations both ways; the learning's rule stays as an external reference
    expect(set.crossing.map(r => [r.source_id, r.target_id]).sort()).toEqual([[s.next.id, s.outside.id], [s.outside.id, s.task.id]].sort())
    expect(set.external_refs).toEqual([expect.objectContaining({ engram_id: s.learned.id, rule_id: s.rule.id })])
    expect(set.set_hash).toBe(setHash(rows))
    s.eml.close()
  })

  it('the set hash does not depend on key order', () => {
    const s = source()
    const { rows, set_hash } = exportSet(raw(s.eml), s.set)
    const reordered = Object.fromEntries(Object.entries(rows).reverse().map(([t, list]) => [t, list.map(r => Object.fromEntries(Object.entries(r).reverse()))])) as MovedRows
    expect(setHash(reordered)).toBe(set_hash)
    s.eml.close()
  })

  it('refuses an unknown id, an empty set and an id named twice', () => {
    const s = source()
    expect(reject(() => exportSet(raw(s.eml), [s.task.id, 'nope'])).code).toBe('NOT_FOUND')
    expect(reject(() => exportSet(raw(s.eml), [])).code).toBe('INVALID')
    const twice = reject(() => exportSet(raw(s.eml), [s.task.id, s.sub.id, s.task.id]))
    expect(twice.code).toBe('INVALID')
    expect(twice.message).toMatch(new RegExp(`${s.task.id} twice`))
    s.eml.close()
  })

  it('a scope object or a parent missing in the source is NOT_FOUND', () => {
    const s = source()
    raw(s.eml).prepare("DELETE FROM agents WHERE id = 'juno'").run()
    const agent = reject(() => exportSet(raw(s.eml), s.set))
    expect(agent.code).toBe('NOT_FOUND')
    expect(agent.message).toMatch(/agents juno not found/)
    raw(s.eml).pragma('foreign_keys = OFF')
    raw(s.eml).prepare("DELETE FROM missions WHERE id = 'root'").run()
    const parent = reject(() => exportSet(raw(s.eml), [s.task.id]))
    expect(parent.code).toBe('NOT_FOUND')
    expect(parent.message).toMatch(/mission root not found .*a parent/)
    s.eml.close()
  })

  it('lists the entries outside the set that name an engram in it', () => {
    const s = source()
    const set = exportSet(raw(s.eml), [s.rule.id])
    expect(set.incoming_refs).toEqual([expect.objectContaining({ engram_id: s.learned.id, rule_id: s.rule.id })])
    expect(set.external_refs).toEqual([])
    expect(exportSet(raw(s.eml), s.set).incoming_refs).toEqual([])
    s.eml.close()
  })

  it('the set hash covers the set\'s own rows, not the registry rows', () => {
    const s = source()
    const before = exportSet(raw(s.eml), s.set)
    updateObject(s.eml, 'project', 'p', { description: 'changed' })
    updateObject(s.eml, 'tag', 'ops', { description: 'changed' })
    const after = exportSet(raw(s.eml), s.set)
    expect(after.rows.missions).not.toEqual(before.rows.missions)
    expect(after.set_hash).toBe(before.set_hash)
    writes(s.eml).trackTask(s.task.id, { text: 'a new entry' })
    expect(exportSet(raw(s.eml), s.set).set_hash).not.toBe(before.set_hash)
    s.eml.close()
  })
})

describe('engram.import', () => {
  it('writes the rows as they are, appends them in source order and the target verifies', () => {
    const s = source()
    const set = exportSet(raw(s.eml), s.set)
    const target = brain('target', '2026-10-26T08:00:00.000Z')
    const env = target.env({ handle: 'mover', ingestion_method: 'other' })
    createObject(target, 'project', { id: 'there', name: 'There' }, env)
    writes(target).store(validDecision({ scope: 'mission.there', title: 'already-here' }), env)
    const before = { engrams: ids(target).length }

    const result = target.apply({ name: 'engram.import', input: importOf(s.eml, set) }, env)
    expect(result.moved).toEqual({ engrams: 6, entries: set.rows.entries.length, relations: set.rows.relations.length })
    expect(result.created).toEqual({ missions: ['root', 'p'], entities: [], users: [], agents: ['juno'], tags: ['ops'], subjects: ['launch'] })
    // free-text status_tracks and a date-only started_at go in as they are
    expect(target.missions.get('p')).toMatchObject({ status_tracks: 'the launch of P, in prose', started_at: '2026-03-15' })

    // the target's export of the set is the source's, row for row — but every journal line names the import's op (v0.29)
    const importSeq = (raw(target).prepare('SELECT MAX(seq) AS seq FROM op_log').get() as { seq: number }).seq
    const exported = exportSet(raw(target), s.set).rows
    expect([...exported.entries, ...exported.mission_entries].every(e => e.op_seq === importSeq)).toBe(true)
    expect(withoutSeq(exported)).toEqual(withoutSeq(set.rows))
    // after the target's own rows, in source order
    expect(ids(target).slice(before.engrams)).toEqual(set.rows.engrams.map(e => e.id))
    // the journal reads the same, ties included
    const lines = (db: Database.Database, id: string) => listEntries(db, id).map(({ op_seq: _s, ...e }) => e)
    expect(lines(raw(target), s.task.id)).toEqual(lines(raw(s.eml), s.task.id))
    expect(lines(raw(target), s.sub.id)).toEqual(lines(raw(s.eml), s.sub.id))
    // reads see it as the source did, but for its ord here and the crossing relation that stayed behind
    const read = (eml: EML) => { const { ord: _ord, relations: _rel, entries, ...rest } = eml.engrams.get(s.task.id) as any; return { ...rest, entries: entries.map(({ op_seq: _s, ...e }: any) => e) } }
    expect(read(target)).toEqual(read(s.eml))
    // the op: the mover's, with the source named
    const op = JSON.parse((raw(target).prepare('SELECT payload FROM op_log ORDER BY seq DESC LIMIT 1').get() as { payload: string }).payload)
    expect(op).toMatchObject({ call: 'engram.import', provenance: { handle: 'mover' }, args: { source: brainRef(raw(s.eml)), set_hash: set.set_hash } })

    expect(verify(raw(target))).toMatchObject({ ok: true })
    target.close()
    s.eml.close()
  })

  it('keeps registry rows the target already has as they are', () => {
    const s = source()
    const set = exportSet(raw(s.eml), s.set)
    const target = brain('target')
    const env = target.env({ handle: 'mover' })
    createObject(target, 'project', { id: 'root', name: 'Target root' }, env)
    createObject(target, 'tag', { name: 'ops', description: 'target ops' }, env)
    const result = target.apply({ name: 'engram.import', input: importOf(s.eml, set) }, env)
    expect(result.created.missions).toEqual(['p'])
    expect(result.created.tags).toEqual([])
    expect(target.missions.get('root')!.name).toBe('Target root')
    expect(target.tags.get('ops')!.description).toBe('target ops')
    expect(verify(raw(target))).toMatchObject({ ok: true })
    target.close()
    s.eml.close()
  })

  it('creates a carried parent project only when a project it creates needs it', () => {
    const s = source()
    const set = exportSet(raw(s.eml), s.set)
    const target = brain('target')
    createObject(target, 'project', { id: 'p', name: 'P here' })
    const result = target.apply({ name: 'engram.import', input: importOf(s.eml, set) })
    expect(result.created.missions).toEqual([])
    expect(target.missions.get('root')).toBeNull()
    expect(target.missions.get('p')!.name).toBe('P here')
    expect(verify(raw(target))).toMatchObject({ ok: true })
    target.close(); s.eml.close()
  })

  describe('refuses, and writes nothing', () => {
    const attempt = (target: EML, input: unknown): CommandError => {
      const before = opCount(target)
      const err = reject(() => target.apply({ name: 'engram.import', input: input as never }))
      expect(opCount(target)).toBe(before)
      return err
    }
    /** rows changed by `f`, with their hash recomputed. */
    const edited = (s: ReturnType<typeof source>, f: (rows: MovedRows) => void) => {
      const set = exportSet(raw(s.eml), s.set)
      f(set.rows)
      return { source: brainRef(raw(s.eml)), set_hash: setHash(set.rows), rows: set.rows }
    }

    it('an id the target has (an import twice)', () => {
      const s = source()
      const target = brain('target')
      const input = importOf(s.eml, exportSet(raw(s.eml), s.set))
      target.apply({ name: 'engram.import', input })
      const err = attempt(target, input)
      expect(err.code).toBe('CONFLICT')
      expect(err.message).toMatch(/already in this brain/)
      target.close(); s.eml.close()
    })

    it('an active core profile or an active status next to a carried one', () => {
      const s = source()
      const env = s.eml.env({ handle: 'kai' })
      const profile = writes(s.eml).store(validProfile({ scope: 'user.ada', title: 'ada', properties: { core: true } }), env)
      const status = writes(s.eml).store(validStatus({ scope: 'mission.p' }), env)
      const target = brain('target')
      createObject(target, 'user', { id: 'ada', name: 'Ada' })
      createObject(target, 'project', { id: 'p', name: 'P' })
      writes(target).store(validProfile({ scope: 'user.ada', title: 'ada-here', properties: { core: true } }))
      writes(target).store(validStatus({ scope: 'mission.p' }))
      const err = attempt(target, importOf(s.eml, exportSet(raw(s.eml), [profile.id, status.id])))
      expect(err.code).toBe('CONFLICT')
      expect(err.message).toMatch(/user\.ada has an active core profile/)
      expect(err.message).toMatch(/mission\.p has an active status/)
      target.close(); s.eml.close()
    })

    it('a set hash that does not match the rows', () => {
      const s = source()
      const target = brain('target')
      const input = importOf(s.eml, exportSet(raw(s.eml), s.set))
      const err = attempt(target, { ...input, set_hash: '0'.repeat(64) })
      expect(err.code).toBe('INVALID')
      expect(err.message).toMatch(/set_hash does not match/)
      target.close(); s.eml.close()
    })

    it('a row that points outside the set, a scope object not carried, a missing column', () => {
      const s = source()
      const target = brain('target')
      expect(attempt(target, edited(s, rows => { rows.engrams = rows.engrams.filter(e => e.id !== s.sub.id) })).message).toMatch(/is not in the set/)
      expect(attempt(target, edited(s, rows => { rows.agents = [] })).message).toMatch(/scope object of agent\.juno is not carried/)
      expect(attempt(target, edited(s, rows => { delete rows.engrams[0].rev })).message).toMatch(/has the columns/)
      expect(attempt(target, edited(s, rows => { rows.missions.reverse() })).message).toMatch(/comes before its parent/)
      target.close(); s.eml.close()
    })

    it('a project whose parent is neither carried nor in the target', () => {
      const s = source()
      const target = brain('target')
      const err = attempt(target, edited(s, rows => { rows.missions = rows.missions.filter(p => p.id !== 'root'); rows.mission_entries = rows.mission_entries.filter(e => e.object_id !== 'root') }))
      expect(err.code).toBe('CONFLICT')
      expect(err.message).toMatch(/mission p needs its parent root/)
      target.close(); s.eml.close()
    })

    it('a column the schema would not take: each INVALID, naming the row', () => {
      const s = source()
      const target = brain('target')
      const refused = (f: (rows: MovedRows) => void, message: RegExp) => {
        const err = attempt(target, edited(s, f))
        expect(err.code).toBe('INVALID')
        expect(err.message).toMatch(message)
      }
      refused(rows => { rows.engrams[0].properties = '{not json' }, /rows\.engrams\[0\] \(.+\)\.properties is JSON text/)
      refused(rows => { rows.missions[0].metadata = 'nope' }, /rows\.missions\[0\] \(root\)\.metadata is JSON text/)
      refused(rows => { rows.entries[0].id = 7 }, /rows\.entries\[0\]\.id is text/)
      refused(rows => { rows.entries.push({ ...rows.entries[0] }) }, /appears twice in rows\.entries/)
      refused(rows => { rows.engrams[1].created_at = '2026-10-20' }, /rows\.engrams\[1\] .*created_at is an ISO-8601 UTC time/)
      refused(rows => { rows.entries[0].at = '2026-10-20T08:00:00Z' }, /\.at is an ISO-8601 UTC time/)
      refused(rows => { rows.engrams[0].rev = 0 }, /rev is an integer ≥ 1/)
      refused(rows => { rows.engrams[0].rev = 1.5 }, /rev is an integer/)
      refused(rows => { rows.engrams[0].scope = 'project' }, /rows\.engrams\[0\] .*Invalid scope "project"/)
      refused(rows => { rows.engrams[0].type = 'wish' }, /rows\.engrams\[0\] \(.+\): CHECK constraint failed/)
      refused(rows => { rows.engrams[0].status = 'gone' }, /rows\.engrams\[0\] \(.+\): CHECK constraint failed/)
      refused(rows => { rows.relations[0].relation = 'likes' }, /rows\.relations\[0\] \(.+\): CHECK constraint failed/)
      // each value of its column's type in the schema
      refused(rows => { rows.engrams[0].title = 42 }, /rows\.engrams\[0\] .*\.title is text or null/)
      refused(rows => { rows.engrams[0].content = 7 }, /\.content is text\./)
      refused(rows => { rows.engrams[0].content = null }, /\.content is text/)
      refused(rows => { rows.relations[0].strength = 'strong' }, /rows\.relations\[0\] .*\.strength is a number/)
      refused(rows => { rows.missions[1].started_at = 'last spring' }, /rows\.missions\[1\] \(p\)\.started_at is an ISO-8601 date/)
      expect(ids(target)).toEqual([])
      target.close(); s.eml.close()
    })

    it('a registry row no engram of the set needs', () => {
      const s = source()
      const target = brain('target')
      expect(attempt(target, edited(s, rows => { rows.tags.push({ ...rows.tags[0], id: 'extra' }) })).message).toMatch(/rows\.tags carries extra, which no engram of the set needs/)
      expect(attempt(target, edited(s, rows => { rows.missions.push({ ...rows.missions[0], id: 'stray', parent_mission: null }) })).message).toMatch(/rows\.missions carries stray/)
      expect(attempt(target, edited(s, rows => { rows.entities.push({ id: 'acme', name: 'Acme', kind: 'org', status: 'active', description: null, metadata: null, status_tracks: null, created_at: '2026-10-20T08:00:00.000Z', updated_at: '2026-10-20T08:00:00.000Z' }) })).message).toMatch(/rows\.entities carries acme/)
      target.close(); s.eml.close()
    })

    it('a relation twice, in the rows or in the target under another id', () => {
      const s = source()
      const target = brain('target')
      expect(attempt(target, edited(s, rows => { rows.relations.push({ ...rows.relations[0], id: 'again' }) })).message).toMatch(/relation again repeats/)
      const partOf = exportSet(raw(s.eml), s.set).rows.relations.find(r => r.relation === 'part_of')!
      raw(target).prepare(`INSERT INTO relations (id, source_id, target_id, relation, detection_method, strength, created_at, ord)
        VALUES ('dangling', ?, ?, 'part_of', 'manual', 1, '2026-10-20T08:00:00.000Z', (SELECT COALESCE(MAX(ord), 0) + 1 FROM relations))`).run(partOf.source_id, partOf.target_id)
      const err = attempt(target, importOf(s.eml, exportSet(raw(s.eml), s.set)))
      expect(err.code).toBe('CONFLICT')
      expect(err.message).toMatch(new RegExp(`relation ${partOf.id} .* is already in this brain under another id`))
      target.close(); s.eml.close()
    })
  })
})

describe('engram.move_out', () => {
  /** The set imported into a target; what the source's move_out names. */
  function imported(s: ReturnType<typeof source>) {
    const set = exportSet(raw(s.eml), s.set)
    const target = brain('target')
    target.apply({ name: 'engram.import', input: importOf(s.eml, set) })
    const op_id = (raw(target).prepare('SELECT op_id FROM op_log ORDER BY seq DESC LIMIT 1').get() as { op_id: string }).op_id
    const input = { ids: s.set, set_hash: set.set_hash, drop_relations: set.crossing.map(r => r.id), target: { brain: brainRef(raw(target)).brain, op_id } }
    return { set, target, input }
  }
  const count = (eml: EML, sql: string, ...params: unknown[]) => (raw(eml).prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...params) as { n: number }).n

  it('removes the set and the crossing relations; registries, scope objects and the rest stay; the source verifies', () => {
    const s = source()
    const { set, target, input } = imported(s)
    const relationsBefore = count(s.eml, 'relations')
    const result = s.eml.apply({ name: 'engram.move_out', input })
    expect(result).toEqual({
      removed: { engrams: 6, entries: set.rows.entries.length, relations: set.rows.relations.length + set.crossing.length },
      dropped_relations: set.crossing.map(r => r.id).sort(),
    })
    const json = JSON.stringify(s.set)
    const inSet = '(SELECT value FROM json_each(?))'
    expect(count(s.eml, `engrams WHERE id IN ${inSet}`, json)).toBe(0)
    expect(count(s.eml, `engrams_fts WHERE id IN ${inSet}`, json)).toBe(0)
    expect(count(s.eml, `entries WHERE object_kind = 'engram' AND object_id IN ${inSet}`, json)).toBe(0)
    expect(count(s.eml, `engram_tags WHERE engram_id IN ${inSet}`, json)).toBe(0)
    expect(count(s.eml, `engram_subjects WHERE engram_id IN ${inSet}`, json)).toBe(0)
    expect(count(s.eml, `relations WHERE source_id IN ${inSet} OR target_id IN ${inSet}`, json, json)).toBe(0)
    expect(count(s.eml, 'relations')).toBe(relationsBefore - set.rows.relations.length - set.crossing.length)
    // what stays: the engrams outside the set, the registries, the scope objects
    expect(s.eml.engrams.get(s.outside.id)).toBeTruthy()
    expect(s.eml.engrams.get(s.rule.id)).toBeTruthy()
    expect(s.eml.tags.get('ops')).toBeTruthy()
    expect(s.eml.subjects.get('launch')).toBeTruthy()
    expect(s.eml.missions.get('p')).toBeTruthy()
    expect(s.eml.agents.get('juno')).toBeTruthy()
    // the op names the import in the target
    const op = JSON.parse((raw(s.eml).prepare('SELECT payload FROM op_log ORDER BY seq DESC LIMIT 1').get() as { payload: string }).payload)
    expect(op).toMatchObject({ call: 'engram.move_out', args: { target: input.target, set_hash: set.set_hash } })

    expect(verify(raw(s.eml))).toMatchObject({ ok: true })
    expect(verify(raw(target))).toMatchObject({ ok: true })
    target.close(); s.eml.close()
  })

  describe('refuses, and removes nothing', () => {
    const attempt = (eml: EML, input: unknown): CommandError => {
      const before = { ops: opCount(eml), engrams: count(eml, 'engrams'), relations: count(eml, 'relations') }
      const err = reject(() => eml.apply({ name: 'engram.move_out', input: input as never }))
      expect({ ops: opCount(eml), engrams: count(eml, 'engrams'), relations: count(eml, 'relations') }).toEqual(before)
      return err
    }

    it('a set that changed since the import', () => {
      const s = source()
      const { target, input } = imported(s)
      writes(s.eml).trackTask(s.task.id, { text: 'written after the import' })
      const err = attempt(s.eml, input)
      expect(err.code).toBe('CONFLICT')
      expect(err.message).toMatch(/the set changed since it was imported/)
      target.close(); s.eml.close()
    })

    it('drop_relations that are not exactly the crossing relations', () => {
      const s = source()
      const { target, input } = imported(s)
      expect(attempt(s.eml, { ...input, drop_relations: input.drop_relations.slice(1) }).code).toBe('CONFLICT')
      expect(attempt(s.eml, { ...input, drop_relations: [...input.drop_relations, 'another'] }).message).toMatch(/must name exactly the relations crossing/)
      // a new crossing relation after the import
      const other = writes(s.eml).store(validDecision({ scope: 'mission.elsewhere', title: 'later' }))
      writes(s.eml).relate({ source_id: other.id, target_id: s.old.id, relation: 'supports', detection_method: 'manual' })
      expect(attempt(s.eml, input).code).toBe('CONFLICT')
      target.close(); s.eml.close()
    })

    it('an unknown id, and input of the wrong shape', () => {
      const s = source()
      const { target, input } = imported(s)
      expect(attempt(s.eml, { ...input, ids: [...input.ids, 'nope'] }).code).toBe('NOT_FOUND')
      expect(attempt(s.eml, { ...input, ids: [] }).code).toBe('INVALID')
      expect(attempt(s.eml, { ...input, set_hash: 'x' }).code).toBe('INVALID')
      expect(attempt(s.eml, { ...input, target: { brain: 'b' } }).code).toBe('INVALID')
      expect(attempt(s.eml, { ...input, extra: 1 }).code).toBe('INVALID')
      target.close(); s.eml.close()
    })
  })
})

describe('moveEngrams', () => {
  // spec cross-brain-move-spec §3–§5: the two ops in the order that loses
  // nothing, the source backed up and locked, a resume after a failure between
  // the two commits.
  const dirs: string[] = []
  const dir = () => { const d = mkdtempSync(join(tmpdir(), 'eml-move-')); dirs.push(d); return d }
  afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
  const count = (eml: EML, sql: string, ...params: unknown[]) => (raw(eml).prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...params) as { n: number }).n
  /** A target with rows of its own. */
  function target() {
    const eml = brain('target', '2026-10-26T08:00:00.000Z')
    createObject(eml, 'mission', { id: 'there', name: 'There' })
    writes(eml).store(validDecision({ scope: 'mission.there', title: 'already-here' }))
    return eml
  }
  const args = (s: ReturnType<typeof source>, to: EML, backup_path: string) =>
    ({ source: raw(s.eml), target: { db: raw(to) }, ids: s.set, plan_hash: planMove({ source: raw(s.eml), target: raw(to), ids: s.set }).plan_hash, backup_path })
  const rejected = async (f: () => Promise<unknown>): Promise<CommandError> => {
    try { await f() } catch (e) { if (e instanceof CommandError) return e; throw e }
    throw new Error('not rejected')
  }
  /** The env of a move whose source write fails: the import commits, then the move_out cannot draw its op_id. */
  const crashAfterImport = (env: Env): Env => {
    let n = 0
    return { ...env, newId: () => { if (++n === 2) throw new Error('crash between the commits'); return env.newId() } }
  }
  const unlocked = (eml: EML) => {
    expect(raw(eml).inTransaction).toBe(false)
    writes(eml).store(validDecision({ scope: 'mission.elsewhere', title: `written-after-${opCount(eml)}` }))
  }

  it('planMove: what would move, what crosses, what the target would create; reads only', () => {
    const s = source()
    const to = target()
    const before = [opCount(s.eml), opCount(to)]
    const plan = planMove({ source: raw(s.eml), target: raw(to), ids: s.set })
    const set = exportSet(raw(s.eml), s.set)
    expect(plan.set_hash).toBe(set.set_hash)
    expect(plan.moved).toEqual({ engrams: 6, entries: set.rows.entries.length, relations: set.rows.relations.length })
    expect(plan.crossing.map(c => [c.relation, c.direction, c.other.title]).sort()).toEqual([['related_to', 'out', 'outside'], ['supports', 'in', 'outside']])
    expect(plan.external_refs).toEqual(set.external_refs)
    expect(plan.incoming_refs).toEqual([])
    expect(planMove({ source: raw(s.eml), target: raw(to), ids: [s.rule.id] }).incoming_refs).toEqual([expect.objectContaining({ engram_id: s.learned.id })])
    expect(plan.created).toEqual({ missions: ['root', 'p'], entities: [], users: [], agents: ['juno'], tags: ['ops'], subjects: ['launch'] })
    expect(plan.collisions).toEqual([])
    // a set the import would refuse for its rows is not shown as clean
    raw(s.eml).prepare("UPDATE missions SET metadata = 'not json' WHERE id = 'p'").run()
    expect(planMove({ source: raw(s.eml), target: raw(to), ids: s.set }).collisions).toEqual([expect.stringMatching(/rows\.missions\[1\] \(p\)\.metadata is JSON text/)])
    raw(s.eml).prepare(`UPDATE missions SET metadata = '{"repo":"r"}' WHERE id = 'p'`).run()
    expect(plan.resume).toBeNull()
    // a collision the import would refuse is listed: part of the set is in the target already
    to.apply({ name: 'engram.import', input: importOf(s.eml, exportSet(raw(s.eml), [s.set[0]])) })
    const clash = planMove({ source: raw(s.eml), target: raw(to), ids: s.set })
    expect(clash.collisions).toEqual(expect.arrayContaining([`engrams ${s.set[0]} already in this brain`]))
    expect(clash.resume).toBeNull()
    expect(opCount(s.eml)).toBe(before[0])
    to.close(); s.eml.close()
  })

  it('moves the mixed set: in the target as it was, gone from the source, the source backed up; both verify', async () => {
    const s = source()
    const to = target()
    const set = exportSet(raw(s.eml), s.set)
    const backup = join(dir(), 'source.db')
    const result = await moveEngrams(args(s, to, backup), s.eml.env({ handle: 'mover', ingestion_method: 'other' }))

    const last = (eml: EML) => raw(eml).prepare('SELECT seq, op_id FROM op_log ORDER BY seq DESC LIMIT 1').get()
    expect(result).toEqual({
      backup_path: backup, ids: s.set, import: last(to), move_out: last(s.eml),
      moved: { engrams: 6, entries: set.rows.entries.length, relations: set.rows.relations.length },
      created: { missions: ['root', 'p'], entities: [], users: [], agents: ['juno'], tags: ['ops'], subjects: ['launch'] },
      dropped_relations: set.crossing.map(r => r.id).sort(), external_refs: set.external_refs, incoming_refs: [], resumed: false,
    })
    expect(withoutSeq(exportSet(raw(to), s.set).rows)).toEqual(withoutSeq(set.rows))
    expect(count(s.eml, 'engrams WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(s.set))).toBe(0)
    // the backup is the source before the move, owner-only (Windows has no POSIX mode bits)
    if (process.platform !== 'win32') expect(statSync(backup).mode & 0o777).toBe(0o600)
    const copy = new Database(backup, { readonly: true })
    expect((copy.prepare('SELECT COUNT(*) AS n FROM engrams WHERE id IN (SELECT value FROM json_each(?))').get(JSON.stringify(s.set)) as { n: number }).n).toBe(6)
    copy.close()

    unlocked(s.eml)
    expect(verify(raw(s.eml))).toMatchObject({ ok: true })
    expect(verify(raw(to))).toMatchObject({ ok: true })
    to.close(); s.eml.close()
  })

  it('an import the target refuses: both brains unchanged, the source unlocked', async () => {
    const s = source()
    const status = writes(s.eml).store(validStatus({ scope: 'mission.p' }))
    const to = target()
    createObject(to, 'project', { id: 'p', name: 'P' })
    writes(to).store(validStatus({ scope: 'mission.p' }))
    const before = [opCount(s.eml), opCount(to)]
    const ids = [...s.set, status.id]
    const err = await rejected(() => moveEngrams({ ...args(s, to, join(dir(), 'a.db')), ids, plan_hash: planMove({ source: raw(s.eml), target: raw(to), ids }).plan_hash }, s.eml.env()))
    expect(err.code).toBe('CONFLICT')
    expect(err.message).toMatch(/mission\.p has an active status/)
    // a plan that is not the current one: refused before the import
    expect((await rejected(() => moveEngrams({ ...args(s, to, join(dir(), 'b.db')), plan_hash: 'stale' }, s.eml.env()))).message).toMatch(/plan changed .* Nothing was moved/)
    expect([opCount(s.eml), opCount(to)]).toEqual(before)
    unlocked(s.eml)
    expect(verify(raw(s.eml))).toMatchObject({ ok: true })
    expect(verify(raw(to))).toMatchObject({ ok: true })
    to.close(); s.eml.close()
  })

  it('a failure between the two commits: the set is in both; the same move again resumes', async () => {
    const s = source()
    const to = target()
    const before = opCount(s.eml)
    await expect(moveEngrams(args(s, to, join(dir(), 'a.db')), crashAfterImport(s.eml.env()))).rejects.toThrow(/crash between the commits/)
    expect(opCount(s.eml)).toBe(before)
    expect(count(s.eml, 'engrams WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(s.set))).toBe(6)
    expect(count(to, 'engrams WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(s.set))).toBe(6)
    unlocked(s.eml)
    const imported = raw(to).prepare('SELECT seq, op_id FROM op_log ORDER BY seq DESC LIMIT 1').get()

    const result = await moveEngrams(args(s, to, join(dir(), 'b.db')), s.eml.env())
    expect(result.resumed).toBe(true)
    expect(result.import).toEqual(imported)
    expect(result.created).toEqual({ missions: [], entities: [], users: [], agents: [], tags: [], subjects: [] })
    // no second import in the target
    expect(raw(to).prepare('SELECT seq, op_id FROM op_log ORDER BY seq DESC LIMIT 1').get()).toEqual(imported)
    expect(count(s.eml, 'engrams WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(s.set))).toBe(0)
    expect(verify(raw(s.eml))).toMatchObject({ ok: true })
    expect(verify(raw(to))).toMatchObject({ ok: true })
    to.close(); s.eml.close()
  })

  it('an id named twice: INVALID before the backup', async () => {
    const s = source()
    const to = target()
    const backup = join(dir(), 'a.db')
    const err = await rejected(() => moveEngrams({ ...args(s, to, backup), ids: [...s.set, s.task.id] }, s.eml.env()))
    expect(err.code).toBe('INVALID')
    expect(existsSync(backup)).toBe(false)
    to.close(); s.eml.close()
  })

  it('a registry edit in the source between the commits: the resume still goes through', async () => {
    const s = source()
    const to = target()
    await expect(moveEngrams(args(s, to, join(dir(), 'a.db')), crashAfterImport(s.eml.env()))).rejects.toThrow(/crash/)
    updateObject(s.eml, 'project', 'p', { description: 'edited after the import' })
    updateObject(s.eml, 'subject', 'launch', { description: 'edited too' })
    const result = await moveEngrams(args(s, to, join(dir(), 'b.db')), s.eml.env())
    expect(result.resumed).toBe(true)
    expect(count(s.eml, 'engrams WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(s.set))).toBe(0)
    // the target keeps the registry rows it got with the import
    expect(to.missions.get('p')!.description).not.toBe('edited after the import')
    expect(verify(raw(s.eml))).toMatchObject({ ok: true })
    expect(verify(raw(to))).toMatchObject({ ok: true })
    to.close(); s.eml.close()
  })

  it('a resume after the source changed is refused; both keep their rows', async () => {
    const s = source()
    const to = target()
    await expect(moveEngrams(args(s, to, join(dir(), 'a.db')), crashAfterImport(s.eml.env()))).rejects.toThrow(/crash/)
    writes(s.eml).trackTask(s.task.id, { text: 'written after the failed move' })
    const before = [opCount(s.eml), opCount(to)]
    const err = await rejected(() => moveEngrams(args(s, to, join(dir(), 'b.db')), s.eml.env()))
    expect(err.code).toBe('CONFLICT')
    expect(err.message).toMatch(/already in this brain/)
    expect([opCount(s.eml), opCount(to)]).toEqual(before)
    unlocked(s.eml)
    expect(verify(raw(s.eml))).toMatchObject({ ok: true })
    expect(verify(raw(to))).toMatchObject({ ok: true })
    to.close(); s.eml.close()
  })
})
