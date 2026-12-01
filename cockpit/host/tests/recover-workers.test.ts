import { describe, expect, it } from 'vitest'
import { giveUpTurn, interruptedWorkers, recoverWorkers, RECOVERY_MESSAGE, type RecoverWorkersDeps } from '../src/application/recover-workers.js'

function setup(workers: Array<{ sessionId: string; retried: boolean }>, outcome: 'resumed' | 'refused' | 'busy' = 'resumed') {
  const sent: string[] = []
  const retried: string[] = []
  const gaveUp: string[] = []
  const deps: RecoverWorkersDeps = {
    interrupted: () => workers,
    markRetried: (id) => { retried.push(id) },
    giveUp: (id) => { gaveUp.push(id) },
    deliver: async (_id, text) => { sent.push(text); return outcome },
    log: () => {},
  }
  return { deps, sent, retried, gaveUp }
}

describe('recoverWorkers', () => {
  it('a worker cut off once gets one message to carry on', async () => {
    const { deps, sent, retried, gaveUp } = setup([{ sessionId: 'w', retried: false }])
    expect(await recoverWorkers(deps)).toBe(1)
    expect(sent).toEqual([RECOVERY_MESSAGE])
    expect(retried).toEqual(['w'])
    expect(gaveUp).toEqual([])
  })

  it('cut off again, it waits for someone instead of looping', async () => {
    const { deps, sent, gaveUp } = setup([{ sessionId: 'w', retried: true }])
    expect(await recoverWorkers(deps)).toBe(0)
    expect(sent).toEqual([])
    expect(gaveUp).toEqual(['w'])
  })

  it.each(['refused', 'busy'] as const)('one that answers %s waits for someone', async (outcome) => {
    const { deps, gaveUp } = setup([{ sessionId: 'w', retried: false }], outcome)
    expect(await recoverWorkers(deps)).toBe(0)
    expect(gaveUp).toEqual(['w'])
  })

  it('each worker waits for room before it is sent on, one after the other', async () => {
    const { deps, sent } = setup([{ sessionId: 'a', retried: false }, { sessionId: 'b', retried: false }])
    const order: string[] = []
    const inner = deps.deliver
    deps.deliver = async (id, text) => { order.push(`deliver ${id}`); return inner(id, text) }
    deps.waitForRoom = async () => { order.push('wait'); return { done: () => { order.push('given back') } } }
    expect(await recoverWorkers(deps)).toBe(2)
    expect(order).toEqual(['wait', 'deliver a', 'given back', 'wait', 'deliver b', 'given back'])
    expect(sent).toHaveLength(2)
  })

  it('a failing delivery does not stop the others', async () => {
    const { deps, gaveUp } = setup([{ sessionId: 'a', retried: false }, { sessionId: 'b', retried: false }])
    let first = true
    deps.deliver = async () => { if (first) { first = false; throw new Error('no') } return 'resumed' }
    expect(await recoverWorkers(deps)).toBe(1)
    expect(gaveUp).toEqual(['a'])
  })
})

describe('interruptedWorkers', () => {
  it('lists the workers cut off mid-turn, not archived ones or finished turns', () => {
    expect(interruptedWorkers([
      { sessionId: 'cut', turnInFlight: { retried: false }, archivedAt: null },
      { sessionId: 'again', turnInFlight: { retried: true }, archivedAt: null },
      { sessionId: 'archived', turnInFlight: { retried: false }, archivedAt: '2026-11-03T00:00:00.000Z' },
      { sessionId: 'done', turnInFlight: null, archivedAt: null },
    ])).toEqual([{ sessionId: 'cut', retried: false }, { sessionId: 'again', retried: true }])
  })
})

it('a turn that does not go on is over, marks its session and is left for the routing as failed', () => {
  const calls: unknown[][] = []
  const note = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]) }
  giveUpTurn({ get: () => undefined, setTurnInFlight: note('inFlight'), setAttention: note('attention'), setUnrouted: note('unrouted') }, 's1', 'failed', 'Cut off.')
  expect(calls).toEqual([['inFlight', 's1', false], ['attention', 's1', { kind: 'failed', reason: 'Cut off.' }], ['unrouted', 's1', { call: { result: 'Cut off.', failed: 'Cut off.' }, ctx: null }]])
})

it('what it said before it was cut off is not replaced, a status alone is', () => {
  const call = { result: 'Half done.', questions: ['Which one?'] }
  for (const [said, written] of [[{ call }, 0], [{ call: null }, 1], [undefined, 1]] as const) {
    let unrouted = 0
    giveUpTurn({ get: () => ({ unrouted: said }) as never, setTurnInFlight: () => {}, setAttention: () => {}, setUnrouted: () => { unrouted += 1 } }, 's1', 'failed', 'Cut off.')
    expect(unrouted).toBe(written)
  }
})
