import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHandBacks, type HandBackCard } from '../src/application/hand-backs.js'
import { createStepsDone } from '../src/application/steps-done.js'
import { createTaskRouter } from '../src/application/task-router.js'
import { HandBackStore } from '../src/hand-back-store.js'
import type { EndTurn } from '../src/domain/turn-end.js'

// The way from a step's turn or close to its main task, against a real core brain.
const core = createRequire(import.meta.url)('@engramprotocol/core')
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function world(opts: { delegate?: string | null; session?: boolean; owner?: string; shared?: boolean } = {}) {
  const eml = new core.EML({ dbPath: ':memory:', namespace: 'test' })
  const run = (name: string, input: unknown) => eml.apply({ name, input })
  run('object.create', { object: 'project', fields: { id: 'eml', name: 'EML' } })
  let n = 0
  const task = (over: Record<string, unknown> = {}) => run('engram.create', { type: 'task', title: `task-${++n}`, content: 'a task', scope: 'project.eml', status: 'active', properties: { assignee_ids: [opts.owner ?? 'lasse'], ...(opts.delegate ? { delegate: opts.delegate } : {}) }, ...over }).id as string
  const step = (parent: string) => task({ parent_id: parent })
  const state = { now: Date.now() + 1000, running: new Set<string>(), starting: false, reachable: true, outcome: 'delivered' as string, down: false, failPost: false, clients: 1, pending: new Set<string>(), runComing: false, cancelled: [] as string[], known: new Set<string>(['main', 'next']), onRead: null as null | (() => void), problem: null as string | null, lost: false, gate: null as null | Promise<void>, reads: 0 }
  const read = (id: string) => {
    const e = eml.engrams.getRaw(id)
    const relations = eml.db.prepare('SELECT source_id, target_id, relation FROM relations WHERE source_id = ? OR target_id = ?').all(id, id)
    const entries = eml.db.prepare('SELECT kind, at, text FROM entries WHERE engram_id = ? ORDER BY at, rowid').all(id)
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
  const sent: Array<{ to: string; text: string; byUser: boolean }> = []
  const started: string[] = []
  const shown: HandBackCard[][] = []
  const logs: string[] = []
  const make = () => createHandBacks({
    store: new HandBackStore(file, 0), me: 'lasse', space: () => space, brain: () => brain as never, log: (l) => logs.push(l), now: () => state.now,
    sessionOn: (taskId) => [...sessions].reverse().find(([, t]) => t === taskId)?.[0] ?? null,
    taskOf: (id) => sessions.get(id) ?? null,
    sessionState: (id) => (state.pending.has(id) ? 'pending' : sessions.has(id) ? 'open' : 'gone'),
    existed: (id) => sessions.has(id) || state.known.has(id),
    reachable: () => state.reachable, running: (id) => state.running.has(id), starting: () => state.starting,
    addressOf: (id) => `eml-${id}`,
    deliver: async (to, text, byUser) => { if (state.outcome === 'delivered') sent.push({ to, text, byUser }); return state.outcome as never },
    start: (_space, t, id, prompt) => { if (state.problem) return state.problem; started.push(prompt); if (!state.lost) sessions.set(id, t.id); return null },
    runComing: () => state.runComing, cancel: (id) => { state.cancelled.push(id); state.pending.delete(id) },
    show: (_id, cards) => { shown.push(cards); return state.clients > 0 },
  })
  // A host that just started holds back for a minute: it starts well before what the tests do.
  const boot = () => { state.now -= 61_000; const made = make(); state.now += 61_000; return made }
  let hb = boot()
  const router = createTaskRouter({
    ledger: { get: (id: string) => (sessions.has(id) ? { sessionId: id, taskId: sessions.get(id), spaceId: null, attention: null } : undefined) } as never,
    spaces: { resolve: () => space }, brain: () => brain as never, owner: 'lasse', log: (l) => logs.push(l),
    handBack: (s, b, id, call, at) => hb.turnEnded(s, b, id, call, at),
  })
  const call = (over: Partial<EndTurn> = {}): EndTurn => ({ result: 'Links repaired.', for_parent: [{ kind: 'fact', text: 'The 5 links work again.' }], ...over })
  const ctx = { owner: 'lasse', agent: 'atlas', members: [], parent: { answers: true } }
  return {
    parent, a, step, sessions, state, sent, started, shown, logs, read, run, brain, space, call, file,
    get hb() { return hb }, restart: () => { hb = boot() }, justStarted: () => { hb = make() },
    end: (c: EndTurn, sessionId = 'step-a') => router.turnEnded(sessionId, '', c, { ctx }),
    close: (id: string, status = 'resolved') => run('task.track', { id, status, outcome: 'All good.', text: 'done', keep: [] }),
    later: async (s: number) => { state.now += s * 1000; await hb.tick() },
    check: () => hb.check(space, brain as never),
    notes: (id: string) => read(id).entries.filter((e: any) => e.kind === 'note').map((e: any) => e.text as string),
    rows: () => new HandBackStore(file, 0).rows(),
  }
}

describe('a step\'s turn', () => {
  it('lands in the main task\'s journal once and wakes its idle session once', async () => {
    const w = world()
    await w.end(w.call())
    await w.end(w.call())
    expect(w.notes(w.parent)).toEqual([expect.stringMatching(/^From step task-2 \(.+\): Links repaired\. \[hand-back \w+\]\n- Fact: The 5 links work again\.$/)])
    await w.hb.tick()
    expect(w.sent).toEqual([])
    await w.later(6)
    await w.later(6)
    expect(w.sent.map((s) => s.to)).toEqual(['main'])
    expect(w.sent[0].text).toContain('The 5 links work again.')
    w.hb.sessionTurnEnded('main', 'success')
    expect(w.rows()[0].state).toBe('acked')
  })

  it('without for_parent hands nothing back; one that failed is blocking', async () => {
    const w = world()
    await w.end({ result: 'On it.' })
    expect(w.rows()).toEqual([])
    await w.end({ result: 'Stuck.', failed: 'The host is down' })
    expect(w.rows()[0]).toMatchObject({ trigger: 'failed', urgency: 'blocking', result: 'The host is down' })
  })

  it('a task that is no step, or only derived from another, hands nothing back', async () => {
    const w = world()
    await w.end(w.call(), 'main')
    expect(w.rows()).toEqual([])
  })

  it('a line that could not be written is written later, once', async () => {
    const w = world()
    await w.end({ result: 'x' })
    w.state.failPost = true
    await w.hb.turnEnded(w.space, w.brain as never, 'step-a', w.call(), 't1')
    expect(w.notes(w.parent)).toEqual([])
    w.state.failPost = false
    await w.check()
    await w.check()
    expect(w.notes(w.parent)).toHaveLength(1)
  })

  it('a brain that does not answer leaves the turn for the next try, which records it once', async () => {
    const w = world()
    w.state.down = true
    await expect(w.hb.turnEnded(w.space, w.brain as never, 'step-a', w.call(), 't1')).rejects.toThrow('down')
    w.state.down = false
    for (let i = 0; i < 2; i++) await w.hb.turnEnded(w.space, w.brain as never, 'step-a', w.call(), 't1')
    expect(w.rows()).toHaveLength(1)
  })

  it('a question that blocks the step is a wait on the main task, in the brain, and nobody\'s Inbox row', async () => {
    const w = world()
    await w.end(w.call({ for_parent: [{ kind: 'question', text: 'Rewrite the mail?', blocks_me: true }] }))
    expect(w.read(w.a).properties.waits).toEqual([expect.objectContaining({ who: 'main task', kind: 'outside', why: 'Rewrite the mail?' })])
    await w.later(6)
    expect(w.sent[0].text).toContain('send a message to the step\'s session: eml-step-a')
  })
})

describe('while the owner is in the chat', () => {
  const here = async () => {
    const w = world()
    w.hb.presence('main', {}, { draft: false, input: true })
    await w.end(w.call())
    await w.later(6)
    return w
  }
  it('starts no turn: a card, delivered at five minutes at the latest', async () => {
    const w = await here()
    const typing = {}
    expect(w.shown.at(-1)).toMatchObject([{ text: 'The 5 links work again.', stepName: 'task-2' }])
    for (let s = 0; s < 290; s += 10) { w.hb.presence('main', typing, { draft: false, input: true }); await w.later(10) }
    expect(w.sent).toEqual([])
    w.hb.presence('main', typing, { draft: false, input: true })
    await w.later(15)
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0].byUser).toBe(false)
    expect(w.logs.some((l) => l.includes('delivered at the limit'))).toBe(true)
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
  it('goes with the next message, once', async () => {
    const w = await here()
    w.hb.userWrote('main')
    expect(w.hb.rideAlong('main')).toContain('The 5 links work again.')
    expect(w.hb.rideAlong('main')).toBeNull()
    await w.later(600)
    expect(w.sent).toEqual([])
    expect(w.shown.at(-1)).toEqual([])
  })
  it('Bring it in sends it now; Later holds it until a turn ends; Dismiss ends it', async () => {
    const w = await here()
    const id = w.rows()[0].id
    await w.hb.act('main', 'later', [id])
    expect([w.hb.cards('main'), w.hb.rideAlong('main')]).toEqual([[], null])
    w.hb.sessionTurnEnded('main', 'success')
    expect(w.hb.cards('main')).toHaveLength(1)
    await w.hb.act('main', 'bring_in', [id])
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0].byUser).toBe(true)
    const d = await here()
    await d.hb.act('main', 'dismiss', [d.rows()[0].id])
    await d.later(600)
    expect([d.sent, d.rows()[0].state]).toEqual([[], 'acked'])
  })
  it('a question the step waits on cannot be dismissed, and another session\'s cards cannot be acted on', async () => {
    const w = world()
    await w.end(w.call({ for_parent: [{ kind: 'question', text: 'q?', blocks_me: true }] }))
    const id = w.rows()[0].id
    await w.hb.act('main', 'dismiss', [id])
    await w.hb.act('step-a', 'bring_in', [id])
    expect([w.rows()[0].state === 'acked', w.sent]).toEqual([false, []])
  })
})

