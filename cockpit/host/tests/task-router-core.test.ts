import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The router's writes against a real core brain (schema 23): core accepts the
// waits it sends, keeps waiting_on as the most urgent wait, and refuses a stale
// base_rev, so the router reads again instead of dropping another wait.

const home = mkdtempSync(join(tmpdir(), 'cockpit-task-router-core-'))
process.env.EML_COCKPIT_HOME = home
const require = createRequire(import.meta.url)
const core = require('@engramprotocol/core')

type Router = typeof import('../src/application/task-router.js')
type Ledger = typeof import('../src/session-ledger.js')['SessionLedger']

const ask = (q: string) => `### Handoff\nResult: built it\nQuestions:\n- [lara] ${q}`

describe('the router on a real brain', () => {
  let router: Router
  let SessionLedger: Ledger
  beforeAll(async () => {
    router = await import('../src/application/task-router.js')
    SessionLedger = (await import('../src/session-ledger.js')).SessionLedger
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  const world = (bringsBack?: Parameters<Router['createTaskRouter']>[0]['bringsBack']) => {
    const eml = new core.EML({ dbPath: ':memory:', namespace: 'test' })
    const run = (name: string, input: unknown) => eml.apply({ name, input })
    run('object.create', { object: 'mission', fields: { goal: 'g', kpi: { due: '2027-06-30' }, mode: 'grows', id: 'eml', name: 'EML' } })
    const task = run('engram.create', { type: 'task', title: 'router-core-task', content: 'a task', scope: 'mission.eml', status: 'active', properties: {} })
    let before: (() => void) | null = null
    const brain = {
      async get(path: string) { return eml.engrams.getRaw(path.split('/')[2]) },
      async post(path: string, body: Record<string, unknown>) {
        before?.(); before = null
        try {
          return run('task.track', { ...body, id: path.split('/')[2] })
        } catch (err) {
          if ((err as { code?: string }).code === 'CONFLICT') throw Object.assign(new Error((err as Error).message), { status: 409 })
          throw err
        }
      },
    }
    const ledger = new SessionLedger()
    for (const s of ['s1', 's2']) ledger.recordSpawn(s, null, 'bp-eml', 'claude', false, task.id)
    const logs: string[] = []
    const r = router.createTaskRouter({ ledger, spaces: { resolve: () => ({ shared: false }) as never }, brain: () => brain, owner: 'lara', bringsBack, log: (l) => logs.push(l) })
    const props = () => eml.engrams.getRaw(task.id).properties as Record<string, any>
    return { eml, run, task, r, props, logs, ledger, brain, interleave: (fn: () => void) => { before = fn } }
  }

  it('a turn that answered nothing leaves the wait; with a word of its own it replaces it', async () => {
    const w = world()
    await w.r.turnEnded('s1', ask('First?'))
    await w.r.turnEnded('s1', 'read it', null, { unsaid: true, keepAsk: true })
    expect(w.props().waits.map((x: any) => x.why)).toEqual(['First?'])
    await w.r.turnEnded('s1', ask('Second?'), null, { unsaid: true, keepAsk: true })
    expect(w.props().waits.map((x: any) => x.why)).toEqual(['Second?'])
  })

  it('two sessions ask, core puts the older on waiting_on; an answer brings up the next', async () => {
    const w = world()
    await w.r.turnEnded('s1', ask('First?'))
    await w.r.turnEnded('s2', ask('Second?'))
    expect(w.props().waits.map((x: any) => [x.id, x.why])).toEqual([['s1', 'First?'], ['s2', 'Second?']])
    expect(w.props().waiting_on).toMatchObject({ session_id: 's1', why: 'First?', kind: 'question' })
    await w.r.answered('s1')
    expect(w.props().waiting_on).toMatchObject({ session_id: 's2', why: 'Second?' })
    await w.r.answered('s2')
    expect(w.props().waits).toBeUndefined()
    expect(w.props().waiting_on).toBeUndefined()
    expect(w.logs.filter((l) => l.includes('failed'))).toEqual([])
    w.eml.close()
  })

  describe('an ask for someone else without a check, from the call to the task', () => {
    const ASK = { result: 'Mail sent', ask: { who: 'outside:Kim', what: 'answer the mail' } }
    /** The call recorded and routed as the host does it: the same turn context, wake-up and router. */
    const turn = async (opts: { schedule?: Record<string, unknown>; steps?: { open: number; covered: boolean }; afterCall?: (w: ReturnType<typeof world>) => void }) => {
      const { createTurnContexts } = await import('../src/application/turn-context.js')
      const { createTurnWake } = await import('../src/application/turn-wake.js')
      const { recordEndTurn } = await import('../src/application/record-end-turn.js')
      const { endTurnAnswer } = await import('../src/domain/turn-end.js')
      const { runComingAt } = await import('../src/domain/task-schedule.js')
      const w = world((task) => ({
        nextRun: runComingAt(task.properties?.schedule as never, {}, Date.now(), 3_600_000) !== null,
        steps: opts.steps ?? null,
      }))
      if (opts.schedule) w.run('task.track', { id: w.task.id, schedule: opts.schedule })
      const contexts = createTurnContexts({ ledger: w.ledger, spaces: { resolve: () => ({ id: 'x', shared: false, agent: 'atlas' }) as never }, brain: () => w.brain, owner: 'lara', stepsOf: () => opts.steps ?? null })
      const wake = createTurnWake({ where: () => ({ taskId: w.task.id, brain: w.brain, agent: 'atlas', spaceId: null }), zone: () => 'UTC', log: () => {} } as never)
      let ctx: never
      const recorded = await recordEndTurn({
        turnOf: (id) => contexts.of(id),
        callTime: () => ({ now: Date.now(), zone: 'UTC' }),
        keep: (_id, said) => { ctx = said.ctx as never },
        turnWake: (id, { edit }) => wake.settle(id, { edit }),
      }, 's1', ASK)
      const answer = endTurnAnswer(ASK, recorded.derived, recorded as never)
      opts.afterCall?.(w)
      await w.r.turnEnded('s1', 'Sent.', ASK, { ctx: ctx! })
      expect(w.logs.filter((l) => l.includes('failed'))).toEqual([])
      return { w, answer, recorded, waits: (w.props().waits ?? []).map((x: any) => [x.id, x.who, x.kind, x.why]) }
    }
    const CRON = { crons: ['0 8 * * *'], time_zone: 'UTC' }
    const KIM = [['s1', 'Kim', 'outside', 'answer the mail']]

    it('with a next run the wait the answer named is on the task', async () => {
      const { answer, waits, w } = await turn({ schedule: CRON })
      expect(answer).toContain('waiting on Kim')
      expect(waits).toEqual(KIM)
      w.eml.close()
    })

    it('with covered open steps too', async () => {
      const { answer, waits, w } = await turn({ steps: { open: 1, covered: true } })
      expect(answer).toContain('waiting on Kim')
      expect(waits).toEqual(KIM)
      w.eml.close()
    })

    it('with neither, or with steps that are not covered, there is no wait and the answer asks for a check', async () => {
      for (const opts of [{}, { steps: { open: 1, covered: false } }]) {
        const { recorded, waits, w } = await turn(opts)
        expect(recorded.missing).toEqual(['when'])
        expect(waits).toEqual([])
        w.eml.close()
      }
    })

    it('a schedule that went between the call and the write brings nothing back: no wait', async () => {
      const { waits, w } = await turn({ schedule: CRON, afterCall: (x) => x.run('task.track', { id: x.task.id, schedule: null }) })
      expect(waits).toEqual([])
      w.eml.close()
    })
  })

  it('a write that came in between is not lost: the stale rev is refused and the router redoes its change', async () => {
    const w = world()
    w.interleave(() => w.run('task.track', { id: w.task.id, waits: [{ id: 'other', who: 'lara', kind: 'review', why: 'Review: x', session_id: 'other' }] }))
    await w.r.turnEnded('s1', ask('First?'))
    expect(w.props().waits.map((x: any) => x.id)).toEqual(['other', 's1'])
    // v0.23: the question ranks above the review written in between
    expect(w.props().waiting_on).toMatchObject({ session_id: 's1', kind: 'question' })
    w.eml.close()
  })

  it('a wait from an older waiting_on with odd values is written back in a shape core takes', async () => {
    const w = world()
    w.run('task.track', { id: w.task.id, waiting_on: { who: 'kim', kind: 'later', why: 'reply', since: 'soon' } })
    await w.r.turnEnded('s1', ask('First?'))
    expect(w.props().waits.map((x: any) => x.id)).toEqual(['waiting_on', 's1'])
    expect(w.logs.filter((l) => l.includes('failed'))).toEqual([])
    w.eml.close()
  })
})
