import { describe, it, expect, afterAll } from 'vitest'
import { createRequire } from 'node:module'
import { createStepsDone } from '../src/application/steps-done.js'
import type { ScheduleFacts } from '../src/domain/task-schedule.js'

// All sub-tasks done against a real core brain: the journal lines it reads are the ones core writes, and core takes its waits.

const core = createRequire(import.meta.url)('@engramprotocol/core')
const open: Array<{ close(): void }> = []
afterAll(() => open.forEach((eml) => eml.close()))

const T0 = Date.parse('2026-11-28T10:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
interface Read { status: string; properties: Record<string, unknown>; entries: Array<{ kind: string; text: string }>; relations: Array<{ relation: string; source_id: string; target_id: string }> }

function world() {
  // Every write and every look at the time is a second later: no sleeping, no two lines at one instant.
  const clock = { now: T0 }
  const tickClock = () => new Date(clock.now += 1000).toISOString()
  const eml = new core.EML({ dbPath: ':memory:', namespace: 'test', clock: tickClock })
  open.push(eml)
  const run = (name: string, input: unknown) => eml.apply({ name, input })
  run('object.create', { object: 'mission', fields: { goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows', id: 'eml', name: 'EML' } })
  const task = (title: string, parent?: string): string =>
    run('engram.create', { type: 'task', title, content: 'a task', scope: 'mission.eml', status: 'active', properties: { assignee_ids: ['lara'] }, ...(parent ? { parent_id: parent } : {}) }).id
  const track = (id: string, patch: Record<string, unknown>) => run('task.track', { id, ...patch })
  const close = (id: string, status = 'resolved') => track(id, { status, outcome: 'done', text: 'done' })
  const read = (id: string): Read => eml.engrams.get(id)
  const state: { working: boolean; workingWhen?: () => boolean; facts?: ScheduleFacts } = { working: false }
  const logs: string[] = []
  const gets: string[] = []
  const hooks: { beforePost?: () => void; get?: (path: string) => void } = {}
  // The server's contract: no relations and no parent id unless the query asks for them.
  const brain = {
    async get(path: string, query: Record<string, unknown> = {}) {
      gets.push(path)
      hooks.get?.(path)
      if (path !== '/list') {
        const { relations, ...rest } = read(decodeURIComponent(path.split('/')[2]))
        return query.with_relations === 'true' ? { ...rest, relations } : rest
      }
      const rows = eml.engrams.query({ type: query.type, status: query.status, order_by: query.order_by ?? 'created_at', limit: Number(query.limit ?? 50), offset: Number(query.offset ?? 0) }) as Array<{ id: string }>
      if (query.with_parent !== 'true') return { engrams: rows }
      return { engrams: rows.map((t) => ({ ...t, parent_id: read(t.id).relations.find((r) => r.relation === 'part_of' && r.source_id === t.id)?.target_id ?? null })) }
    },
    async post(path: string, body: Record<string, unknown>) {
      const before = hooks.beforePost; hooks.beforePost = undefined; before?.()
      try { return track(decodeURIComponent(path.split('/')[2]), body) } catch (err) {
        if ((err as { code?: string }).code === 'CONFLICT') throw Object.assign(new Error((err as Error).message), { status: 409 })
        throw err
      }
    },
  }
  const fresh = () => createStepsDone({ me: 'lara', working: () => state.workingWhen?.() ?? state.working, scheduleFacts: () => state.facts ?? {}, now: () => clock.now, log: (l) => logs.push(l) })
  let steps = fresh()
  const p = task('main-task')
  const waits = () => (read(p).properties.waits ?? []) as Array<Record<string, string>>
  const came = () => read(p).entries.filter((e) => e.kind === 'note' && e.text.startsWith('All sub-tasks done: its last sub-task closed, so the task comes back to ')).length
  const check = async (shared = false) => { gets.length = 0; await steps.check({ id: 'm', shared } as never, brain as never) }
  return { eml, run, task, track, close, read, p, clock, state, logs, gets, hooks, waits, came, check, restart: () => { steps = fresh() } }
}

/** A main task with one step that closed. */
function closedStep(status = 'resolved') {
  const w = world()
  if (status === 'invalidated') w.close(w.task('step-done', w.p))
  const a = w.task('step-a', w.p)
  w.close(a, status)
  return { ...w, a }
}
const review = { id: 's1', who: 'lara', kind: 'review', why: 'Review: it runs' }

describe('all steps done on a real brain', () => {
  it('comes back once: not again when the closed step is edited after the owner answered, also after a restart', async () => {
    const w = world(); const a = w.task('step-a', w.p)
    w.close(a); await w.check()
    expect(w.waits().map((x) => x.id)).toEqual(['steps-done'])
    w.track(w.p, { waits: null, text: 'lara got it.' })
    w.track(a, { text: 'a late note' })
    await w.check(); w.restart(); await w.check()
    expect(w.came()).toBe(1)
    expect(w.waits()).toEqual([])
  })

  it('comes back again when a step was reopened and closed again', async () => {
    const w = world(); const a = w.task('step-a', w.p)
    w.close(a); await w.check()
    w.track(a, { status: 'active', text: 'not done yet' }); await w.check()
    w.close(a); await w.check()
    expect(w.came()).toBe(2)
    expect(w.waits().map((x) => x.why)).toEqual(['All sub-tasks done: review the result.'])
  })

  it('takes a step replaced by a task elsewhere as closed', async () => {
    const w = world(); const a = w.task('step-a', w.p); await w.check()
    w.task('elsewhere'); const next = w.task('replacement')
    w.track(next, { supersedes: [a], text: 'takes over' })
    expect(w.read(a).status).toBe('superseded')
    await w.check()
    expect(w.came()).toBe(1)
  })

  it('settles nothing while it cannot answer yet: an open step that leaves, a working session', async () => {
    const left = world(); const a = left.task('step-a', left.p); const b = left.task('step-b', left.p)
    left.close(a); await left.check()
    expect(left.came()).toBe(0)
    left.track(b, { parent_id: null }); await left.check()
    expect(left.came()).toBe(1)

    const busy = world(); const c = busy.task('step-c', busy.p)
    busy.state.working = true; busy.close(c); await busy.check()
    expect(busy.came()).toBe(0)
    busy.state.working = false; await busy.check()
    expect(busy.came()).toBe(1)
  })

  it('brings a planned main task back too: its steps ran whatever its status', async () => {
    // Decision runner-starts-steps-regardless-of-parent.
    const planned = world(); const d = planned.task('step-d', planned.p)
    planned.track(planned.p, { status: 'planned', text: 'put back' }); planned.close(d); await planned.check()
    expect(planned.came()).toBe(1)
  })

  it('replaces its own wait on a previous owner', async () => {
    const w = world(); const a = w.task('step-a', w.p)
    w.close(a); await w.check()
    w.track(w.p, { assignee_ids: ['kim'] })
    const b = w.task('step-b', w.p); w.close(b); await w.check()
    expect(w.waits().map((x) => [x.id, x.who])).toEqual([['steps-done', 'kim']])
    expect(w.logs.filter((l) => l.includes('not checked'))).toEqual([])
  })

  it('is not fooled by an agent\'s note that starts with the same words', async () => {
    const w = world(); const a = w.task('step-a', w.p)
    w.close(a); w.track(w.p, { text: 'All steps done, PR merged' }); await w.check()
    expect(w.came()).toBe(1)
  })

  it('a question asked in between stays; a step added with it stops the write', async () => {
    const question = { id: 's2', who: 'lara', kind: 'question', why: 'Which list?' }
    const w = world(); const a = w.task('step-a', w.p); w.close(a)
    w.hooks.beforePost = () => { w.track(w.p, { waits: [question], text: 'asked' }) }
    await w.check()
    expect(w.waits().map((x) => x.id)).toEqual(['s2', 'steps-done'])

    const added = world(); const b = added.task('step-b', added.p); added.close(b)
    added.hooks.beforePost = () => { added.task('step-c', added.p); added.track(added.p, { waits: [question], text: 'asked' }) }
    await added.check()
    expect(added.waits().map((x) => x.id)).toEqual(['s2'])
    expect(added.came()).toBe(0)
  })

  it.each([
    ['a review asked and answered, then a restart', async (w: ReturnType<typeof closedStep>) => { w.track(w.p, { waits: [review], text: 'asked' }); await w.check(); w.track(w.p, { waits: null, text: 'lara got it.' }); w.restart() }],
    ['a review asked and answered, then a note on the closed step', async (w: ReturnType<typeof closedStep>) => { w.track(w.p, { waits: [review], text: 'asked' }); await w.check(); w.track(w.p, { waits: null, text: 'lara got it.' }); w.track(w.a, { text: 'a late note' }) }],
    ['a review asked and answered between two ticks', async (w: ReturnType<typeof closedStep>) => { w.track(w.p, { waits: [review], text: 'asked' }); w.track(w.p, { waits: null, text: 'lara got it.' }) }],
    ['the main task closed and reopened by its owner', async (w: ReturnType<typeof closedStep>) => { w.close(w.p); w.track(w.p, { status: 'active', text: 'more to do' }) }],
  ])('is answered already: %s', async (_name, act) => {
    const w = closedStep()
    await act(w); await w.check()
    expect(w.came()).toBe(0)
  })

  it('a close or a review from before the newest step close is no answer to it', async () => {
    const w = closedStep(); w.close(w.p); w.track(w.p, { status: 'active', text: 'more to do' })
    w.close(w.task('step-b', w.p)); await w.check()
    expect(w.came()).toBe(1)
    const taken = world(); const a = taken.task('step-a', taken.p)
    taken.track(taken.p, { waits: [review], text: 'asked' }); taken.close(a); taken.track(taken.p, { waits: [], text: 'taken off' }); await taken.check()
    expect(taken.came()).toBe(1)
  })

  it('a review held since before the close is no answer, also when another wait is set beside it', async () => {
    const w = world(); const a = w.task('step-a', w.p)
    w.track(w.p, { waits: [review], text: 'asked' }); w.close(a)
    w.track(w.p, { waits: [review, { id: 's2', who: 'lara', kind: 'question', why: 'Which list?' }], text: 'asked more' })
    await w.check()
    expect(w.waits().map((x) => [x.id, x.why])).toEqual([['s2', 'Which list?'], ['steps-done', 'All sub-tasks done: it runs. Review the result.']])
  })

  it('leaves a review on another person as it is', async () => {
    const w = closedStep(); const kims = { id: 'k', who: 'kim', kind: 'review', why: 'Review: for Kim' }
    w.track(w.p, { waits: [kims], text: 'asked' }); await w.check()
    expect(w.waits().map((x) => [x.id, x.who, x.why])).toEqual([['k', 'kim', 'Review: for Kim'], ['steps-done', 'lara', 'All sub-tasks done: review the result.']])
  })

  it.each(['resolved', 'invalidated'])('a %s step edited late brings nothing back, and an old close stays old', async (status) => {
    const w = closedStep(status); await w.check()
    w.track(w.a, { text: 'late' }); w.restart(); await w.check()
    expect(w.came()).toBe(1)
    const old = closedStep(status); old.clock.now += 8 * DAY; old.track(old.a, { text: 'late' }); await old.check()
    expect(old.came()).toBe(0)
  })

  it('a replaced step edited late brings nothing back, nor does replacing it a second time', async () => {
    const w = world(); const a = w.task('step-a', w.p); const b = w.task('b'); const c = w.task('c')
    w.track(b, { supersedes: [a], text: 'takes over' }); await w.check()
    w.track(a, { text: 'late' }); w.restart(); await w.check()
    w.close(b, 'invalidated'); w.track(c, { supersedes: [a], text: 'takes over' }); w.restart(); await w.check()
    expect(w.came()).toBe(1)
  })

  it('a session that starts while the steps are read stops the write; the next tick writes it', async () => {
    const w = closedStep(); let asked = 0
    w.state.workingWhen = () => ++asked > 1
    await w.check(); expect(w.came()).toBe(0)
    w.state.workingWhen = () => false
    await w.check(); expect(w.came()).toBe(1)
  })

  it('reads no task for one that works, is settled, is not active, has an open step or is another member\'s', async () => {
    const reads = (w: ReturnType<typeof world>) => w.gets.filter((g) => g !== '/list').length
    const works = closedStep(); works.state.working = true; await works.check(); expect(reads(works)).toBe(0)
    const done = closedStep(); await done.check(); expect(reads(done)).toBeGreaterThan(0)
    await done.check(); await done.check(); expect(reads(done)).toBe(0)
    const answered = closedStep(); answered.track(answered.p, { waits: [review], text: 'asked' }); await answered.check()
    await answered.check(); expect(reads(answered)).toBe(0)
    const closed = closedStep(); closed.close(closed.p); await closed.check(); expect(reads(closed)).toBe(0)
    const busy = closedStep(); busy.task('step-b', busy.p); await busy.check(); expect(reads(busy)).toBe(0)
    const kims = closedStep(); kims.track(kims.p, { assignee_ids: ['kim'] }); await kims.check(true); expect(reads(kims)).toBe(0)
    expect(kims.came()).toBe(0)
    for (const w of [works, done, answered, closed, busy, kims]) expect(w.gets.filter((g) => g === '/list')).toHaveLength(5)
  })

  it('a step the brain does not have is skipped; a step that cannot be read stops the write, said once', async () => {
    const gone = closedStep(); const g = gone.task('gone', gone.p); gone.close(g)
    gone.hooks.get = (path) => { if (path.endsWith(g)) throw Object.assign(new Error('not found'), { status: 404 }) }
    await gone.check(); expect(gone.came()).toBe(1)
    const down = closedStep()
    down.hooks.get = (path) => { if (path.endsWith(down.a)) throw Object.assign(new Error('a private title'), { status: 503 }) }
    await down.check(); await down.check()
    expect(down.came()).toBe(0)
    expect(down.logs).toEqual([`[steps-done] task ${down.p.slice(0, 8)}: not checked (503), tried again every tick`])
    down.hooks.get = undefined; await down.check(); expect(down.came()).toBe(1)
  })

  it('is not fooled by notes that read like the lines core writes', async () => {
    const w = closedStep()
    w.track(w.p, { text: 'waits → lara · review' }); w.track(w.p, { text: 'resolved: nothing' }); await w.check()
    expect(w.came()).toBe(1)
    const step = world(); const a = step.task('step-a', step.p); const b = step.task('b')
    step.track(a, { text: 'resolved: half of it' }); step.clock.now += 8 * DAY; step.track(b, { text: 'x' }); step.close(a); await step.check()
    expect(step.came()).toBe(1)
  })

  it('is settled by its own write: the next tick reads nothing', async () => {
    const w = closedStep(); await w.check(); await w.check()
    expect(w.gets.filter((g) => g !== '/list')).toEqual([])
    expect(w.logs).toEqual([`[steps-done] task ${w.p.slice(0, 8)}: all steps done, back to its owner for review`])
  })

  it('does not come back when every step was dropped; one that is done brings it back', async () => {
    const w = world()
    w.close(w.task('step-a', w.p), 'invalidated'); w.close(w.task('step-b', w.p), 'invalidated'); await w.check()
    expect([w.came(), w.waits()]).toEqual([0, []])
    w.close(w.task('step-c', w.p)); await w.check()
    expect(w.came()).toBe(1)
  })

  const WAKE = { at: new Date(T0 + DAY).toISOString(), by: 'atlas' }
  const DAILY = { crons: ['0 9 * * *'], time_zone: 'UTC' }
  const left = (w: ReturnType<typeof world>) => w.read(w.p).entries.filter((e) => e.kind === 'note' && e.text.endsWith('a check-back of its own, so nobody is asked.')).length

  it.each([['a wake-up', WAKE], ['repeating times', DAILY]])('leaves a close to %s of the main task: said once in its journal, also after the schedule, a restart and days', async (_name, schedule) => {
    const w = closedStep(); w.track(w.p, { schedule, text: 'checks back' })
    await w.check(); await w.check(); w.restart(); await w.check()
    expect([w.came(), left(w), w.waits()]).toEqual([0, 1, []])
    w.clock.now += 2 * DAY; w.track(w.p, { schedule: null, text: 'checked' }); w.restart(); await w.check()
    expect([w.came(), left(w)]).toEqual([0, 1])
    // The next step's close is a new one, without a schedule.
    w.close(w.task('step-b', w.p)); await w.check()
    expect(w.came()).toBe(1)
  })

  it('asks nobody again after the owner answered a held review on a task with a schedule', async () => {
    const w = world(); const a = w.task('step-a', w.p)
    w.track(w.p, { schedule: DAILY, waits: [review], text: 'asked' }); w.close(a); await w.check()
    expect(w.waits().map((x) => x.id)).toEqual(['s1'])
    w.track(w.p, { waits: null, text: 'Run reviewed by the owner: looks good.', kind: 'reviewed' }); await w.check()
    w.clock.now += 2 * DAY; w.track(w.p, { schedule: null, text: 'ended' }); w.restart(); await w.check()
    expect([w.came(), w.waits()]).toEqual([0, []])
  })

  it.each([
    ['a paused schedule', { ...DAILY, paused: true }, {}],
    ['a wake-up that fired', { at: new Date(T0 - 60_000).toISOString(), by: 'atlas' }, { firedWake: new Date(T0 - 60_000).toISOString() }],
    ['repeating times that wait for an OK', DAILY, { needsOk: true }],
  ])('comes back with %s: nothing is coming', async (_name, schedule, facts) => {
    const w = closedStep(); w.track(w.p, { schedule, text: 'x' }); w.state.facts = facts; await w.check()
    expect([w.came(), left(w)]).toEqual([1, 0])
  })

  it('counts from the newest close, whatever the order of the steps', async () => {
    for (const first of [0, 1]) {
      const w = world(); const steps = [w.task('step-a', w.p), w.task('step-b', w.p)]
      w.close(steps[first]); w.track(w.p, { waits: [review], text: 'asked' }); w.track(w.p, { waits: null, text: 'answered' })
      w.close(steps[1 - first]); await w.check()
      expect(w.came()).toBe(1)
    }
  })

  it('an approval since the close is the answer, also when no tick came in between', async () => {
    const w = world(); const a = w.task('step-a', w.p)
    w.track(w.p, { schedule: DAILY, waits: [review], text: 'asked' }); w.close(a)
    w.track(w.p, { waits: null, text: 'Run reviewed by the owner: looks good.', kind: 'reviewed' }); w.track(w.p, { schedule: null, text: 'ended' }); await w.check()
    expect([w.came(), left(w)]).toEqual([0, 0])
  })

  it('decides anew when the schedule is cleared between the read and the write', async () => {
    const w = closedStep(); w.track(w.p, { schedule: DAILY, text: 'x' })
    w.hooks.beforePost = () => w.track(w.p, { schedule: null, text: 'ended' })
    await w.check()
    expect([w.came(), left(w)]).toEqual([1, 0])
  })

  it('a time due now and not fired yet is still coming', async () => {
    const w = closedStep(); w.track(w.p, { schedule: { at: new Date(T0 - 60_000).toISOString(), by: 'atlas' }, text: 'x' }); await w.check()
    expect([w.came(), left(w)]).toEqual([0, 1])
  })

  it('reads an all-dropped main task once, until another step closes', async () => {
    const w = world(); w.close(w.task('a', w.p), 'invalidated'); await w.check()
    expect(w.gets.filter((g) => g !== '/list')).not.toEqual([])
    await w.check()
    expect(w.gets.filter((g) => g !== '/list')).toEqual([])
  })
})