describe('delivery', () => {
  it('a session in a turn is left alone until it ends', async () => {
    const w = world()
    w.state.running.add('main')
    await w.end(w.call())
    await w.later(1000)
    expect(w.sent).toEqual([])
    w.state.running.clear()
    await w.later(1)
    expect(w.sent).toHaveLength(1)
  })
  it('one that does not take it keeps it unread and is tried again; a terminal one is not tried', async () => {
    const w = world()
    w.state.outcome = 'busy'
    await w.end(w.call())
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
    await w.end(w.call())
    await w.later(6)
    w.restart()
    w.sessions.delete('main')
    w.sessions.set('next', w.parent)
    for (let i = 0; i < 4; i++) { await w.later(31 * 60); await w.later(1) }
    expect(w.sent.map((s) => s.to)).toEqual(['main', 'next', 'next'])
    expect(w.rows()[0].state).toBe('orphaned')
  })
  it('nobody has it open: a session is started for the delegate, once, and not beside one that is starting', async () => {
    const w = world({ delegate: 'atlas', session: false })
    w.state.starting = true
    await w.end(w.call())
    await w.later(6)
    expect(w.started).toEqual([])
    w.state.starting = false
    await w.later(61)
    await w.later(61)
    expect(w.started).toHaveLength(1)
    expect(await w.hb.answers(w.space, w.parent)).toBe(true)
  })
  it('without a delegate and a session nothing is started; the next session that opens gets it', async () => {
    const w = world({ session: false })
    await w.end(w.call())
    await w.later(6)
    expect([w.started, w.notes(w.parent).length, await w.hb.answers(w.space, w.parent)]).toEqual([[], 1, false])
    w.sessions.set('main', w.parent)
    expect(w.hb.forContext('main', w.parent)).toHaveLength(1)
    expect(w.rows()[0].state).toBe('pending')
    await w.later(6)
    expect(w.sent).toHaveLength(1)
  })
  it('a closed main task, or another member\'s, gets the journal line and nothing else', async () => {
    const theirs = world({ shared: true, owner: 'dominik' })
    await theirs.end(theirs.call())
    await theirs.later(600)
    expect([theirs.notes(theirs.parent).length, theirs.sent, theirs.rows()[0].state]).toEqual([1, [], 'orphaned'])
    const w = world()
    w.close(w.a)
    w.close(w.parent)
    await w.hb.turnEnded(w.space, w.brain as never, 'step-a', w.call(), 't')
    await w.later(600)
    expect([w.sent, w.rows()[0].state]).toEqual([[], 'orphaned'])
  })
  it('several go out as one message', async () => {
    const w = world()
    const b = w.step(w.parent)
    w.sessions.set('step-b', b)
    await w.end(w.call())
    await w.end(w.call({ for_parent: undefined, failed: 'Broke' }), 'step-b')
    await w.later(6)
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0].text.indexOf('Broke')).toBeLessThan(w.sent[0].text.indexOf('links work'))
  })
})

