import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the host modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-next-step-'))
process.env.EML_COCKPIT_HOME = home

import { reminder } from '../src/domain/turn-end.js'

type NextStep = typeof import('../src/application/next-step.js')
const NEXT = reminder(['next'])
type Ledger = typeof import('../src/session-ledger.js')['SessionLedger']

const RUN = '2026-11-19T08:00:00.000Z'
const job = (patch: Partial<import('../src/application/next-step.js').JobFacts> = {}) =>
  ({ held: false, channel: false, runWaiting: false, ...patch })

function fakeBrain(tasks: Record<string, Record<string, unknown>>) {
  const posts: Array<{ path: string; body: Record<string, unknown> }> = []
  return {
    posts,
    async get(path: string) {
      const task = tasks[path.replace('/engram/', '')]
      if (!task) throw new Error('not found')
      return task
    },
    async post(path: string, body: Record<string, unknown>) {
      posts.push({ path, body })
      return {}
    },
  }
}

describe('next triggers', () => {
  let mod: NextStep
  beforeAll(async () => { mod = await import('../src/application/next-step.js') })

  const facts = (patch: Partial<Parameters<NextStep['nextTriggers']>[0]> = {}) => ({
    task: { status: 'active', properties: {} }, owner: 'lara', sessionId: 'me', runStartedAt: RUN, jobs: [], nextRunAt: null, otherSession: false, steps: [], ...patch,
  })

  it('finds none for an open task with nothing ahead', () => {
    expect(mod.nextTriggers(facts())).toEqual([])
  })

  it('counts a wait on the user only from this run or a newer one', () => {
    const wait = (since: string) => facts({ task: { status: 'active', properties: { waiting_on: { who: 'lara', why: 'go?', since, session_id: 's' } } } })
    expect(mod.nextTriggers(wait('2026-11-19T09:00:00.000Z'))).toEqual(['wait'])
    expect(mod.nextTriggers(wait('2026-11-18T09:00:00.000Z'))).toEqual([])
  })

  it('counts any wait this session set since its run began, and nobody else\'s wait on someone else', () => {
    const wait = (patch: Record<string, unknown>) => facts({ task: { status: 'active', properties: { waits: [{ id: 'me', who: 'dominik', kind: 'review', why: 'check the numbers', since: '2026-11-19T09:00:00.000Z', session_id: 'me', ...patch }] } } })
    expect(mod.nextTriggers(wait({}))).toEqual(['wait'])
    expect(mod.nextTriggers(wait({ who: 'Acme', kind: 'outside' }))).toEqual(['wait'])
    expect(mod.nextTriggers(wait({ since: '2026-11-18T09:00:00.000Z' }))).toEqual([])
    expect(mod.nextTriggers(wait({ id: 'other', session_id: 'other' }))).toEqual([])
  })

  it('counts a next run of the schedule, a channel and a run that waits, not a held record', () => {
    expect(mod.nextTriggers(facts({ nextRunAt: '2026-11-20T10:00:00Z' }))).toEqual(['job'])
    expect(mod.nextTriggers(facts({ jobs: [job({ channel: true })] }))).toEqual(['job'])
    expect(mod.nextTriggers(facts({ jobs: [job({ runWaiting: true })] }))).toEqual(['job'])
    expect(mod.nextTriggers(facts({ jobs: [job({ channel: true, held: true }), job({ runWaiting: true, held: true }), job()] }))).toEqual([])
    // the schedule's next run is the task's: a record held here does not take it away
    expect(mod.nextTriggers(facts({ nextRunAt: '2026-11-20T10:00:00Z', jobs: [job({ held: true })] }))).toEqual(['job'])
  })

  it('counts only steps the runner can move', () => {
    const step = (patch: Record<string, unknown>) => ({ status: 'planned', checkpoint: 'after', autonomous: true, depsCanResolve: true, ...patch })
    expect(mod.nextTriggers(facts({ steps: [step({ status: 'active', checkpoint: undefined })] }))).toEqual(['step'])
    expect(mod.nextTriggers(facts({ steps: [step({})] }))).toEqual(['step'])
    expect(mod.nextTriggers(facts({ steps: [step({ checkpoint: undefined }), step({ autonomous: false }), step({ depsCanResolve: false })] }))).toEqual([])
    // A planned step under a planned task runs all the same (decision runner-starts-steps-regardless-of-parent).
    expect(mod.nextTriggers(facts({ task: { status: 'planned', properties: {} }, steps: [step({})] }))).toEqual(['step'])
  })
})

