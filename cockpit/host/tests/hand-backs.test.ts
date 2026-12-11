import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHandBacks } from '../src/application/hand-backs.js'
import { createStepsDone } from '../src/application/steps-done.js'
import { HandBackStore } from '../src/hand-back-store.js'
import { createStepQuestions } from '../src/application/step-questions.js'
import { MAIN_TASK } from '../src/domain/turn-end.js'

// The way from a main task's last step close to its agent, against a real core brain.
const core = createRequire(import.meta.url)('@engramprotocol/core')
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function world(opts: { delegate?: string | null; session?: boolean; owner?: string; shared?: boolean } = {}) {
  const eml = new core.EML({ dbPath: ':memory:', namespace: 'test' })
  const run = (name: string, input: unknown) => eml.apply({ name, input })
  run('object.create', { object: 'mission', fields: { goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows', id: 'eml', name: 'EML' } })
  let n = 0
  const task = (over: Record<string, unknown> = {}) => run('engram.create', { type: 'task', title: `task-${++n}`, content: 'a task', scope: 'mission.eml', status: 'active', properties: { assignee_ids: [opts.owner ?? 'lara'], ...(opts.delegate ? { agent: opts.delegate, mode: 'autonomous', goal: 'the steps are done' } : {}) }, ...over }).id as string
  const step = (parent: string) => task({ parent_id: parent })
  const state = { now: Date.now() + 1000, running: new Set<string>(), starting: false, reachable: true, outcome: 'delivered' as string, down: false, failPost: false, clients: 1, pending: new Set<string>(), runComing: false, cancelled: [] as string[], known: new Set<string>(['main', 'next']), onRead: null as null | (() => void), problem: null as string | null, lost: false, gate: null as null | Promise<void>, reads: 0 }
  const read = (id: string) => {
    const e = eml.engrams.getRaw(id)
    const relations = eml.db.prepare('SELECT source_id, target_id, relation FROM relations WHERE source_id = ? OR target_id = ?').all(id, id)
    // as the brain's /engram answer gives them (v0.29: a change's words rendered from its fields)
    const entries = eml.engrams.entries(id).map((e: any) => ({ kind: e.kind, at: e.at, text: e.text, field: e.field, to: e.to, note_kind: e.note_kind, data: e.data }))
    return { ...e, relations, entries }
  }
  const all = () => eml.db.prepare("SELECT id FROM engrams WHERE type = 'task'").all().map((r: { id: string }) => read(r.id))
  const brain = {
    async get(path: string, query?: Record<string, unknown>) {
      if (state.down) throw new Error('down')
      if (path === '/list') {
        return { engrams: all().filter((t: any) => t.status === query?.status).map((t: any) => ({ ...t, parent_id: t.relations.find((r: any) => r.relation === 'part_of' && r.source_id === t.id)?.target_id ?? null })) }
      }
      const found = read(path.split('/')[2])
      state.reads++
      const hook = state.onRead; state.onRead = null; hook?.()
      return found
    },
    async post(path: string, body: Record<string, unknown>) {
      await state.gate
      if (state.failPost) throw new Error('write refused')
      return run('task.track', { ...body, id: path.split('/')[2] })
    },
  }
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-hand-backs-app-'))
  dirs.push(dir)
  const file = join(dir, 'hand-backs.json')
  const parent = task()
  const a = step(parent)
  const sessions = new Map<string, string>([['step-a', a], ...(opts.session === false ? [] : [['main', parent] as [string, string]])])
  const space = { id: 'main', main: !opts.shared, shared: opts.shared ?? false } as never
  const sent: Array<{ to: string; text: string }> = []
  const started: string[] = []
  const logs: string[] = []
  const make = () => createHandBacks({
    store: new HandBackStore(file, 0), me: 'lara', space: () => space, brain: () => brain as never, log: (l) => logs.push(l), now: () => state.now,
    sessionOn: (taskId) => [...sessions].reverse().find(([, t]) => t === taskId)?.[0] ?? null,
    sessionState: (id) => (state.pending.has(id) ? 'pending' : sessions.has(id) ? 'open' : 'gone'),
    existed: (id) => sessions.has(id) || state.known.has(id),
    reachable: () => state.reachable, running: (id) => state.running.has(id), starting: () => state.starting,
    deliver: async (to, text) => { if (state.outcome === 'delivered') sent.push({ to, text }); return state.outcome as never },
    start: (_space, t, id, prompt) => { if (state.problem) return state.problem; started.push(prompt); if (!state.lost) sessions.set(id, t.id); return null },
    runComing: () => state.runComing, cancel: (id) => { state.cancelled.push(id); state.pending.delete(id) },
  })
  // A host that just started holds back for a minute: it starts well before what the tests do.
  const boot = () => { state.now -= 61_000; const made = make(); state.now += 61_000; return made }
  let hb = boot()
  return {
    parent, a, step, sessions, state, sent, started, logs, read, run, brain, space, file,
    get hb() { return hb }, restart: () => { hb = boot() }, justStarted: () => { hb = make() },
    /** The only step closes, and the cockpit sees it. */
    async last() { this.close(a); await this.check() },
    close: (id: string, status = 'resolved') => run('task.track', { id, status, outcome: 'All good.', text: 'done', keep: [] }),
    later: async (s: number) => { state.now += s * 1000; await hb.tick() },
    check: () => hb.check(space, brain as never),
    notes: (id: string) => read(id).entries.filter((e: any) => e.kind === 'note').map((e: any) => e.text as string),
    rows: () => new HandBackStore(file, 0).rows(),
  }
}

describe('while the owner is in the chat', () => {
  const here = async () => {
    const w = world()
    w.hb.presence('main', {}, { draft: false, input: true })
    await w.last()
    await w.later(6)
    return w
  }
  it('starts no turn: it waits, delivered at five minutes at the latest', async () => {
    const w = await here()
    const typing = {}
    for (let s = 0; s < 290; s += 10) { w.hb.presence('main', typing, { draft: false, input: true }); await w.later(10) }
    expect(w.sent).toEqual([])
    w.hb.presence('main', typing, { draft: false, input: true })
    await w.later(15)
    expect(w.sent).toHaveLength(1)
    expect(w.logs.some((l) => l.includes('delivered at the limit'))).toBe(true)
  })
  it('a turn that ran long uses up none of the five minutes', async () => {
    const w = world()
    w.state.running.add('main')
    await w.last()
    for (let i = 0; i < 3; i++) await w.later(300)
    w.state.running.clear()
    const typing = {}
    for (let s = 0; s < 280; s += 10) { w.hb.presence('main', typing, { draft: false, input: true }); await w.later(10) }
    expect(w.sent).toEqual([])
  })
  it('never over a draft; the draft of a client that is gone does not count', async () => {
    const w = await here()
    const client = {}
    w.hb.presence('main', client, { draft: true, input: false })
    await w.later(3600)
    expect(w.sent).toEqual([])
    w.hb.presence('main', client, null)
    await w.later(10)
    expect(w.sent).toEqual([])
    await w.later(61)
    expect(w.sent).toHaveLength(1)
  })
})

describe('delivery', () => {
  it('a session in a turn is left alone until it ends', async () => {
    const w = world()
    w.state.running.add('main')
    await w.last()
    await w.later(1000)
    expect(w.sent).toEqual([])
    w.state.running.clear()
    await w.later(1)
    expect(w.sent).toHaveLength(1)
  })
  it('one that does not take it keeps it unread and is tried again; a terminal one is not tried', async () => {
    const w = world()
    w.state.outcome = 'busy'
    await w.last()
    await w.later(6)
    expect(w.rows()[0]).toMatchObject({ attempts: 0, deliveredTo: null })
    w.state.outcome = 'delivered'
    w.state.reachable = false
    await w.later(6)
    expect([w.sent, w.started]).toEqual([[], []])
    w.state.reachable = true
    await w.later(61)
    expect(w.sent).toHaveLength(1)
  })
  it('a session that dies before its turn ends gives its rows to the next one, also over a restart, three times at most', async () => {
    const w = world()
    await w.last()
    await w.later(6)
    w.restart()
    w.sessions.delete('main')
    w.sessions.set('next', w.parent)
    for (let i = 0; i < 4; i++) { await w.later(31 * 60); await w.later(1) }
    expect(w.sent.map((s) => s.to)).toEqual(['main', 'next', 'next'])
    expect(w.rows()[0].state).toBe('orphaned')
  })
  it('nobody has it open: a session is started for its autonomous agent, once, and not beside one that is starting', async () => {
    const w = world({ delegate: 'atlas', session: false })
    w.state.starting = true
    await w.last()
    await w.later(6)
    expect(w.started).toEqual([])
    w.state.starting = false
    await w.later(61)
    await w.later(61)
    expect(w.started).toHaveLength(1)
  })
  it('a closed main task, or another member\'s, is handed nothing', async () => {
    const theirs = world({ shared: true, owner: 'dominik' })
    await theirs.last()
    await theirs.later(600)
    expect([theirs.notes(theirs.parent), theirs.sent, theirs.rows()]).toEqual([[], [], []])
    const w = world()
    await w.last()
    w.close(w.parent)
    await w.later(600)
    expect([w.sent, w.rows()[0].state]).toEqual([[], 'orphaned'])
  })
})

describe('a step that closes', () => {
  it('with others open is only state; the last one wakes the session to check the goal, once', async () => {
    const w = world()
    const b = w.step(w.parent)
    w.close(w.a)
    await w.check()
    await w.later(600)
    expect([w.rows(), w.sent, w.notes(w.parent)]).toEqual([[], [], []])
    w.state.now += 1000
    w.close(b)
    await w.check()
    await w.check()
    w.restart()
    await w.check()
    await w.later(6)
    expect(w.rows()).toHaveLength(1)
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0].text).toContain('check its goal')
  })
  it('a dropped last one says so; when every step was dropped there is no goal to check', async () => {
    const w = world()
    const b = w.step(w.parent)
    w.close(w.a)
    await new Promise((r) => setTimeout(r, 5))
    w.close(b, 'invalidated')
    await w.check()
    expect(w.rows()).toMatchObject([{ result: 'Dropped: All good.', lastStep: true }])
    const none = world()
    none.close(none.a, 'invalidated')
    await none.check()
    expect(none.rows()).toEqual([])
  })
  it('a line that could not be written is written later, once', async () => {
    const w = world()
    w.state.failPost = true
    await w.last()
    expect([w.rows().length, w.notes(w.parent)]).toEqual([1, []])
    expect(w.logs.join()).toContain('not journaled, tried again')
    w.state.failPost = false
    await w.check()
    await w.check()
    expect(w.notes(w.parent)).toHaveLength(1)
  })

  const done = (w: ReturnType<typeof world>) => createStepsDone({ me: 'lara', working: () => false, scheduleFacts: () => ({}), now: () => w.state.now, log: () => {}, takesOver: (s, p, at, d) => w.hb.takesOver(s, p, at, d) })
  const waits = (w: ReturnType<typeof world>) => (w.read(w.parent).properties.waits ?? []).map((x: { id: string }) => x.id)

  it('the owner is not asked All steps done while the agent gets it, and is when it never arrives', async () => {
    const w = world()
    w.state.outcome = 'busy'
    w.close(w.a)
    await w.check()
    await w.later(6)
    const steps = done(w)
    await steps.check(w.space, w.brain as never)
    expect(waits(w)).toEqual([])
    w.state.now += 31 * 60_000
    await steps.check(w.space, w.brain as never)
    expect(waits(w)).toEqual(['steps-done'])
  })
  it('nor once its session ended a turn with it', async () => {
    const w = world()
    w.close(w.a)
    await w.check()
    await w.later(6)
    w.hb.sessionTurnEnded('main', 'success')
    await done(w).check(w.space, w.brain as never)
    expect(waits(w)).toEqual([])
  })
  describe('with its owner and without a session', () => {
    const closed = async () => {
      const w = world({ session: false })
      w.close(w.a)
      await w.check()
      await w.later(6)
      return { w, steps: done(w), id: w.rows()[0].deliveredTo! }
    }
    it('starts one session that only checks the goal, and asks the owner nothing meanwhile', async () => {
      const { w, steps } = await closed()
      await w.later(61)
      await steps.check(w.space, w.brain as never)
      expect([w.started.length, waits(w)]).toEqual([1, []])
      expect(w.started[0]).toContain('check its goal')
      expect(w.started[0]).toContain('you do not take it over')
      expect(w.read(w.parent).properties.mode).not.toBe('autonomous')
    })
    it('asks the owner when that session said nothing, but not beside its question or while its turn is routed', async () => {
      const { w, steps, id } = await closed()
      w.hb.sessionTurnEnded(id, 'success')
      w.state.running.add(id)
      await steps.check(w.space, w.brain as never)
      expect(waits(w)).toEqual([])
      w.state.running.clear()
      w.run('task.track', { id: w.parent, waits: [{ id, who: 'lara', kind: 'question', why: 'Which one?', since: new Date(w.state.now).toISOString() }] })
      await steps.check(w.space, w.brain as never)
      expect(waits(w)).toEqual([id])
      // Seen with Got it: they were asked.
      w.run('task.track', { id: w.parent, waits: null })
      await steps.check(w.space, w.brain as never)
      expect(waits(w)).toEqual([])
      const quiet = await closed()
      quiet.w.hb.sessionTurnEnded(quiet.id, 'success')
      await quiet.steps.check(quiet.w.space, quiet.w.brain as never)
      expect(waits(quiet.w)).toEqual(['steps-done'])
    })
    it('a step it added keeps the owner out of it, and its close goes to the same session with the same limits', async () => {
      const { w, steps, id } = await closed()
      w.hb.sessionTurnEnded(id, 'success')
      const b = w.step(w.parent)
      await steps.check(w.space, w.brain as never)
      expect(waits(w)).toEqual([])
      w.state.now += 1000
      w.close(b)
      await w.check()
      await w.later(6)
      expect([w.started.length, w.sent.map((s) => s.to)]).toEqual([1, [id]])
      expect(w.sent[0].text).toContain('you do not take it over')
      w.hb.sessionTurnEnded(id, 'success')
      await steps.check(w.space, w.brain as never)
      expect(waits(w)).toEqual(['steps-done'])
    })
    const held = async () => {
      const w = world({ session: false })
      w.state.starting = true
      w.close(w.a)
      await w.check()
      await w.later(6)
      return w
    }
    it('starts nothing on a close that is over: a step is open again, or the owner was asked, however late', async () => {
      const open = await held()
      open.step(open.parent)
      open.state.starting = false
      await open.later(62)
      expect(open.started).toEqual([])
      const asked = await held()
      asked.state.now += 31 * 60_000
      await done(asked).check(asked.space, asked.brain as never)
      expect(waits(asked)).toEqual(['steps-done'])
      asked.run('task.track', { id: asked.parent, waits: null })
      asked.state.starting = false
      asked.restart()
      await asked.later(3 * 24 * 3600)
      expect(asked.started).toEqual([])
    })
    it('leaves the goal to a run of its own that is coming', async () => {
      const w = await held()
      w.state.starting = false
      w.state.runComing = true
      await w.later(62)
      expect([w.started, w.hb.takesOver('main', w.parent, w.read(w.a).entries.find((e: any) => e.text.startsWith('resolved')).at, false)]).toEqual([[], 'no'])
    })
    it('the owner\'s own session reads no limits, also after a start that failed or was taken back', async () => {
      for (const fails of ['problem', 'lost'] as const) {
        const w = await held()
        w.state.starting = false
        if (fails === 'problem') w.state.problem = 'no'
        else w.state.lost = true
        await w.later(62)
        w.sessions.set('main', w.parent)
        await w.later(62)
        await w.later(62)
        expect(w.sent.map((s) => s.to)).toEqual(['main'])
        expect(w.sent[0].text).not.toContain('you do not take it over')
        w.hb.sessionTurnEnded('main', 'success')
        await done(w).check(w.space, w.brain as never)
        expect(waits(w)).toEqual([])
      }
    })
    it('a stopped session that asked after all is not asked over; one put away starts no other', async () => {
      const { w, steps, id } = await closed()
      w.hb.sessionTurnEnded(id, 'interrupted')
      w.run('task.track', { id: w.parent, waits: [{ id, who: 'lara', kind: 'question', why: 'Which one?' }] })
      await steps.check(w.space, w.brain as never)
      expect(waits(w)).toEqual([id])
      const away = await closed()
      away.w.hb.sessionTurnEnded(away.id, 'error')
      away.w.state.known.add(away.id)
      away.w.sessions.delete(away.id)
      for (let i = 0; i < 5; i++) await away.w.later(62)
      expect(away.w.started).toHaveLength(1)
      await away.steps.check(away.w.space, away.w.brain as never)
      expect(waits(away.w)).toEqual(['steps-done'])
    })
    it('a start that waits for room half an hour is taken back, and the owner is asked', async () => {
      const w = await held()
      w.state.starting = false
      w.state.lost = true
      await w.later(62)
      const id = w.rows()[0].deliveredTo!
      w.state.pending.add(id)
      await w.later(31 * 60)
      expect(w.state.cancelled).toEqual([id])
      await done(w).check(w.space, w.brain as never)
      await w.later(600)
      expect([waits(w), w.started.length]).toEqual([['steps-done'], 1])
    })
    it('keeps its limits and is followed up after a failed turn, and when its first row is long gone', async () => {
      const failed = await closed()
      failed.w.hb.sessionTurnEnded(failed.id, 'error')
      await failed.w.later(31 * 60)
      expect(failed.w.sent[0].text).toContain('you do not take it over')
      failed.w.hb.sessionTurnEnded(failed.id, 'success')
      await failed.steps.check(failed.w.space, failed.w.brain as never)
      expect(waits(failed.w)).toEqual(['steps-done'])
      const store = new HandBackStore(failed.w.file, 0)
      expect(store.isGoalSession(failed.id)).toBe(true)
      store.add({ ...store.rows()[0], id: 'later' }, failed.w.state.now + 15 * 24 * 3600_000)
      expect([store.rows().map((r) => r.id), new HandBackStore(failed.w.file, 0).isGoalSession(failed.id)]).toEqual([['later'], true])
    })
    it('several rows waiting for room are taken back once and start nothing again', async () => {
      const w = world({ session: false })
      const b = w.step(w.parent)
      w.close(w.a)
      await w.check()
      await new Promise((r) => setTimeout(r, 5))
      w.close(b)
      w.state.lost = true
      await w.check()
      await w.later(6)
      const id = w.rows()[0].deliveredTo!
      w.state.pending.add(id)
      for (let i = 0; i < 40; i++) await w.later(5 * 60)
      await done(w).check(w.space, w.brain as never)
      expect([w.started.length, w.state.cancelled, waits(w)]).toEqual([1, [id], ['steps-done']])
    })
    it('an old or parked ask of someone else is not its asking', async () => {
      const { w, steps, id } = await closed()
      w.run('task.track', { id: w.parent, waits: [{ id: 'old', who: 'lara', kind: 'question', why: 'Older?', since: '2020-01-01T00:00:00.000Z', snoozed_until: 'open' }] })
      w.hb.sessionTurnEnded(id, 'success')
      // The wait above was written after the close; as it was before it, the journal says nothing new.
      const before = { ...w.brain, get: async (path: string, q?: Record<string, unknown>) => { const t = await w.brain.get(path, q) as any; return t?.id === w.parent ? { ...t, entries: t.entries.filter((e: any) => !e.text.startsWith('waits')) } : t } }
      await steps.check(w.space, before as never)
      expect(waits(w)).toContain('steps-done')
    })
    it('what it asks next after a stop is waited for while its turn is routed', async () => {
      const { w, steps, id } = await closed()
      w.hb.sessionTurnEnded(id, 'interrupted')
      w.state.running.add(id)
      await steps.check(w.space, w.brain as never)
      expect(waits(w)).toEqual([])
    })
    it('its open question counts also while its row lies under a draft; a start that never came about leaves no mark', async () => {
      const { w, steps, id } = await closed()
      w.hb.presence(id, w, { draft: true, input: true })
      w.run('task.track', { id: w.parent, waits: [{ id, who: 'lara', kind: 'question', why: 'Which one?' }] })
      w.hb.sessionTurnEnded(id, 'error')
      await w.later(31 * 60)
      await w.later(31 * 60)
      await steps.check(w.space, w.brain as never)
      expect(waits(w)).toEqual([id])
      const lost = await held()
      lost.state.starting = false
      lost.state.lost = true
      await lost.later(62)
      const first = lost.rows()[0].deliveredTo!
      await lost.later(62)
      const store = new HandBackStore(lost.file, 0)
      expect([store.isGoalSession(first), store.isGoalSession(store.rows()[0].deliveredTo)]).toEqual([false, true])
    })
    it('a switch to autonomous meanwhile ends the limits and the follow-up', async () => {
      const { w, id } = await closed()
      w.hb.sessionTurnEnded(id, 'success')
      const at = w.read(w.a).entries.find((e: any) => e.text.startsWith('resolved')).at
      expect(w.hb.takesOver('main', w.parent, at, true)).toBe('yes')
      expect(w.hb.takesOver('main', w.parent, at, false)).toEqual({ unlessAskedBy: id })
    })
    it('an asked owner settles it: the steps are not read on every look', async () => {
      const { w, steps, id } = await closed()
      w.hb.sessionTurnEnded(id, 'success')
      w.run('task.track', { id: w.parent, waits: [{ id, who: 'lara', kind: 'question', why: 'Which one?' }] })
      await steps.check(w.space, w.brain as never)
      w.state.reads = 0
      await steps.check(w.space, w.brain as never)
      expect(w.state.reads).toBe(0)
    })
    it('a start that fails asks the owner after half an hour', async () => {
      const w = world({ session: false })
      w.state.problem = 'no project'
      w.close(w.a)
      await w.check()
      await w.later(6)
      const steps = done(w)
      await steps.check(w.space, w.brain as never)
      expect(waits(w)).toEqual([])
      w.state.now += 31 * 60_000
      await steps.check(w.space, w.brain as never)
      expect(waits(w)).toEqual(['steps-done'])
    })
    it('a session started for an autonomous task reads no such limits', async () => {
      const w = world({ delegate: 'atlas', session: false })
      w.close(w.a)
      await w.check()
      await w.later(6)
      expect(w.started[0]).not.toContain('you do not take it over')
    })
  })
})

describe('what must not lose a hand-back', () => {
  it('a turn that failed is no reading of it: it comes again', async () => {
    const w = world()
    await w.last()
    await w.later(6)
    w.hb.sessionTurnEnded('main', 'error')
    expect(w.rows()[0].state).toBe('delivered')
    await w.later(31 * 60)
    expect(w.sent).toHaveLength(2)
  })
  it('a turn the owner stopped is not started again, and its goal check is the owner\'s', async () => {
    const w = world()
    w.close(w.a)
    await w.check()
    await w.later(6)
    w.hb.sessionTurnEnded('main', 'interrupted')
    await w.later(3 * 3600)
    expect(w.sent).toHaveLength(1)
    expect(w.hb.takesOver('main', w.parent, w.rows()[0] && w.read(w.a).entries.find((e: any) => e.text.startsWith('resolved')).at, false)).toBe('no')
  })
  it('a start that never came about gives its rows back soon; one waiting for room keeps them', async () => {
    const w = world({ delegate: 'atlas', session: false })
    w.state.lost = true
    await w.last()
    await w.later(6)
    const id = w.rows()[0].deliveredTo!
    w.state.pending.add(id)
    await w.later(3600)
    expect(w.started).toHaveLength(1)
    w.state.pending.clear()
    await w.later(61)
    expect(w.started).toHaveLength(2)
  })
  it('a start that is refused leaves the rows unread', async () => {
    const w = world({ delegate: 'atlas', session: false })
    w.state.problem = 'no project'
    await w.last()
    await w.later(6)
    expect(w.rows()[0]).toMatchObject({ state: 'pending', attempts: 0 })
  })
  it('a space whose closes could not be read whole does not lose them to another read', async () => {
    const w = world()
    w.close(w.a)
    const broken = { ...w.brain, get: async (path: string, q?: Record<string, unknown>) => { if (q?.status === 'invalidated') throw new Error('down'); return w.brain.get(path, q) } }
    await expect(w.hb.check(w.space, broken as never)).rejects.toThrow('down')
    await w.hb.check({ id: 'other', main: true, shared: false } as never, { get: async () => ({ engrams: [] }), post: async () => ({}) } as never)
    await w.check()
    expect(w.rows()).toHaveLength(1)
  })
  it('a close from more than a week ago is not handed back, also once its row is gone', async () => {
    const w = world()
    w.close(w.a)
    await w.check()
    await w.later(6)
    w.hb.sessionTurnEnded('main', 'success')
    w.state.now += 15 * 24 * 3600_000
    new HandBackStore(w.file, 0).add({ ...w.rows()[0], id: 'other' }, w.state.now)
    w.restart()
    await w.check()
    expect(w.rows().filter((r) => r.id !== 'other')).toEqual([])
  })
  it('writes one journal line when a tick comes during the write', async () => {
    const w = world()
    let open = () => {}
    w.state.gate = new Promise((done) => { open = done })
    w.close(w.a)
    const first = w.check()
    await new Promise((r) => setTimeout(r, 5))
    const tick = w.check()
    await new Promise((r) => setTimeout(r, 5))
    open()
    await Promise.all([first, tick])
    expect(w.notes(w.parent)).toHaveLength(1)
  })
})

describe('what must not start a turn', () => {
  it('the owner typing, writing, a turn or a newer session between the decision and the send', async () => {
    const during: Array<(w: ReturnType<typeof world>) => void> = [
      (w) => w.hb.presence('main', {}, { draft: true, input: false }), (w) => w.hb.userWrote('main'),
      (w) => w.state.running.add('main'), (w) => w.sessions.set('newer', w.parent), (w) => w.sessions.delete('main'),
    ]
    for (const happens of during) {
      const w = world()
      await w.last()
      w.state.onRead = () => happens(w)
      await w.later(6)
      expect(w.sent).toEqual([])
    }
  })
  it('a reload, and a host that just started and knows nobody\'s presence yet', async () => {
    const w = world()
    w.hb.presence('main', w, { draft: false, input: true })
    await w.last()
    w.hb.presence('main', w, null)
    await w.later(20)
    expect(w.sent).toEqual([])
    w.justStarted()
    await w.later(50)
    expect(w.sent).toEqual([])
    await w.later(11)
    expect(w.sent).toHaveLength(1)
  })
  it('a close whose main task\'s owner was asked since is in the journal, and wakes nobody', async () => {
    const w = world()
    w.close(w.a)
    await new Promise((r) => setTimeout(r, 5))
    w.run('task.track', { id: w.parent, waits: [{ id: 'main', who: 'lara', kind: 'review', why: 'Review: all of it' }] })
    await w.check()
    await w.later(600)
    expect([w.sent, w.notes(w.parent).length, w.rows()[0].state]).toEqual([[], 1, 'acked'])
  })
  it('a main task that changed hands', async () => {
    const w = world({ shared: true })
    await w.last()
    w.run('task.track', { id: w.parent, assignee_ids: ['dominik'] })
    await w.later(6)
    expect([w.sent, w.rows()[0].state]).toEqual([[], 'orphaned'])
  })
})

it('reads the brain once a minute, not on every tick, for what cannot go out', async () => {
  const w = world({ session: false })
  w.state.problem = 'no project'
  await w.last()
  await w.later(6)
  w.state.reads = 0
  for (let i = 0; i < 25; i++) await w.later(2)
  expect(w.state.reads).toBe(0)
  await w.later(20)
  expect(w.state.reads).toBeGreaterThan(0)
})

it('the message quotes the open question of the session it goes to', async () => {
  const w = world()
  w.run('task.track', { id: w.parent, waits: [{ id: 'main', who: 'lara', kind: 'question', why: 'Send it today?' }] })
  await w.last()
  await w.later(6)
  expect(w.sent[0].text).toContain('"Send it today?"')
})

it('a close whose turn the owner stopped is still asked of them; steps that could not be read are not asked about yet', async () => {
  const w = world()
  w.close(w.a)
  await w.check()
  const closedAt = w.read(w.a).entries.find((e: any) => e.text.startsWith('resolved')).at
  expect(w.hb.takesOver('main', w.parent, closedAt, false)).toBe('for_now')
  await w.later(6)
  w.hb.sessionTurnEnded('main', 'interrupted')
  expect(w.hb.takesOver('main', w.parent, closedAt, false)).toBe('no')
  // Closed after the last look: its row is still to come.
  expect(w.hb.takesOver('main', w.parent, new Date(w.state.now + 5000).toISOString(), false)).toBe('for_now')
  const v = world()
  v.close(v.a)
  const broken = { ...v.brain, get: async (path: string, q?: Record<string, unknown>) => { if (path.endsWith(v.a)) throw new Error('down'); return v.brain.get(path, q) } }
  await v.hb.check(v.space, broken as never)
  expect(v.hb.takesOver('main', v.parent, '2020-01-01', false)).toBe('for_now')
  v.state.now += 31 * 60_000
  expect(v.hb.takesOver('main', v.parent, '2020-01-01', false)).toBe('no')
})

describe('what a second look found', () => {
  it('a session that says running for good keeps a hand-back two hours at most', async () => {
    const w = world()
    await w.last()
    await w.later(6)
    w.state.running.add('main')
    await w.later(3600)
    expect(w.rows()[0].state).toBe('delivered')
    await w.later(2 * 3600)
    expect(w.rows()[0].state).toBe('pending')
  })
  it('a step opened between the close and its delivery: nothing is sent, and its own close is', async () => {
    const w = world()
    await w.last()
    const b = w.step(w.parent)
    await w.later(6)
    expect([w.sent, w.rows()[0].state]).toEqual([[], 'acked'])
    w.state.now += 1000
    w.close(b)
    await w.check()
    await w.later(6)
    expect(w.sent.map((x) => x.to)).toEqual(['main'])
  })
  it('a later edit of a step that closed long ago wakes nobody', async () => {
    const w = world()
    w.close(w.a)
    w.state.now += 8 * 24 * 3600_000
    const { get } = w.brain
    const edited = { ...w.brain, get: async (path: string, q?: Record<string, unknown>) => {
      const found = await get.call(w.brain, path, q) as { engrams?: Array<{ id: string }> }
      return found.engrams ? { engrams: found.engrams.map((t) => ({ ...t, updated_at: new Date(w.state.now).toISOString() })) } : found
    } }
    await w.hb.check(w.space, edited as never)
    await w.later(6)
    expect([w.rows(), w.sent]).toEqual([[], []])
  })
  it('only the main task one level up is woken', async () => {
    const w = world()
    const deep = w.step(w.a)
    w.sessions.set('top', w.parent)
    w.close(deep)
    await w.check()
    await w.later(6)
    expect(w.sent.map((x) => x.to)).toEqual(['step-a'])
  })
  it('starts that never came about are no tries', async () => {
    const w = world({ delegate: 'atlas', session: false })
    w.state.lost = true
    await w.last()
    for (let i = 0; i < 8; i++) await w.later(62)
    expect(w.started.length).toBeGreaterThan(4)
    expect(w.rows()[0].state).not.toBe('orphaned')
  })
  it('a full disk changes nothing in memory either', async () => {
    const w = world()
    const store = new HandBackStore(w.file, 0)
    await w.last()
    const fresh = new HandBackStore(w.file, 0)
    ;(fresh as never as { persist(): void }).persist = () => { throw new Error('ENOSPC') }
    expect(() => fresh.update([fresh.rows()[0].id], { state: 'acked' })).toThrow('ENOSPC')
    expect(() => fresh.add({ ...fresh.rows()[0], id: 'other' }, 0)).toThrow('ENOSPC')
    expect([fresh.rows().length, fresh.rows()[0].state === 'acked', store.rows().length]).toEqual([1, false, 0])
  })
})

describe('a question left waiting on the main task', () => {
  it('becomes its owner\'s once, and leaves every other wait alone', async () => {
    const w = world()
    const other = { id: 'x', who: 'Kim', kind: 'outside', why: 'A quote' }
    w.run('task.track', { id: w.a, waits: [{ id: 'step-a', who: MAIN_TASK, kind: 'outside', why: 'Rewrite?', session_id: 'step-a' }, other] })
    const questions = createStepQuestions({ me: 'lara', log: () => {} })
    for (let i = 0; i < 2; i++) await questions.check({ shared: false, main: false }, w.brain as never)
    expect(w.read(w.a).properties.waits).toEqual([expect.objectContaining({ who: 'lara', kind: 'question', why: 'Rewrite?' }), expect.objectContaining(other)])
  })
  it('in a shared space only by its owner\'s cockpit', async () => {
    const w = world({ shared: true, owner: 'dominik' })
    w.run('task.track', { id: w.a, waits: [{ id: 'step-a', who: MAIN_TASK, kind: 'outside', why: 'Rewrite?' }] })
    await createStepQuestions({ me: 'lara', log: () => {} }).check({ shared: true, main: false }, w.brain as never)
    expect(w.read(w.a).properties.waits[0].who).toBe(MAIN_TASK)
  })
  const ask = (w: ReturnType<typeof world>, id: string) => w.run('task.track', { id, waits: [{ id: 'old', who: MAIN_TASK, kind: 'outside', why: 'Rewrite?' }] })
  const who = (w: ReturnType<typeof world>, id: string) => w.read(id).properties.waits[0].who
  it('one that cannot be written keeps no other from its owner, is said once and written later; a planned step too', async () => {
    const w = world()
    const b = w.step(w.parent)
    w.run('task.track', { id: b, status: 'planned', text: 'later' })
    for (const id of [w.a, b]) ask(w, id)
    const logs: string[] = []
    const questions = createStepQuestions({ me: 'kim', log: (l) => logs.push(l) })
    const broken = { ...w.brain, post: async (path: string, body: Record<string, unknown>) => { if (path.includes(b)) throw new Error('down'); return w.brain.post(path, body) } }
    for (let i = 0; i < 2; i++) await questions.check({ shared: false, main: true }, broken as never)
    expect([who(w, w.a), who(w, b), logs.filter((l) => l.includes('could not go')).length]).toEqual(['lara', MAIN_TASK, 1])
    await questions.check({ shared: false, main: true }, w.brain as never)
    expect(who(w, b)).toBe('lara')
    ask(w, b)
    await questions.check({ shared: false, main: true }, broken as never)
    expect(logs.filter((l) => l.includes('could not go'))).toHaveLength(2)
  })
  it('is this member\'s own on a step without an owner, and in a shared space on their steps; one answered meanwhile stays', async () => {
    const posts: Array<Record<string, unknown>> = []
    const waits = [{ id: 'old', who: MAIN_TASK, kind: 'outside', why: 'Rewrite?' }]
    const check = async (space: { shared: boolean | null; main: boolean }, listed: object, now: object = listed) => {
      posts.length = 0
      const brain = { get: async (path: string, q?: { status?: string }) => (path === '/list' ? { engrams: q?.status === 'active' ? [{ id: 's', properties: listed }] : [] } : { id: 's', status: 'active', properties: now }), post: async (_p: string, body: Record<string, unknown>) => { posts.push(body) } }
      await createStepQuestions({ me: 'lara', log: () => {} }).check(space, brain as never)
      return posts.flatMap((p) => (p.waits as Array<{ who: string }>).map((x) => x.who))
    }
    expect(await check({ shared: false, main: true }, { waits })).toEqual(['lara'])
    expect(await check({ shared: null, main: true }, { waits })).toEqual(['lara'])
    expect(await check({ shared: true, main: false }, { waits, assignee_ids: ['lara'] })).toEqual(['lara'])
    expect(await check({ shared: true, main: false }, { waits })).toEqual([])
    expect(await check({ shared: false, main: true }, { waits }, { waits: [{ id: 'x', who: 'Kim' }] })).toEqual([])
  })
  it('is left alone while it is not known whether the space is shared, and a brain that is down stops nothing else', async () => {
    const w = world()
    w.run('task.track', { id: w.a, waits: [{ id: 'step-a', who: MAIN_TASK, kind: 'outside', why: 'Rewrite?' }], assignee_ids: ['kim'] })
    const logs: string[] = []
    const questions = createStepQuestions({ me: 'lara', log: (l) => logs.push(l) })
    await questions.check({ shared: null, main: false }, w.brain as never)
    expect(w.read(w.a).properties.waits[0].who).toBe(MAIN_TASK)
    w.state.down = true
    for (let i = 0; i < 2; i++) await questions.check({ shared: false, main: false }, w.brain as never)
    expect(logs).toHaveLength(1)
    w.state.down = false
    await questions.check({ shared: null, main: false }, w.brain as never)
    w.state.down = true
    await questions.check({ shared: false, main: false }, w.brain as never)
    expect(logs).toHaveLength(2)
  })
})

it('a row of an older version that was not written yet still is, as what it was, with its points', async () => {
  const w = world()
  await w.last()
  for (const [id, trigger] of [['older-update', 'update'], ['older-failed', 'failed']] as const) {
    new HandBackStore(w.file, 0).add({ ...w.rows()[0], id, trigger, lastStep: false, state: 'acked', journaledAt: null, result: 'Looking.', items: [{ kind: 'open_point', text: 'Two links are left.', ref: 'doc' }] }, w.state.now)
  }
  w.restart()
  await w.check()
  await w.check()
  expect(w.notes(w.parent).slice(1)).toEqual([
    expect.stringMatching(/: Looking\. \[hand-back older-update\]\n- open_point: Two links are left\. \(doc\)$/),
    expect.stringMatching(/: failed: Looking\. \[hand-back older-failed\]\n- open_point/),
  ])
})