describe('a step that closes', () => {
  it('with others open is for information only; the last one wakes the session to check the goal, once', async () => {
    const w = world()
    const b = w.step(w.parent)
    w.close(w.a)
    await w.check()
    await w.later(600)
    expect([w.rows().map((r) => r.urgency), w.sent]).toEqual([['fyi'], []])
    w.state.now += 1000
    w.close(b)
    await w.check()
    await w.check()
    w.restart()
    await w.check()
    await w.later(6)
    expect(w.rows()).toHaveLength(2)
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0].text).toContain('check its goal')
  })
  it('a dropped one says so', async () => {
    const w = world()
    w.step(w.parent)
    w.close(w.a, 'invalidated')
    await w.check()
    expect(w.rows()[0]).toMatchObject({ urgency: 'normal', result: 'Dropped: All good.', lastStep: false })
  })

  const done = (w: ReturnType<typeof world>) => createStepsDone({ me: 'lasse', working: () => false, scheduleFacts: () => ({}), now: () => w.state.now, log: () => {}, takesOver: (s, p, at, d) => w.hb.takesOver(s, p, at, d) })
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
  describe('without a delegate and a session', () => {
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
      expect(w.started[0]).toContain('you do not become it')
      expect(w.read(w.parent).properties.delegate).toBeUndefined()
    })
    it('asks the owner when that session said nothing, but not beside its question or while its turn is routed', async () => {
      const { w, steps, id } = await closed()
      w.hb.sessionTurnEnded(id, 'success')
      w.state.running.add(id)
      await steps.check(w.space, w.brain as never)
      expect(waits(w)).toEqual([])
      w.state.running.clear()
      w.run('task.track', { id: w.parent, waits: [{ id, who: 'lasse', kind: 'question', why: 'Which one?', since: new Date(w.state.now).toISOString() }] })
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
      expect(w.sent[0].text).toContain('you do not become it')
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
      expect([w.started, w.hb.takesOver('main', w.parent, w.read(w.a).entries.find((e: any) => e.text.startsWith('resolved')).at, undefined)]).toEqual([[], 'no'])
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
        expect(w.sent[0].text).not.toContain('you do not become it')
        w.hb.sessionTurnEnded('main', 'success')
        await done(w).check(w.space, w.brain as never)
        expect(waits(w)).toEqual([])
      }
    })
    it('a stopped session that asked after all is not asked over; one put away starts no other', async () => {
      const { w, steps, id } = await closed()
      w.hb.sessionTurnEnded(id, 'interrupted')
      w.run('task.track', { id: w.parent, waits: [{ id, who: 'lasse', kind: 'question', why: 'Which one?' }] })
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
      expect(failed.w.sent[0].text).toContain('you do not become it')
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
      w.run('task.track', { id: w.parent, waits: [{ id: 'old', who: 'lasse', kind: 'question', why: 'Older?', since: '2020-01-01T00:00:00.000Z', snoozed_until: 'open' }] })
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
      w.run('task.track', { id: w.parent, waits: [{ id, who: 'lasse', kind: 'question', why: 'Which one?' }] })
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
    it('a delegate set meanwhile ends the limits and the follow-up', async () => {
      const { w, id } = await closed()
      w.hb.sessionTurnEnded(id, 'success')
      const at = w.read(w.a).entries.find((e: any) => e.text.startsWith('resolved')).at
      expect(w.hb.takesOver('main', w.parent, at, 'atlas')).toBe('yes')
      expect(w.hb.takesOver('main', w.parent, at, undefined)).toEqual({ unlessAskedBy: id })
    })
    it('an asked owner settles it: the steps are not read on every look', async () => {
      const { w, steps, id } = await closed()
      w.hb.sessionTurnEnded(id, 'success')
      w.run('task.track', { id: w.parent, waits: [{ id, who: 'lasse', kind: 'question', why: 'Which one?' }] })
      await steps.check(w.space, w.brain as never)
      w.state.reads = 0
      await steps.check(w.space, w.brain as never)
      expect(w.state.reads).toBe(0)
    })
    it('an update while steps are open starts nothing; a start that fails asks the owner after half an hour', async () => {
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
      const v = world({ session: false })
      await v.end(v.call())
      await v.later(6)
      expect(v.started).toEqual([])
    })
    it('a session started for a delegate reads no such limits', async () => {
      const w = world({ delegate: 'atlas', session: false })
      w.close(w.a)
      await w.check()
      await w.later(6)
      expect(w.started[0]).not.toContain('you do not become it')
    })
  })
})

