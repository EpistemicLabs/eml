import { sendMessageAnswer, wasDelivered } from '../src/domain/session-tools.js'
import { describe, expect, it } from 'vitest'
import { deliverMessage, type DeliverMessageDeps, type MessageRequest } from '../src/application/deliver-message.js'
import { requestMessage } from '../src/spawn-api.js'

function setup(patch: Partial<DeliverMessageDeps> = {}) {
  const sent: string[] = []
  const deps: DeliverMessageDeps = {
    find: () => ({ sessionId: 's1', wakeable: false }),
    canReceive: () => true,
    terminalRuns: () => false,
    chatRuns: () => false,
    sameReach: () => true,
    deliver: async (_id, text) => { sent.push(text); return 'resumed' },
    place: () => null, keep: () => {},
    ...patch,
  }
  return { deps, sent }
}

const request: MessageRequest = { target: 's1', text: 'hello', origin: 'notice', from: null, caller: 'session' }

describe('deliverMessage', () => {
  it('passes on that the text is the cockpit\'s reminder of a stop, and that it answers nothing', async () => {
    const got: unknown[] = []
    const { deps } = setup({ deliver: async (_id, _text, opts) => { got.push(opts); return 'delivered' } })
    await deliverMessage(deps, { ...request, reminder: true })
    await deliverMessage(deps, request)
    await deliverMessage(deps, { ...request, keepAsk: true })
    await deliverMessage(deps, { ...request, reminder: true, keepAsk: true })
    expect(got).toEqual([{ origin: 'notice', reminder: true }, { origin: 'notice' }, { origin: 'notice', keepAsk: true }, { origin: 'notice', reminder: true, keepAsk: true }])
  })

  it('hands the message on and reports what came of it', async () => {
    const { deps, sent } = setup()
    expect(await deliverMessage(deps, request)).toBe('resumed')
    expect(sent).toEqual(['hello'])
  })

  it('says who it is from', async () => {
    const { deps, sent } = setup()
    await deliverMessage(deps, { ...request, from: 'eml-1234' })
    expect(sent[0]).toBe('[Message from eml-1234, another session, not your user. To answer, use SendMessage to eml-1234.]\n\nhello')
    const wakeable = setup({ find: () => ({ sessionId: 's1', wakeable: true }) })
    await deliverMessage(wakeable.deps, { ...request, from: 'bridge', caller: 'outside' })
    expect(wakeable.sent[0]).toBe('[Message from bridge]\n\nhello')
  })

  it('says that a reply does not reach a sender that cannot be messaged back, instead of how to reply', async () => {
    const { deps, sent } = setup()
    await deliverMessage(deps, { ...request, from: 'eml-1234', noReply: true })
    expect(sent[0]).toBe('[Message from eml-1234, another session, not your user. A reply does not reach eml-1234: put your answer into the task, or tell your user.]\n\nhello')
    // Only a session's message says how to answer at all, and one without a sender says nothing.
    const wakeable = setup({ find: () => ({ sessionId: 's1', wakeable: true }) })
    await deliverMessage(wakeable.deps, { ...request, from: 'bridge', caller: 'outside', noReply: true })
    await deliverMessage(wakeable.deps, { ...request, noReply: true })
    expect(wakeable.sent).toEqual(['[Message from bridge]\n\nhello', 'hello'])
  })

  it('an unknown session is unknown', async () => {
    expect(await deliverMessage(setup({ find: () => null }).deps, request)).toBe('unknown')
  })

  it('an outside service only reaches wakeable sessions', async () => {
    expect(await deliverMessage(setup().deps, { ...request, caller: 'outside' })).toBe('refused')
    const wakeable = setup({ find: () => ({ sessionId: 's1', wakeable: true }) })
    expect(await deliverMessage(wakeable.deps, { ...request, caller: 'outside' })).toBe('resumed')
  })

  it('a session in a terminal is busy, and gets nothing', async () => {
    const { deps, sent } = setup({ terminalRuns: () => true })
    expect(await deliverMessage(deps, request)).toBe('busy')
    expect(sent).toEqual([])
  })

  it('a session that cannot be handed a message where it ran is refused, running or stopped, and gets nothing', async () => {
    // A Codex session that ran in a terminal: never typed into, and not moved to the chat for a message.
    for (const patch of [{}, { terminalRuns: () => true }, { chatRuns: () => true }]) {
      const { deps, sent } = setup({ canReceive: () => false, ...patch })
      expect(await deliverMessage(deps, request)).toBe('refused')
      expect(sent).toEqual([])
    }
  })

  it('says to answer with the tool the receiving session has', async () => {
    const { deps, sent } = setup({ replyTool: () => 'mcp__cockpit__send_message' })
    await deliverMessage(deps, { ...request, from: 'eml-1234' })
    expect(sent[0]).toBe('[Message from eml-1234, another session, not your user. To answer, use mcp__cockpit__send_message to eml-1234.]\n\nhello')
  })

  describe('only if stopped (the SendMessage hook)', () => {
    const stoppedOnly = { ...request, onlyIfStoppedFor: 's2' }

    it('a stopped session gets it', async () => {
      const { deps, sent } = setup()
      expect(await deliverMessage(deps, stoppedOnly)).toBe('resumed')
      expect(sent).toEqual(['hello'])
    })

    it('a running session, chat or terminal, gets nothing from here', async () => {
      for (const running of [{ chatRuns: () => true }, { terminalRuns: () => true }]) {
        const { deps, sent } = setup(running)
        expect(await deliverMessage(deps, stoppedOnly)).toBe('running')
        expect(sent).toEqual([])
      }
    })

    it('a session SendMessage could not reach while running counts as unknown and stays asleep', async () => {
      const reach: Array<[string, string]> = []
      const { deps, sent } = setup({ sameReach: (from, to) => { reach.push([from, to]); return false } })
      expect(await deliverMessage(deps, stoppedOnly)).toBe('unknown')
      expect(reach).toEqual([['s2', 's1']])
      expect(sent).toEqual([])
    })

    it('without the hook the reach does not matter', async () => {
      expect(await deliverMessage(setup({ sameReach: () => false }).deps, request)).toBe('resumed')
    })
  })
})