describe('next-step check', () => {
  let mod: NextStep
  let SessionLedger: Ledger
  beforeAll(async () => {
    mod = await import('../src/application/next-step.js')
    SessionLedger = (await import('../src/session-ledger.js')).SessionLedger
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  const setup = (tasks: Record<string, Record<string, unknown>>, opts: {
    space?: { shared: boolean }
    jobs?: ReturnType<typeof job>[]
    watched?: boolean
    /** The provider's chat sessions have the end_turn tool (default: they do). */
    tool?: boolean
    delivers?: boolean
    /** What this cockpit's record of the task says of its schedule. */
    scheduleFacts?: { cursor?: string | null; firedWake?: string | null; waitingRunDueAt?: string | null; needsOk?: boolean }
  } = {}) => {
    const ledger = new SessionLedger()
    // The ledger file outlives a test: earlier tests' sessions are put away.
    for (const e of ledger.list()) ledger.archive(e.sessionId)
    const brain = fakeBrain(tasks)
    const delivered: string[] = []
    const waited: string[] = []
    const quiet: string[] = []
    const state = { watched: opts.watched ?? false, seenAt: '', working: false, now: new Date('2026-11-19T10:00:00Z') }
    const check = mod.createNextStepCheck({
      ledger, spaces: { resolve: () => (opts.space ?? { shared: false }) as never }, brain: () => brain,
      owner: 'lara', log: () => {},
      endTurnTool: (id) => ledger.get(id)?.runtime === 'sdk' && (opts.tool ?? true),
      jobsOf: () => opts.jobs ?? [],
      ...(opts.scheduleFacts ? { scheduleFacts: () => opts.scheduleFacts! } : {}),
      runStartedAt: () => RUN,
      working: () => state.working,
      watched: () => state.watched,
      seen: (_id, since) => state.seenAt !== '' && state.seenAt >= since,
      deliver: async (id, text) => { delivered.push(`${id}: ${text}`); return opts.delivers ?? true },
      waiting: (id) => waited.push(id),
      quiet: (id) => quiet.push(id),
      now: () => state.now,
    })
    return { ledger, brain, check, delivered, waited, quiet, state }
  }

  it('prompts once, then puts the task on the user when the next stop still has no next step', async () => {
    const { ledger, brain, check, delivered, waited } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } })
    ledger.recordSpawn('w1-1', null, 'bp-eml', 'claude', true, 't1')
    await check.turnEnded('w1-1')
    expect(delivered).toEqual([`w1-1: ${NEXT}`])
    expect(brain.posts).toEqual([])
    await check.turnEnded('w1-1')
    expect(delivered).toHaveLength(1)
    expect(brain.posts[0]).toEqual({ path: '/task/t1/track', body: { waits: [{ id: 'w1-1', who: 'lara', kind: 'stopped', why: mod.NO_NEXT_STEP, since: '2026-11-19T10:00:00.000Z', session_id: 'w1-1' }] } })
    expect(ledger.get('w1-1')!.attention).toMatchObject({ kind: 'question', reason: mod.NO_NEXT_STEP })
    expect(waited).toEqual(['w1-1'])
  })

  it('a task whose schedule has a run coming up has its next step: a repeating time or a wake-up ahead, or one that is due and not fired yet; not a paused one, not one past its end', async () => {
    const check = async (id: string, schedule: Record<string, unknown>, scheduleFacts?: { cursor?: string | null; firedWake?: string | null }) => {
      const w = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous', schedule } } }, scheduleFacts ? { scheduleFacts } : {})
      w.ledger.recordSpawn(id, null, 'bp-eml', 'claude', true, 't1')
      await w.check.turnEnded(id)
      return w.delivered.length
    }
    expect(await check('w-s1', { crons: ['0 8 * * *'], time_zone: 'UTC' })).toBe(0)
    expect(await check('w-s2', { at: '2026-11-19T12:00:00.000Z', by_session: 'w-s2' })).toBe(0)
    expect(await check('w-s3', { crons: ['0 8 * * *'], time_zone: 'UTC', paused: true })).toBe(1)
    expect(await check('w-s5', { crons: ['0 8 * * *'], time_zone: 'UTC', ends_at: '2026-11-19T09:00:00.000Z' })).toBe(1)
    // a wake-up that has passed and is not fired yet is a run coming up: the next pass fires it
    expect(await check('w-s4', { at: '2026-11-19T09:00:00.000Z' })).toBe(0)
    // one this cockpit fired already (clearing it on the task has not arrived) is not
    expect(await check('w-s6', { at: '2026-11-19T09:00:00.000Z' }, { firedWake: '2026-11-19T09:00:00.000Z' })).toBe(1)
    // a paused schedule's passed wake-up fires nothing
    expect(await check('w-s7', { at: '2026-11-19T09:00:00.000Z', paused: true })).toBe(1)
  })

  it('a repeating time held for the user\'s OK is no next step; the wake-up still is', async () => {
    const check = async (id: string, schedule: Record<string, unknown>) => {
      const w = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous', schedule } } }, { scheduleFacts: { cursor: '2026-11-19T10:00:00.000Z', needsOk: true } })
      w.ledger.recordSpawn(id, null, 'bp-eml', 'claude', true, 't1')
      await w.check.turnEnded(id)
      return w.delivered.length
    }
    expect(await check('w-h1', { crons: ['0 8 * * *'], time_zone: 'UTC' })).toBe(1)
    expect(await check('w-h2', { crons: ['0 8 * * *'], time_zone: 'UTC', at: '2026-11-19T12:00:00.000Z' })).toBe(0)
  })

  it('flags at once when the prompt does not arrive', async () => {
    const { ledger, brain, check } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } }, { delivers: false })
    ledger.recordSpawn('w1-2', null, 'bp-eml', 'claude', true, 't1')
    await check.turnEnded('w1-2')
    expect(brain.posts[0].body.waits).toEqual([expect.objectContaining({ why: mod.NO_NEXT_STEP })])
  })

  it('adds its stopped wait next to another session\'s wait on the task', async () => {
    const other = { id: 'u1', who: 'kim', kind: 'outside', why: 'reply to the offer', since: '2026-11-19T09:00:00.000Z', session_id: 'u1' }
    const { ledger, brain, check } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous', waits: [other] } } }, { delivers: false })
    ledger.recordSpawn('w1-x', null, 'bp-eml', 'claude', true, 't1')
    await check.turnEnded('w1-x')
    expect(brain.posts[0].body.waits).toEqual([other, expect.objectContaining({ id: 'w1-x', kind: 'stopped' })])
  })

  it('leaves a worker alone whose task has a next step after the prompt', async () => {
    const tasks = { t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } as Record<string, unknown> } }
    const { ledger, brain, check, delivered } = setup(tasks)
    ledger.recordSpawn('w1-3', null, 'bp-eml', 'claude', true, 't1')
    await check.turnEnded('w1-3')
    tasks.t1.properties.waiting_on = { who: 'lara', why: 'Send the follow-up?', since: '2026-11-19T09:30:00.000Z', session_id: 'w1-3' }
    await check.turnEnded('w1-3')
    expect(delivered).toHaveLength(1)
    expect(brain.posts).toEqual([])
  })

  it('checks this cockpit\'s own workers in a shared space too', async () => {
    const { ledger, brain, check, delivered } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } }, { space: { shared: true } })
    ledger.recordSpawn('w1-4', null, 'bp-eml', 'claude', true, 't1')
    await check.turnEnded('w1-4')
    expect(delivered).toEqual([`w1-4: ${NEXT}`])
    await check.turnEnded('w1-4')
    expect(brain.posts[0].body.waits).toEqual([expect.objectContaining({ who: 'lara', why: mod.NO_NEXT_STEP })])
  })

  it('never prompts a worker on a closed task', async () => {
    const { ledger, check, delivered } = setup({ t2: { id: 't2', status: 'resolved', properties: {} } })
    ledger.recordSpawn('closed-5', null, 'bp-eml', 'claude', true, 't2')
    await check.turnEnded('closed-5')
    expect(delivered).toEqual([])
  })

  it('counts the user\'s own session on the task as a next step', async () => {
    const { ledger, check, delivered } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } })
    ledger.recordSpawn('own-6', null, 'bp-eml', 'claude', false, 't1')
    ledger.recordSpawn('w1-6', null, 'bp-eml', 'claude', true, 't1')
    await check.turnEnded('w1-6')
    expect(delivered).toEqual([])
  })

  it('puts the check off while the user has the worker open, and runs it on the tick once they left', async () => {
    const { ledger, check, delivered, state } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } }, { watched: true })
    ledger.recordSpawn('w1-7', null, 'bp-eml', 'claude', true, 't1')
    await check.turnEnded('w1-7')
    await check.tick()
    expect(delivered).toEqual([])
    state.watched = false
    await check.tick()
    expect(delivered).toHaveLength(1)
  })

  it('archives a job worker that rescheduled quietly, and keeps one that asks the user', async () => {
    const tasks = { t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous', schedule: { at: '2026-11-20T10:00:00.000Z' } } as Record<string, unknown> } }
    const { ledger, check, delivered, quiet } = setup(tasks)
    ledger.recordSpawn('j1-8', null, 'bp-eml', 'claude', true, 't1')
    ledger.setJobId('j1-8', 'job-1')
    ledger.setAttention('j1-8', { kind: 'done', reason: 'Not answered yet; next check tomorrow 10:00' })
    await check.turnEnded('j1-8')
    expect(quiet).toEqual(['j1-8'])
    expect(delivered).toEqual([])

    ledger.recordSpawn('j2-8', null, 'bp-eml', 'claude', true, 't1')
    ledger.setJobId('j2-8', 'job-1')
    ledger.setAttention('j2-8', { kind: 'question', reason: 'Send the follow-up?' })
    tasks.t1.properties.waiting_on = { who: 'lara', why: 'Send the follow-up?', since: '2026-11-19T09:30:00.000Z', session_id: 'j2-8' }
    await check.turnEnded('j2-8')
    expect(quiet).toEqual(['j1-8'])
  })

  it('archives a routine\'s worker that only waits on someone else: the next run looks after it', async () => {
    const CRONS = { crons: ['0 8 * * *'], time_zone: 'UTC' }
    let run = 0
    const quietOf = async (props: (id: string) => Record<string, unknown>, scheduleFacts?: { needsOk?: boolean; waitingRunDueAt?: string }) => {
      // A session of its own per case: what an earlier one put away is skipped.
      const id = `j3-${++run}`
      const w = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous', ...props(id) } } }, scheduleFacts ? { scheduleFacts } : {})
      w.ledger.recordSpawn(id, null, 'bp-eml', 'claude', true, 't1')
      w.ledger.setJobId(id, 'job-1')
      w.ledger.setAttention(id, { kind: 'done', reason: 'Mail sent' })
      await w.check.turnEnded(id)
      return w.quiet.length === 1
    }
    const own = (id: string, wait: Record<string, unknown> = {}) => ({ id, who: 'Kim', kind: 'outside', why: 'answer', since: '2026-11-19T09:30:00.000Z', session_id: id, ...wait })
    const AT = '2026-11-20T10:00:00.000Z'
    expect(await quietOf((id) => ({ schedule: CRONS, waits: [own(id)] }))).toBe(true)
    // As core keeps it: waiting_on mirrors the wait.
    expect(await quietOf((id) => { const { id: _id, ...flat } = own(id); return { schedule: CRONS, waits: [own(id)], waiting_on: flat } })).toBe(true)
    // A wake-up another session set continues that one, and by_session without a wake-up is none.
    expect(await quietOf((id) => ({ schedule: { ...CRONS, at: AT, by_session: 'other' }, waits: [own(id)] }))).toBe(true)
    expect(await quietOf((id) => ({ schedule: { ...CRONS, by_session: id }, waits: [own(id)] }))).toBe(true)
    // It comes back in this session: its own wake-up, a question to its main task, an ask for the owner, no repeating time.
    expect(await quietOf((id) => ({ schedule: { ...CRONS, at: AT, by_session: id }, waits: [own(id)] }))).toBe(false)
    expect(await quietOf((id) => ({ schedule: CRONS, waits: [own(id, { who: 'main task' })] }))).toBe(false)
    expect(await quietOf((id) => ({ schedule: CRONS, waits: [own(id, { who: 'lara', kind: 'review' })] }))).toBe(false)
    expect(await quietOf((id) => ({ schedule: CRONS, waits: [own(id, { kind: 'review' })] }))).toBe(false)
    expect(await quietOf((id) => ({ schedule: { at: AT }, waits: [own(id)] }))).toBe(false)
    // Repeating times past their end bring no run; only a reminder is ahead.
    expect(await quietOf((id) => ({ schedule: { ...CRONS, ends_at: '2026-11-18T00:00:00.000Z', at: AT, by: 'lara' }, waits: [own(id)] }))).toBe(false)
    // Nor do repeating times that wait for the user's OK, or a run that waits to start when nothing repeats.
    expect(await quietOf((id) => ({ schedule: { ...CRONS, at: AT, by_session: 'other' }, waits: [own(id)] }), { needsOk: true })).toBe(false)
    expect(await quietOf((id) => ({ schedule: { at: AT, by_session: 'other' }, waits: [own(id)] }), { waitingRunDueAt: '2026-11-19T09:45:00.000Z' })).toBe(false)
    // A wait on the owner that another session set keeps it, whatever its kind.
    expect(await quietOf((id) => ({ schedule: CRONS, waits: [own(id), own('other', { who: 'lara' })] }))).toBe(false)
  })

  it('counts a runnable step and not one whose dependency was dropped', async () => {
    const tasks: Record<string, Record<string, unknown>> = {
      p: { id: 'p', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' }, relations: [{ source_id: 's1', target_id: 'p', relation: 'part_of' }] },
      s1: { id: 's1', status: 'planned', properties: { checkpoint: 'after', agent: 'atlas', mode: 'autonomous', depends_on: ['d'] } },
      d: { id: 'd', status: 'invalidated', properties: {} },
    }
    const dropped = setup(tasks)
    dropped.ledger.recordSpawn('w1-9', null, 'bp-eml', 'claude', true, 'p')
    await dropped.check.turnEnded('w1-9')
    expect(dropped.delivered).toHaveLength(1)

    tasks.d = { id: 'd', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } }
    const open = setup(tasks)
    open.ledger.recordSpawn('w2-9', null, 'bp-eml', 'claude', true, 'p')
    await open.check.turnEnded('w2-9')
    expect(open.delivered).toEqual([])

    // A step with its owner is nobody's to start: no trigger.
    tasks.s1 = { id: 's1', status: 'planned', properties: { checkpoint: 'after', depends_on: ['d'] } }
    const withOwner = setup(tasks)
    withOwner.ledger.recordSpawn('w3-9', null, 'bp-eml', 'claude', true, 'p')
    await withOwner.check.turnEnded('w3-9')
    expect(withOwner.delivered).toHaveLength(1)
  })

  const later = (state: { now: Date }, ms: number) => { state.now = new Date(state.now.getTime() + ms) }

  it('checks a worker left open in a pane once its answer stays unseen, not while the user has seen it', async () => {
    const seenOne = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } }, { watched: true })
    seenOne.ledger.recordSpawn('w1-13', null, 'bp-eml', 'claude', true, 't1')
    await seenOne.check.turnEnded('w1-13')
    seenOne.state.seenAt = seenOne.state.now.toISOString()
    later(seenOne.state, mod.UNSEEN_GRACE_MS)
    await seenOne.check.tick()
    expect(seenOne.delivered).toEqual([])

    const unseen = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } }, { watched: true })
    unseen.ledger.recordSpawn('w2-13', null, 'bp-eml', 'claude', true, 't1')
    await unseen.check.turnEnded('w2-13')
    await unseen.check.tick()
    expect(unseen.delivered).toEqual([])
    later(unseen.state, mod.UNSEEN_GRACE_MS)
    await unseen.check.tick()
    expect(unseen.delivered).toEqual([`w2-13: ${NEXT}`])
  })

  it('checks a session by its task: one handed to an agent gets the full check, also when the user started the session', async () => {
    const { ledger, brain, check, delivered } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } })
    ledger.recordSpawn('own-15', null, 'bp-eml', 'claude', false, 't1')
    ledger.setRuntime('own-15', 'sdk')
    await check.turnEnded('own-15')
    expect(delivered).toEqual([`own-15: ${reminder(['next'])}`])
    await check.turnEnded('own-15')
    expect(brain.posts[0].body.waits).toEqual([expect.objectContaining({ id: 'own-15', kind: 'stopped', why: mod.NO_NEXT_STEP })])
  })

  it('sends no reminder when the turn\'s call left a next step: a wait on another member, or a check', async () => {
    const tasks = { t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous', waits: [{ id: 'w1-16', who: 'dominik', kind: 'review', why: 'check the numbers', since: '2026-11-19T09:30:00.000Z', session_id: 'w1-16' }] } } }
    const waited = setup(tasks)
    waited.ledger.recordSpawn('w1-16', null, 'bp-eml', 'claude', true, 't1')
    await waited.check.turnEnded('w1-16', { endedAt: waited.state.now.toISOString() })
    expect(waited.delivered).toEqual([])
    expect(waited.brain.posts).toEqual([])

    // next names the agent itself with a time: the check is the task's wake-up by the time the turn ends.
    const scheduled = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous', schedule: { at: '2026-11-27T10:00:00.000Z' } } } })
    scheduled.ledger.recordSpawn('w2-16', null, 'bp-eml', 'claude', true, 't1')
    await scheduled.check.turnEnded('w2-16', { endedAt: scheduled.state.now.toISOString() })
    expect(scheduled.delivered).toEqual([])
    expect(scheduled.brain.posts).toEqual([])
  })

  it('sends no second reminder to a turn the chat already sent back: the task waits on the user at once', async () => {
    const { ledger, brain, check, delivered, waited, state } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } })
    ledger.recordSpawn('w1-17', null, 'bp-eml', 'claude', true, 't1')
    await check.turnEnded('w1-17', { endedAt: state.now.toISOString(), reminded: true })
    expect(delivered).toEqual([])
    expect(brain.posts[0].body.waits).toEqual([expect.objectContaining({ id: 'w1-17', kind: 'stopped', why: mod.NO_NEXT_STEP })])
    expect(waited).toEqual(['w1-17'])
  })

  it('sends no second reminder to a watched turn the chat sent back, once its pane is closed: one reminder per turn, watched or not', async () => {
    const { ledger, brain, check, delivered, waited, state } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } }, { watched: true })
    ledger.recordSpawn('w1-18', null, 'bp-eml', 'claude', true, 't1')
    ledger.setRuntime('w1-18', 'sdk')
    await check.turnEnded('w1-18', { endedAt: state.now.toISOString(), reminded: true })
    expect(delivered).toEqual([])
    state.watched = false
    await check.tick()
    expect(delivered).toEqual([])
    expect(brain.posts[0].body.waits).toEqual([expect.objectContaining({ id: 'w1-18', kind: 'stopped', why: mod.NO_NEXT_STEP })])
    expect(waited).toEqual(['w1-18'])
  })

  it('puts the task on the user as stopped when a worker stayed silent after its reminder: the chat\'s review flag is no next step', async () => {
    const { ledger, brain, check, delivered, state } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } })
    ledger.recordSpawn('w1-19', null, 'bp-eml', 'claude', true, 't1')
    // What the chat leaves on a worker that said nothing (attentionAfterTurn); the router put no wait on the task for it.
    ledger.setAttention('w1-19', { kind: 'review', reason: null })
    await check.turnEnded('w1-19', { endedAt: state.now.toISOString(), reminded: true })
    expect(delivered).toEqual([])
    expect(brain.posts[0].body.waits).toEqual([expect.objectContaining({ id: 'w1-19', kind: 'stopped', why: mod.NO_NEXT_STEP })])
    expect(ledger.get('w1-19')!.attention).toMatchObject({ kind: 'question', reason: mod.NO_NEXT_STEP })
  })

  it('sends nothing when the task was closed after the turn ended, while the check was put off', async () => {
    const tasks = { t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } }
    const { ledger, brain, check, delivered, state } = setup(tasks, { watched: true })
    ledger.recordSpawn('w1-19', null, 'bp-eml', 'claude', true, 't1')
    await check.turnEnded('w1-19')
    tasks.t1.status = 'invalidated'
    state.watched = false
    await check.tick()
    expect(delivered).toEqual([])
    expect(brain.posts).toEqual([])
  })

  it('tells a chat session to call; an archived session gets nothing', async () => {
    const { ledger, check, delivered } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } })
    ledger.recordSpawn('w1-20', null, 'bp-eml', 'claude', true, 't1')
    ledger.recordSpawn('w2-20', null, 'bp-eml', 'claude', true, 't1')
    ledger.setRuntime('w1-20', 'sdk')
    ledger.archive('w2-20')
    await check.turnEnded('w1-20')
    expect(delivered).toEqual([`w1-20: ${reminder(['next'])}`])
  })

  it('tells a chat session without the end_turn tool just what is missing: no Handoff block any more', async () => {
    const { ledger, check, delivered } = setup({ t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } } }, { tool: false })
    ledger.recordSpawn('w1-21', null, 'bp-eml', 'codex', true, 't1')
    ledger.setRuntime('w1-21', 'sdk')
    await check.turnEnded('w1-21')
    expect(delivered).toEqual([`w1-21: ${NEXT}`])
  })

  it('sends the user\'s own session nothing, however long its answer stays unseen', async () => {
    const { ledger, brain, check, delivered, waited, state } = setup({ t1: { id: 't1', status: 'active', properties: {} } }, { watched: true })
    ledger.recordSpawn('own-10', null, 'bp-eml', 'claude', false, 't1')
    ledger.setRuntime('own-10', 'sdk')
    await check.turnEnded('own-10', { endedAt: state.now.toISOString() })
    later(state, mod.UNSEEN_GRACE_MS * 10)
    state.watched = false
    await check.tick()
    expect(delivered).toEqual([])
    expect(brain.posts).toEqual([])
    expect(waited).toEqual([])
    expect(ledger.get('own-10')!.attention).toBeNull()
  })

  it('leaves a runner\'s worker alone once its task is with its owner: it is the user\'s conversation', async () => {
    const tasks = { t1: { id: 't1', status: 'active', properties: { agent: 'atlas', mode: 'autonomous' } as Record<string, unknown> } }
    const { ledger, brain, check, delivered } = setup(tasks)
    ledger.recordSpawn('w1-30', null, 'bp-eml', 'claude', true, 't1')
    // The owner switched it to with you while the session was open.
    tasks.t1.properties.mode = 'with_you'
    await check.turnEnded('w1-30')
    await check.turnEnded('w1-30')
    expect(delivered).toEqual([])
    expect(brain.posts).toEqual([])
    // Autonomous again: the same session is checked again.
    tasks.t1.properties.mode = 'autonomous'
    await check.turnEnded('w1-30')
    expect(delivered).toEqual([`w1-30: ${NEXT}`])
  })

  it('still checks a worker a session or a job started on a task that is not handed over', async () => {
    const { ledger, check, delivered } = setup({ t1: { id: 't1', status: 'active', properties: {} } })
    ledger.expectParent('w1-31', 'main-31')
    ledger.recordSpawn('w1-31', null, 'bp-eml', 'claude', true, 't1')
    ledger.recordSpawn('w1-32', null, 'bp-eml', 'claude', true, 't1')
    ledger.setJobId('w1-32', 'job-32')
    await check.turnEnded('w1-31')
    expect(delivered).toEqual([`w1-31: ${NEXT}`])
  })
})