describe('what must not lose a hand-back', () => {
  it('a turn that failed is no reading of it: it comes again', async () => {
    const w = world()
    await w.end(w.call())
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
    expect(w.hb.takesOver('main', w.parent, w.rows()[0] && w.read(w.a).entries.find((e: any) => e.text.startsWith('resolved')).at, undefined)).toBe('no')
  })
  it('a start that never came about gives its rows back soon; one waiting for room keeps them', async () => {
    const w = world({ delegate: 'atlas', session: false })
    w.state.lost = true
    await w.end(w.call())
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
    await w.end(w.call())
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
    const b = w.step(w.parent)
    w.sessions.set('step-b', b)
    await w.end(w.call(), 'step-b')
    w.restart()
    await w.check()
    expect(w.rows().filter((r) => r.trigger === 'closed')).toEqual([])
  })
  it('writes one journal line when a tick comes during the write', async () => {
    const w = world()
    let open = () => {}
    w.state.gate = new Promise((done) => { open = done })
    const first = w.hb.turnEnded(w.space, w.brain as never, 'step-a', w.call(), 't')
    await new Promise((r) => setTimeout(r, 5))
    const tick = w.check()
    await new Promise((r) => setTimeout(r, 5))
    open()
    await Promise.all([first, tick])
    expect(w.notes(w.parent)).toHaveLength(1)
  })
  it('a main task that is gone does not keep the turn unrouted', async () => {
    const w = world()
    const gone = { ...w.brain, get: async (path: string) => { if (path.endsWith(w.parent)) throw Object.assign(new Error('gone'), { status: 404 }); return w.brain.get(path) } }
    await w.hb.turnEnded(w.space, gone as never, 'step-a', w.call(), 't')
    expect(w.rows()).toEqual([])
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
      await w.end(w.call())
      w.state.onRead = () => happens(w)
      await w.later(6)
      expect(w.sent).toEqual([])
    }
  })
  it('a reload, and a host that just started and knows nobody\'s presence yet', async () => {
    const w = world()
    w.hb.presence('main', w, { draft: false, input: true })
    await w.end(w.call())
    w.hb.presence('main', w, null)
    await w.later(20)
    expect(w.sent).toEqual([])
    w.justStarted()
    await w.later(50)
    expect(w.sent).toEqual([])
    await w.later(11)
    expect(w.sent).toHaveLength(1)
  })
  it('Bring it in during a turn waits for its end, then goes out whatever the owner does', async () => {
    const w = world()
    await w.end(w.call())
    w.state.running.add('main')
    await w.hb.act('main', 'bring_in', [w.rows()[0].id])
    expect(w.sent).toEqual([])
    w.state.running.clear()
    w.hb.userWrote('main')
    await w.later(1)
    expect(w.sent).toHaveLength(1)
  })
  it('Bring it in says so when the session does not take it', async () => {
    const w = world()
    await w.end(w.call())
    w.state.outcome = 'busy'
    await expect(w.hb.act('main', 'bring_in', [w.rows()[0].id])).rejects.toThrow('cannot take the update now')
    expect(w.rows()[0].state).not.toBe('delivered')
  })
  it('Bring it in on a main task that closed meanwhile takes the card away and names no retry', async () => {
    const w = world()
    await w.end(w.call())
    w.hb.cards('main')
    w.close(w.a)
    w.close(w.parent)
    await expect(w.hb.act('main', 'bring_in', [w.rows()[0].id])).rejects.toThrow(/^This task is closed or someone else's now/)
    expect(w.shown.at(-1)).toEqual([])
    const v = world()
    await v.end(v.call())
    v.state.outcome = 'refused'
    await expect(v.hb.act('main', 'bring_in', [v.rows()[0].id])).rejects.toThrow('cannot be handed an update')
  })
  it('a close whose main task\'s owner was asked since is in the journal, and wakes nobody', async () => {
    const w = world()
    w.close(w.a)
    await new Promise((r) => setTimeout(r, 5))
    w.run('task.track', { id: w.parent, waits: [{ id: 'main', who: 'lasse', kind: 'review', why: 'Review: all of it' }] })
    await w.check()
    await w.later(600)
    expect([w.sent, w.notes(w.parent).length, w.rows()[0].state]).toEqual([[], 1, 'acked'])
  })
  it('a main task that changed hands', async () => {
    const w = world({ shared: true })
    await w.end(w.call())
    w.run('task.track', { id: w.parent, assignee_ids: ['dominik'] })
    await w.later(6)
    expect([w.sent, w.rows()[0].state]).toEqual([[], 'orphaned'])
  })
})

