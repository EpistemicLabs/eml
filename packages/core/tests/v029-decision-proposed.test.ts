import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { EML } from '../src'
import { hygieneCheck } from '../src/hygiene'
import { validDecision, validTask, writes } from './fixtures'

// Schema 29 (decision decision-proposed-state-and-reach-binding): a decision can
// be written proposed and becomes active only on the user's yes (agreed); binding
// asks for reach, and the decisions taken in a task before 29 are asked once.

let t = Date.parse('2026-12-11T08:00:00.000Z')
let eml: EML
const env = () => eml.env({ handle: 'juno', session_id: 's1', model: 'm', harness: 'h', ingestion_method: 'mcp' })
const update = (id: string, patch: Record<string, unknown>) => eml.apply({ name: 'engram.update', input: { id, patch } }, env())
const create = (input: Record<string, unknown>) => writes(eml).store(input as never, env())
const raw = (): Database.Database => (eml as any).db

beforeEach(() => {
  eml = new EML({ dbPath: ':memory:', namespace: 'test', clock: () => new Date(t++).toISOString() })
  eml.apply({ name: 'object.create', input: { object: 'mission', fields: { id: 'q', name: 'Q', goal: 'it is done', kpi: { due: '2027-01-01' }, mode: 'ends' } } }, env())
})

describe('a proposed decision', () => {
  it('is written proposed and keeps that in its journal', () => {
    const d = create(validDecision({ scope: 'mission.q', title: 'p', status: 'proposed' }))
    expect(d.status).toBe('proposed')
    const got = eml.engrams.get(d.id)!
    expect(got.entries?.some(e => e.kind === 'change' && /created \(proposed\)/.test(e.text ?? ''))).toBe(true)
  })

  it('takes no other status than active or proposed on create', () => {
    expect(() => create(validDecision({ scope: 'mission.q', title: 'p', status: 'planned' }))).toThrow(/created active or proposed/)
  })

  it('takes neither agreed nor supersedes before the yes', () => {
    const old = create(validDecision({ scope: 'mission.q', title: 'old' }))
    expect(() => create(validDecision({ scope: 'mission.q', title: 'p', status: 'proposed', properties: { agreed: 'yes' } }))).toThrow(/no agreed yet/)
    expect(() => create(validDecision({ scope: 'mission.q', title: 'p', status: 'proposed', supersedes: [old.id] }))).toThrow(/supersedes nothing yet/)
  })

  it('becomes active only with agreed, and supersedes with the yes', () => {
    const old = create(validDecision({ scope: 'mission.q', title: 'old' }))
    const d = create(validDecision({ scope: 'mission.q', title: 'p', status: 'proposed' }))
    expect(() => update(d.id, { status: 'active' })).toThrow(/proposed decision/)
    expect(() => update(d.id, { properties: { agreed: 'yes' } })).toThrow(/pass it with status=active/)
    const r = update(d.id, { status: 'active', properties: { agreed: 'ja, so machen' }, supersedes: [old.id] }) as any
    expect(r.status).toBe('active')
    expect(r.properties.agreed).toBe('ja, so machen')
    expect(r.properties.review_due_at).toBeDefined()
    expect(eml.engrams.get(old.id)!.status).toBe('superseded')
  })

  it('needs agreed also after a no', () => {
    const d = create(validDecision({ scope: 'mission.q', title: 'p', status: 'proposed' }))
    update(d.id, { status: 'invalidated' })
    expect(() => update(d.id, { status: 'active' })).toThrow(/proposed decision/)
    expect((update(d.id, { status: 'active', properties: { agreed: 'doch' } }) as any).status).toBe('active')
  })

  it('a decision written active is reactivated without agreed, as before', () => {
    const d = create(validDecision({ scope: 'mission.q', title: 'a' }))
    update(d.id, { status: 'invalidated' })
    expect((update(d.id, { status: 'active' }) as any).status).toBe('active')
  })

  it('is replaced by an active decision', () => {
    const p = create(validDecision({ scope: 'mission.q', title: 'p', status: 'proposed' }))
    create(validDecision({ scope: 'mission.q', title: 'p', supersedes: [p.id] }))
    expect(eml.engrams.get(p.id)!.status).toBe('superseded')
  })

  it('bound to a task closes invalidated with it, whatever the outcome', () => {
    const task = create(validTask({ scope: 'mission.q', title: 'tk', status: 'active' }))
    const p = create(validDecision({ scope: 'mission.q', title: 'p', status: 'proposed', task_id: task.id, properties: { binding: 'task' } }))
    const a = create(validDecision({ scope: 'mission.q', title: 'a', task_id: task.id, properties: { binding: 'task' } }))
    eml.apply({ name: 'task.track', input: { id: task.id, status: 'resolved', outcome: 'done', text: 'done', kind: 'progress', how: 'observed', keep: [] } }, env())
    expect(eml.engrams.get(p.id)!.status).toBe('invalidated')
    expect(eml.engrams.get(a.id)!.status).toBe('resolved')
  })

  it('is found by recall, not counted as decided in review', () => {
    const p = create(validDecision({ scope: 'mission.q', title: 'p', content: 'use the zebra protocol', status: 'proposed' }))
    const found = eml.engrams.query({ search: 'zebra', search_mode: 'or', statuses: ['active', 'planned', 'proposed'] })
    expect(found.map(e => e.id)).toContain(p.id)
    expect(eml.engrams.query({ review_due: true, now: '2030-01-01T00:00:00.000Z' }).map(e => e.id)).not.toContain(p.id)
  })
})

describe('hygiene: decision-binding-reach', () => {
  const findings = () => hygieneCheck(eml, { now: new Date(t) }).checks.find(c => c.id === 'decision-binding-reach')!.findings

  it('asks once for each standing decision taken in a task before the brain reached 29', () => {
    const task = create(validTask({ scope: 'mission.q', title: 'tk', status: 'active' }))
    const old = create(validDecision({ scope: 'mission.q', title: 'old', task_id: task.id, properties: { binding: 'standing' } }))
    const confirmed = create(validDecision({ scope: 'mission.q', title: 'confirmed', task_id: task.id, properties: { binding: 'standing' } }))
    const free = create(validDecision({ scope: 'mission.q', title: 'free' }))
    // the brain "reached" 29 after these were written
    raw().prepare('UPDATE _eml_migrations SET applied_at = ? WHERE version = 29').run(new Date(t++).toISOString())
    const after = create(validDecision({ scope: 'mission.q', title: 'after', task_id: task.id, properties: { binding: 'standing' } }))
    expect(findings().map(f => f.id).sort()).toEqual([old.id, confirmed.id].sort())
    eml.apply({ name: 'engram.update', input: { id: confirmed.id, patch: { review_note: 'reach: the release flow follows it' } } }, env())
    update(old.id, { properties: { binding: 'task' } })
    expect(findings()).toEqual([])
    expect([free.id, after.id].some(id => findings().some(f => f.id === id))).toBe(false)
  })
})