describe('requestMessage', () => {
  it('passes on only-if-stopped, and a running session is a conflict', async () => {
    const seen: MessageRequest[] = []
    const deliver = async (message: MessageRequest) => { seen.push(message); return 'running' as const }
    const answer = await requestMessage({ deliver }, 'session', 'eml-1', { text: 'hello', from: 'eml-2', onlyIfStoppedFor: 's2' })
    expect(answer).toEqual({ status: 409, payload: { outcome: 'running' } })
    expect(seen).toEqual([{ target: 'eml-1', text: 'hello', origin: 'session', from: 'eml-2', caller: 'session', line: 'keep', onlyIfStoppedFor: 's2' }])
    await requestMessage({ deliver }, 'session', 'eml-1', { text: 'hello' })
    expect(seen[1]).not.toHaveProperty('onlyIfStoppedFor')
  })
})

it('a kept message is answered as taken (202), so nobody sends it again', async () => {
  expect(await requestMessage({ deliver: async () => 'waits' }, 'session', 'eml-1', { text: 'hello' })).toEqual({ status: 202, payload: { outcome: 'waits' } })
  expect(wasDelivered('waits')).toBe(true)
  expect(sendMessageAnswer('waits', 'eml-1')).toContain('Kept, do not send it again')
})

describe('a message and the waiting line', () => {
  const gate = (patch: { running?: boolean; place?: boolean; fails?: boolean; busy?: boolean } = {}) => {
    const log: string[] = []
    const deps = {
      find: () => ({ sessionId: 's1', wakeable: true }), canReceive: () => true, terminalRuns: () => false,
      chatRuns: () => patch.running === true, sameReach: () => true,
      deliver: async () => { log.push('delivered'); if (patch.fails) throw new Error('no'); if (patch.busy) return 'busy' as const; return patch.running ? 'delivered' as const : 'resumed' as const },
      place: (_id: string, how: string) => { log.push(`asked ${how}`); return patch.place ? { done: (ran?: boolean) => { log.push(`done ${ran}`) } } : null },
      keep: () => { log.push('kept') },
    }
    return { log, send: (line?: 'keep' | 'retry') => deliverMessage(deps, { target: 's1', text: 'hi', origin: 'session', from: null, caller: 'session', ...(line ? { line } : {}) }) }
  }

  it('a running session gets it at once, without a place', async () => {
    const { log, send } = gate({ running: true })
    expect(await send('keep')).toBe('delivered')
    expect(log).toEqual(['delivered'])
  })

  it('the user\'s own message passes the line', async () => {
    const { log, send } = gate()
    expect(await send()).toBe('resumed')
    expect(log).toEqual(['delivered'])
  })

  it('without a place it is kept, or the sender tries again', async () => {
    const keep = gate()
    expect(await keep.send('keep')).toBe('waits')
    expect(keep.log).toEqual(['asked keep', 'kept'])
    const retry = gate()
    expect(await retry.send('retry')).toBe('busy')
    expect(retry.log).toEqual(['asked retry'])
  })

  it('the place is given back once the session has it, also when that fails', async () => {
    const good = gate({ place: true })
    expect(await good.send('keep')).toBe('resumed')
    expect(good.log).toEqual(['asked keep', 'delivered', 'done true'])
    const busy = gate({ place: true, busy: true })
    expect(await busy.send('keep')).toBe('busy')
    expect(busy.log.at(-1)).toBe('done false')
    const bad = gate({ place: true, fails: true })
    await expect(bad.send('keep')).rejects.toThrow('no')
    expect(bad.log.at(-1)).toBe('done false')
  })
})