it('reads the brain once a minute, not on every tick, for what cannot go out', async () => {
  const w = world({ session: false })
  await w.end(w.call())
  await w.later(6)
  w.state.reads = 0
  for (let i = 0; i < 25; i++) await w.later(2)
  expect(w.state.reads).toBe(0)
  await w.later(20)
  expect(w.state.reads).toBe(1)
})

it('the message quotes the open question of the session it goes to', async () => {
  const w = world()
  w.run('task.track', { id: w.parent, waits: [{ id: 'main', who: 'lasse', kind: 'question', why: 'Send it today?' }] })
  await w.end(w.call())
  await w.later(6)
  expect(w.sent[0].text).toContain('"Send it today?"')
})

it('an older chat of the main task loses its cards once a newer session has them', async () => {
  const w = world()
  w.hb.presence('main', w, { draft: true, input: true })
  await w.end(w.call())
  w.sessions.set('newer', w.parent)
  w.shown.length = 0
  w.hb.presence('newer', w, { draft: true, input: true })
  await w.later(1)
  expect(w.shown[0]).toEqual([])
  expect(w.shown[1]).toHaveLength(1)
})

describe('a step\'s question nobody answers becomes its owner\'s', () => {
  const asked = async (opts = {}) => {
    const w = world(opts)
    await w.end(w.call({ for_parent: [{ kind: 'question', text: 'Rewrite?', blocks_me: true }] }))
    return w
  }
  const who = (w: ReturnType<typeof world>) => w.read(w.a).properties.waits.map((x: any) => [x.who, x.kind, x.why])
  it('when the main task\'s only chat is put away, or it closed', async () => {
    const w = await asked()
    await w.check()
    expect(who(w)).toEqual([['main task', 'outside', 'Rewrite?']])
    w.sessions.delete('main')
    await w.check()
    await w.check()
    expect(who(w)).toEqual([['lasse', 'question', 'Rewrite?']])
  })
  it('when it lay under a draft for half an hour', async () => {
    const w = await asked()
    w.hb.presence('main', w, { draft: true, input: false })
    await w.later(31 * 60)
    await w.check()
    expect(who(w)).toEqual([['lasse', 'question', 'Rewrite?']])
  })
  it('not while the agent has it, and an answered step keeps its own state', async () => {
    const w = await asked()
    await w.later(6)
    await w.later(20 * 60)
    await w.check()
    expect(who(w)[0][0]).toBe('main task')
    w.run('task.track', { id: w.a, waits: null })
    w.sessions.delete('main')
    await w.check()
    expect(w.read(w.a).properties.waits ?? []).toEqual([])
  })
})

