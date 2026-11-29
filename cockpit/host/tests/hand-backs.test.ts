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
  const state = { now: Date.now() + 1000, running: new Set<string>(), starting: false, reachable: true, outcome: 'delivered' as string, down: false, failPost: false, clients: 1 }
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
      return read(path.split('/')[2])
    },
    async post(path: string, body: Record<string, unknown>) {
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
  const shown: HandBackCard[][] = []
  const logs: string[] = []
  const make = () => createHandBacks({
    store: new HandBackStore(file, 0), me: 'lasse', space: () => space, brain: () => brain as never, log: (l) => logs.push(l), now: () => state.now,
    sessionOn: (taskId) => [...sessions].reverse().find(([, t]) => t === taskId)?.[0] ?? null,
    taskOf: (id) => (sessions.has(id) ? { taskId: sessions.get(id)!, spaceId: 'main' } : null),
    reachable: () => state.reachable, running: (id) => state.running.has(id), starting: () => state.starting,
    addressOf: (id) => `eml-${id}`,
    deliver: async (to, text) => { if (state.outcome === 'delivered') sent.push({ to, text }); return state.outcome as never },
    start: (_space, t, prompt) => { started.push(prompt); sessions.set('fresh', t.id); return { sessionId: 'fresh' } },
    show: (_id, cards) => { shown.push(cards); return state.clients > 0 },
  })
  let hb = make()
  const router = createTaskRouter({
    ledger: { get: (id: string) => (sessions.has(id) ? { sessionId: id, taskId: sessions.get(id), spaceId: null, attention: null } : undefined) } as never,
    spaces: { resolve: () => space }, brain: () => brain as never, owner: 'lasse', log: (l) => logs.push(l),
    handBack: (s, b, id, call, at) => hb.turnEnded(s, b, id, call, at),
  })
  const call = (over: Partial<EndTurn> = {}): EndTurn => ({ result: 'Links repaired.', for_parent: [{ kind: 'fact', text: 'The 5 links work again.' }], ...over })
  const ctx = { owner: 'lasse', agent: 'atlas', members: [], parent: { id: parent, answers: true } }
  return {
    parent, a, step, sessions, state, sent, started, shown, logs, read, run, brain, space, call, file,
    get hb() { return hb }, restart: () => { hb = make() },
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
    expect(w.notes(w.parent)).toEqual([expect.stringMatching(/^From step task-2 \(.+\): The 5 links work again\. \[hand-back /)])
    await w.hb.tick()
    expect(w.sent).toEqual([])
    await w.later(6)
    await w.later(6)
    expect(w.sent.map((s) => s.to)).toEqual(['main'])
    expect(w.sent[0].text).toContain('The 5 links work again.')
    w.hb.sessionTurnEnded('main')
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
    w.hb.sessionTurnEnded('main')
    expect(w.hb.cards('main')).toHaveLength(1)
    await w.hb.act('main', 'bring_in', [id])
    expect(w.sent).toHaveLength(1)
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
    await w.later(6)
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
    await w.later(6)
    await w.later(6)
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
    await w.later(6)
    expect(w.sent).toEqual([])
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

  const done = (w: ReturnType<typeof world>) => createStepsDone({ me: 'lasse', working: () => false, scheduleFacts: () => ({}), now: () => w.state.now, log: () => {}, takesOver: (p, at, d) => w.hb.takesOver(p, at, d) })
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
    w.hb.sessionTurnEnded('main')
    await done(w).check(w.space, w.brain as never)
    expect(waits(w)).toEqual([])
  })
  it('a main task without a delegate and a session is still the owner\'s', async () => {
    const w = world({ session: false })
    w.close(w.a)
    await w.check()
    await w.later(6)
    await done(w).check(w.space, w.brain as never)
    expect([waits(w), w.started]).toEqual([['steps-done'], []])
  })
})
