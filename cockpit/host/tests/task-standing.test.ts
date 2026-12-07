import { describe, expect, it } from 'vitest'
import type { JobFacts } from '../src/application/next-step.js'
import { createTaskStanding } from '../src/application/task-standing.js'

const NOW = new Date('2026-11-19T10:00:00.000Z')

type Entry = { taskId: string | null; spaceId: string | null; leadOf?: string; worker?: boolean; archivedAt?: string | null }

function setup(entries: Record<string, Entry>, tasks: Record<string, Record<string, unknown> | Error>, opts: { jobs?: JobFacts[]; steps?: { open: number; covered: boolean } | null; brain?: boolean; working?: string[] } = {}) {
  const reads: string[] = []
  const standing = createTaskStanding({
    ledger: {
      get: (id: string) => entries[id],
      list: () => Object.entries(entries).map(([sessionId, e]) => ({ sessionId, worker: false, archivedAt: null, ...e })),
    } as never,
    working: (id) => (opts.working ?? []).includes(id),
    spaces: { resolve: () => ({}) as never },
    brain: () => (opts.brain === false ? null : {
      get: async (path: string) => {
        const id = decodeURIComponent(path.replace('/engram/', ''))
        reads.push(id)
        const task = tasks[id]
        if (!task || task instanceof Error) throw task ?? new Error('404')
        return task
      },
    } as never),
    jobsOf: () => opts.jobs ?? [],
    stepsOf: () => opts.steps ?? null,
    now: () => NOW,
  })
  return { standing, reads }
}

const task = (properties: Record<string, unknown> = {}, status = 'active') => ({ t1: { id: 't1', status, properties: { delegate: 'atlas', ...properties } } })
const on = { s1: { taskId: 't1', spaceId: null } }

describe('task standing', () => {
  it('reads an open task that nobody is waited on and nothing brings back', async () => {
    const { standing, reads } = setup(on, task())
    expect(await standing.of('s1')).toEqual({ open: true, waits: 0, nextRun: false, otherSession: false })
    expect(reads).toEqual(['t1'])
  })

  it('says nothing for a session without a task, a lead session, or a task it cannot read', async () => {
    expect(await setup({ s1: { taskId: null, spaceId: null } }, task()).standing.of('s1')).toBeNull()
    expect(await setup({}, task()).standing.of('s1')).toBeNull()
    expect(await setup({ s1: { taskId: 't1', spaceId: null, leadOf: 'p1' } }, task()).standing.of('s1')).toBeNull()
    expect(await setup(on, { t1: new Error('brain down') }).standing.of('s1')).toBeNull()
    expect(await setup(on, {}).standing.of('s1')).toBeNull()
    expect(await setup(on, task(), { brain: false }).standing.of('s1')).toBeNull()
  })

  it('reads a closed task as closed', async () => {
    expect(await setup(on, task({}, 'resolved')).standing.of('s1')).toMatchObject({ open: false })
    expect(await setup(on, task({}, 'planned')).standing.of('s1')).toMatchObject({ open: true })
  })

  it('counts the task\'s waits, on anyone', async () => {
    const waits = [
      { id: 'a', who: 'lara', kind: 'question', why: 'Go?', since: '2026-11-18T09:00:00.000Z', session_id: 'a' },
      { id: 'b', who: 'Acme', kind: 'outside', why: 'answer', since: '2026-11-19T09:00:00.000Z', session_id: 'b' },
    ]
    expect(await setup(on, task({ waits })).standing.of('s1')).toMatchObject({ waits: 2 })
    expect(await setup(on, task({ waiting_on: { who: 'lara', why: 'Go?', since: '2026-11-18T09:00:00.000Z' } })).standing.of('s1')).toMatchObject({ waits: 1 })
  })

  it('takes a wake-up ahead or a repeating time as a next run, not a paused one', async () => {
    expect(await setup(on, task({ schedule: { at: '2026-11-19T12:00:00.000Z' } })).standing.of('s1')).toMatchObject({ nextRun: true })
    expect(await setup(on, task({ schedule: { crons: ['0 8 * * *'], time_zone: 'UTC' } })).standing.of('s1')).toMatchObject({ nextRun: true })
    expect(await setup(on, task({ schedule: { crons: ['0 8 * * *'], time_zone: 'UTC', paused: true } })).standing.of('s1')).toMatchObject({ nextRun: false })
  })

  it('takes what this cockpit\'s record of the task brings back as a next run, as the next-step check does', async () => {
    const job = (patch: Partial<JobFacts>): JobFacts => ({ held: false, channel: false, runWaiting: false, ...patch })
    expect(await setup(on, task(), { jobs: [job({ channel: true })] }).standing.of('s1')).toMatchObject({ nextRun: true })
    expect(await setup(on, task(), { jobs: [job({ runWaiting: true })] }).standing.of('s1')).toMatchObject({ nextRun: true })
    expect(await setup(on, task(), { jobs: [job({ channel: true, held: true })] }).standing.of('s1')).toMatchObject({ nextRun: false })
  })

  it('carries the task\'s open steps and their cover as the board read them', async () => {
    expect(await setup(on, task(), { steps: { open: 2, covered: true } }).standing.of('s1')).toEqual({ open: true, waits: 0, nextRun: false, otherSession: false, steps: { open: 2, covered: true } })
    expect(await setup(on, task(), { steps: null }).standing.of('s1')).not.toHaveProperty('steps')
  })

  it('counts another session on the task as the next-step check does: working, or the user\'s own', async () => {
    const other = (patch: Partial<Entry>, working: string[] = []) => setup({ ...on, s2: { taskId: 't1', spaceId: null, worker: true, ...patch } }, task(), { working }).standing.of('s1')
    expect(await other({}, ['s2'])).toMatchObject({ otherSession: true })
    expect(await other({ worker: false })).toMatchObject({ otherSession: true })
    expect(await other({})).toMatchObject({ otherSession: false })
    expect(await other({ archivedAt: '2026-11-19T09:00:00.000Z' }, ['s2'])).toMatchObject({ otherSession: false })
    expect(await other({ taskId: 't2' }, ['s2'])).toMatchObject({ otherSession: false })
    // The session itself is no other session, working or not.
    expect(await setup(on, task(), { working: ['s1'] }).standing.of('s1')).toMatchObject({ otherSession: false })
  })
})