it('a close dismissed on its card is still asked of the owner; steps that could not be read are not asked about yet', async () => {
  const w = world()
  w.close(w.a)
  await w.check()
  const closedAt = w.read(w.a).entries.find((e: any) => e.text.startsWith('resolved')).at
  expect(w.hb.takesOver('main', w.parent, closedAt, undefined)).toBe('for_now')
  await w.hb.act('main', 'dismiss', [w.rows()[0].id])
  expect(w.hb.takesOver('main', w.parent, closedAt, undefined)).toBe('no')
  // Closed after the last look: its row is still to come.
  expect(w.hb.takesOver('main', w.parent, new Date(w.state.now + 5000).toISOString(), undefined)).toBe('for_now')
  const v = world()
  v.close(v.a)
  const broken = { ...v.brain, get: async (path: string, q?: Record<string, unknown>) => { if (path.endsWith(v.a)) throw new Error('down'); return v.brain.get(path, q) } }
  await v.hb.check(v.space, broken as never)
  expect(v.hb.takesOver('main', v.parent, '2020-01-01', undefined)).toBe('for_now')
  v.state.now += 31 * 60_000
  expect(v.hb.takesOver('main', v.parent, '2020-01-01', undefined)).toBe('no')
})

describe('what a second look found', () => {
  const ask = (w: ReturnType<typeof world>, text = 'Rewrite?') => w.hb.turnEnded(w.space, w.brain as never, 'step-a', w.call({ for_parent: [{ kind: 'question', text, blocks_me: true }] }), text)
  const waits = (w: ReturnType<typeof world>) => w.read(w.a).properties.waits.map((x: any) => x.who)
  const asked = async () => {
    const w = world()
    await w.end(w.call({ for_parent: [{ kind: 'question', text: 'Rewrite?', blocks_me: true }] }))
    await w.later(6)
    return w
  }
  it('a session that says running for good keeps a hand-back two hours at most', async () => {
    const w = await asked()
    w.state.running.add('main')
    await w.later(3600)
    await w.check()
    expect(waits(w)).toEqual(['main task'])
    await w.later(2 * 3600)
    await w.check()
    expect(waits(w)).toEqual(['lasse'])
  })
  it('Stop on the turn with a step\'s question sends the question to the owner', async () => {
    const w = await asked()
    w.hb.sessionTurnEnded('main', 'interrupted')
    await w.check()
    expect(waits(w)).toEqual(['lasse'])
  })
  it('one row whose step is gone or unreadable does not keep another from its owner', async () => {
    const w = world()
    const b = w.step(w.parent)
    w.sessions.set('step-b', b)
    await ask(w)
    await w.end(w.call({ for_parent: [{ kind: 'question', text: 'Mine?', blocks_me: true }] }), 'step-b')
    w.sessions.delete('main')
    const broken = { ...w.brain, get: async (path: string, q?: Record<string, unknown>) => { if (path.endsWith(w.a)) throw new Error('down'); return w.brain.get(path, q) } }
    await w.hb.check(w.space, broken as never)
    expect(w.read(b).properties.waits.map((x: any) => x.who)).toEqual(['lasse'])
    const gone = { ...w.brain, get: async (path: string, q?: Record<string, unknown>) => { if (path.endsWith(w.a)) throw Object.assign(new Error('gone'), { status: 404 }); return w.brain.get(path, q) } }
    await w.hb.check(w.space, gone as never)
    expect(w.rows()[0].askedOwner).toBe(true)
  })
  it('starts that never came about are no tries', async () => {
    const w = world({ delegate: 'atlas', session: false })
    w.state.lost = true
    await w.end(w.call())
    for (let i = 0; i < 8; i++) await w.later(62)
    expect(w.started.length).toBeGreaterThan(4)
    expect(w.rows()[0].state).not.toBe('orphaned')
  })
  it('a full disk changes nothing in memory either', async () => {
    const w = world()
    const store = new HandBackStore(w.file, 0)
    await w.end(w.call())
    const fresh = new HandBackStore(w.file, 0)
    ;(fresh as never as { persist(): void }).persist = () => { throw new Error('ENOSPC') }
    expect(() => fresh.update([fresh.rows()[0].id], { state: 'acked' })).toThrow('ENOSPC')
    expect(() => fresh.add({ ...fresh.rows()[0], id: 'other' }, 0)).toThrow('ENOSPC')
    expect([fresh.rows().length, fresh.rows()[0].state === 'acked', store.rows().length]).toEqual([1, false, 0])
  })
  it('Later holds after Bring it in, and when pressed while the send reads', async () => {
    const w = world()
    await w.end(w.call())
    const id = w.rows()[0].id
    w.state.running.add('main')
    await w.hb.act('main', 'bring_in', [id])
    await w.hb.act('main', 'later', [id])
    w.state.running.clear()
    w.hb.presence('main', w, { draft: true, input: false })
    w.hb.sessionTurnEnded('main', 'success')
    await w.later(10)
    expect(w.sent).toEqual([])
    const v = world()
    await v.end(v.call())
    v.state.onRead = () => { void v.hb.act('main', 'later', [v.rows()[0].id]) }
    await v.later(6)
    expect(v.sent).toEqual([])
  })
  it('an old question does not take a newer one of the same step with it', async () => {
    const w = world()
    w.state.reachable = false
    await ask(w, 'First?')
    w.state.now += 31 * 60_000
    w.state.reachable = true
    await w.end(w.call({ for_parent: [{ kind: 'question', text: 'Second?', blocks_me: true }] }))
    await w.check()
    expect(waits(w)).toEqual(['main task'])
  })
})
