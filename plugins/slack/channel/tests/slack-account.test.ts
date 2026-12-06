import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadListener, ThreadMessage } from '@engramprotocol/channel-bridge-sdk'
import { memoryAccountState } from '@engramprotocol/channel-bridge-sdk/testing'
import { SlackAccount } from '../src/slack-account'
import type { SlackAccountOptions } from '../src/slack-account'
import { slackChannel } from '../src/index'
import { senderKind } from '../src/slack-mapping'
import { FakeSlack } from './support/fake-slack'

const ROOT = '1764480000.000100'
const reply = (over: Record<string, unknown> = {}) => ({ ts: '1764480001.000100', thread_ts: ROOT, user: 'U_KIM', text: 'Friday works', ...over })

let slack: FakeSlack
let received: ThreadMessage[]
let stops: (() => void)[]
let slept: number[]

const account = (over: Partial<SlackAccountOptions> = {}) => new SlackAccount({ accountId: 'slack-1', spaces: ['atlas'], userToken: 'xoxp-1', appToken: 'xapp-1', apiBase: slack.url, reconnectMs: 10, sleep: async (ms) => { slept.push(ms) }, ...over })
function listen(over: Partial<ThreadListener> = {}, options: Partial<SlackAccountOptions> = {}): void {
  const handle = account(options).listen({ onConnected: async () => undefined, wants: async () => true, onMessage: async (m) => { received.push(m) }, ...over })
  stops.push(() => handle.stop())
}
const connected = () => vi.waitFor(() => expect(slack.connections).toBe(1))
const acked = (id: string) => vi.waitFor(() => expect(slack.acks).toContain(id))
const settled = () => new Promise((resolve) => setTimeout(resolve, 60))

beforeEach(async () => {
  slack = new FakeSlack()
  await slack.start()
  received = []
  stops = []
  slept = []
})
afterEach(async () => {
  for (const stop of stops) stop()
  await slack.stop()
})

describe('a pushed message', () => {
  it('in a thread is handed over with its thread and author, then acknowledged', async () => {
    listen()
    await connected()
    await acked(slack.push(reply()))
    expect(received).toEqual([{ thread: { channelId: 'C1', threadTs: ROOT }, ts: '1764480001.000100', sender: { kind: 'member', name: 'Kim Lee' }, text: 'Friday works' }])
  })

  it.each([
    ['outside a thread', { thread_ts: undefined }],
    ['that starts the thread', { ts: ROOT }],
    ['of another type', { type: 'reaction_added' }],
    ['that was deleted', { subtype: 'message_deleted' }],
  ])('%s is acknowledged and not handed over', async (_what, over) => {
    listen()
    await connected()
    await acked(slack.push(reply(over)))
    expect(received).toEqual([])
  })

  // An edit names its author only inside `message`: read as a new message it would be of an unknown sender.
  it('that is an edit is not handed over', async () => {
    listen()
    await connected()
    await acked(slack.push({ subtype: 'message_changed', ts: '1764480009.000100', message: reply({ text: 'changed', edited: { ts: '1' } }), previous_message: reply() }))
    await acked(slack.push({ subtype: 'message_changed', ...reply({ text: 'changed', user: undefined }) }))
    expect(received).toEqual([])
  })

  it.each([['U_ME', 'self'], ['U_KIM', 'member'], ['U_GUEST', 'guest'], ['U_EXT', 'external'], ['U_BOT', 'bot']])('of %s is of a %s', async (user, kind) => {
    listen()
    await connected()
    await acked(slack.push(reply({ user })))
    expect(received.map((m) => m.sender.kind)).toEqual([kind])
  })

  it('of a bot without a user is of a bot', async () => {
    listen()
    await connected()
    await acked(slack.push(reply({ user: undefined, bot_id: 'B1', subtype: 'bot_message' })))
    expect(received.map((m) => m.sender.kind)).toEqual(['bot'])
  })

  it('names its files by name and link', async () => {
    listen()
    await connected()
    await acked(slack.push(reply({ subtype: 'file_share', files: [{ name: 'plan.pdf', permalink: 'https://files.example/1' }] })))
    expect(received[0]?.text).toBe('Friday works\n[file: plan.pdf https://files.example/1]')
  })

  it('that could not be stored is not acknowledged, so Slack sends it again', async () => {
    listen({ onMessage: async () => { throw new Error('disk full') } })
    await connected()
    const id = slack.push(reply())
    await settled()
    expect(slack.acks).not.toContain(id)
  })

  it('whose author cannot be looked up now is not acknowledged and not taken for a stranger', async () => {
    slack.fail('users.info', { status: 429 })
    listen()
    await connected()
    const id = slack.push(reply())
    await settled()
    expect(slack.acks).not.toContain(id)
    expect(received).toEqual([])
    slack.fail('users.info', null)
    await acked(slack.push(reply()))
    expect(received.map((m) => m.sender.kind)).toEqual(['member'])
  })

  it('waits until what was missed is fetched', async () => {
    let finish = () => undefined as void
    listen({ onConnected: () => new Promise<void>((resolve) => { finish = resolve }) })
    await connected()
    const id = slack.push(reply())
    await settled()
    expect(received).toEqual([])
    finish()
    await acked(id)
    expect(received).toHaveLength(1)
  })
})

describe('messages that must not get lost or in the way', () => {
  it('of a thread nobody waits for are acknowledged without looking their author up', async () => {
    listen({ wants: async () => false })
    await connected()
    await acked(slack.push(reply({ user: 'U_NEW' })))
    expect(received).toEqual([])
    expect(slack.calls.some((c) => c.method === 'users.info')).toBe(false)
  })

  it('of an author who does not exist for this workspace are of an unknown one, asked for once', async () => {
    listen()
    await connected()
    await acked(slack.push(reply({ user: 'U_GONE' })))
    await acked(slack.push(reply({ user: 'U_GONE', ts: '1764480002.000100' })))
    expect(received.map((m) => m.sender.kind)).toEqual(['unknown', 'unknown'])
    expect(slack.calls.filter((c) => c.method === 'users.info')).toHaveLength(1)
  })

  it('are handed over one after the other', async () => {
    const order: string[] = []
    listen({ onMessage: async (m) => { order.push(`start ${m.ts}`); await new Promise((r) => setTimeout(r, 20)); order.push(`end ${m.ts}`) } })
    await connected()
    slack.push(reply({ ts: '1764480001.000100' }))
    await acked(slack.push(reply({ ts: '1764480002.000100' })))
    expect(order).toEqual(['start 1764480001.000100', 'end 1764480001.000100', 'start 1764480002.000100', 'end 1764480002.000100'])
  })

  it('after one that failed wait for the next connection\'s catch-up', async () => {
    let connects = 0
    let fail = true
    listen({ onConnected: async () => { connects += 1 }, onMessage: async (m) => { if (fail) { fail = false; throw new Error('disk full') } received.push(m) } })
    await vi.waitFor(() => expect(connects).toBe(1))
    slack.push(reply({ ts: '1764480001.000100' }))
    slack.push(reply({ ts: '1764480002.000100' }))
    await vi.waitFor(() => expect(connects).toBe(2))
    expect(received).toEqual([])
    expect(slack.acks).toEqual([])
  })
})

describe('the connection', () => {
  it('whose handshake fails is tried again', async () => {
    slack.refuseSockets = true
    listen()
    await vi.waitFor(() => expect(slack.calls.filter((c) => c.method === 'apps.connections.open').length).toBeGreaterThan(2))
    slack.refuseSockets = false
    await connected()
  })

  it('that is dead is replaced without waiting for its end', async () => {
    slack.deaf = true
    let connects = 0
    listen({ onConnected: async () => { connects += 1 } }, { renewMs: 30 })
    await vi.waitFor(() => expect(connects).toBeGreaterThan(1))
  })

  it('that never says hello is opened again', async () => {
    slack.silent = true
    listen({}, { helloMs: 30 })
    await connected()
    slack.silent = false
    await vi.waitFor(() => expect(slack.calls.filter((c) => c.method === 'apps.connections.open').length).toBeGreaterThan(1))
  })

  it('is renewed after a while, so that a broken one that looks open is caught up', async () => {
    let connects = 0
    listen({ onConnected: async () => { connects += 1 } }, { renewMs: 30 })
    await vi.waitFor(() => expect(connects).toBeGreaterThan(1))
  })

  it('opens with the app token, and nothing else is called with it', async () => {
    listen()
    await connected()
    await acked(slack.push(reply()))
    expect(slack.calls.filter((c) => c.token === 'xapp-1').map((c) => c.method)).toEqual(['apps.connections.open'])
  })

  it('is opened again when Slack refreshes it, and what was missed is fetched again', async () => {
    let times = 0
    listen({ onConnected: async () => { times += 1 } })
    await vi.waitFor(() => expect(times).toBe(1))
    slack.refresh()
    await vi.waitFor(() => expect(times).toBe(2))
    expect(slack.connections).toBe(1)
  })

  it('is tried again while Slack cannot be reached', async () => {
    slack.fail('apps.connections.open', { status: 503 })
    listen()
    await settled()
    slack.fail('apps.connections.open', null)
    await connected()
  })

  it('that could not be caught up is opened again, so nothing missed is skipped', async () => {
    let times = 0
    listen({ onConnected: async () => { times += 1; if (times === 1) throw new Error('rate limited') } })
    await vi.waitFor(() => expect(times).toBe(2))
  })

  it('that cannot be caught up again and again is opened less and less often', async () => {
    const times: number[] = []
    listen({ onConnected: async () => { times.push(Date.now()); throw new Error('rate limited') } })
    await vi.waitFor(() => expect(times.length).toBeGreaterThanOrEqual(5), { timeout: 5_000 })
    const gaps = times.slice(1).map((at, i) => at - (times[i] ?? 0))
    expect(gaps[3] ?? 0).toBeGreaterThan(60)
  })

  it('stays closed once stopped', async () => {
    const handle = account().listen({ onConnected: async () => undefined, wants: async () => true, onMessage: async () => undefined })
    await connected()
    handle.stop()
    await vi.waitFor(() => expect(slack.connections).toBe(0))
    await settled()
    expect(slack.connections).toBe(0)
  })
})

describe('reading a thread', () => {
  const thread = { channelId: 'C1', threadTs: ROOT }

  it('brings the answers after the given one, oldest first, over every page and without the first message', async () => {
    slack.replies = [3, 1, 2].map((n) => reply({ ts: `176448000${n}.000100`, text: `answer ${n}` }))
    slack.pageSize = 1
    const read = await account().readThread(thread, '1764480001.000100')
    expect(read.kind === 'read' && read.messages.map((m) => m.text)).toEqual(['answer 2', 'answer 3'])
  })

  it.each([
    [{ status: 429 }, { kind: 'unavailable', reason: 'rate_limited', retryable: true }],
    [{ status: 503 }, { kind: 'unavailable', reason: 'unreachable', retryable: true }],
    [{ error: 'token_revoked' }, { kind: 'unavailable', reason: 'access_revoked', retryable: false }],
  ])('says why it cannot: %j', async (how, expected) => {
    slack.fail('conversations.replies', how)
    expect(await account().readThread(thread, ROOT)).toEqual(expected)
  })

  it.each(['internal_error', 'fatal_error', 'service_unavailable', 'request_timeout'])('may work later when Slack says %s, also about the author', async (error) => {
    slack.replies = [reply()]
    for (const method of ['users.info', 'conversations.replies']) {
      slack.fail(method, { error })
      expect(await account().readThread(thread, ROOT)).toEqual({ kind: 'unavailable', reason: 'unreachable', retryable: true })
    }
  })

  it('may work later when what came back is no answer of Slack', async () => {
    slack.fail('conversations.replies', { garbage: true })
    expect(await account().readThread(thread, ROOT)).toMatchObject({ reason: 'unreachable', retryable: true })
  })

  it('does not work later when Slack refuses the request itself', async () => {
    slack.fail('conversations.replies', { error: 'invalid_arguments' })
    expect(await account().readThread(thread, ROOT)).toEqual({ kind: 'unavailable', reason: 'bad_answer', retryable: false })
  })

  it.each(['channel_not_found', 'thread_not_found', 'not_in_channel'])('is gone for good when Slack says %s', async (error) => {
    slack.fail('conversations.replies', { error })
    expect(await account().readThread(thread, ROOT)).toEqual({ kind: 'gone' })
  })

  it('skips a message it cannot read, and takes empty fields for none', async () => {
    slack.replies = [{ ts: 5 }, reply({ text: null, files: null }), reply({ ts: '1764480002.000100' })]
    const read = await account().readThread(thread, ROOT)
    expect(read.kind === 'read' && read.messages.map((m) => m.text)).toEqual(['', 'Friday works'])
  })

  it('asks again who someone is after a while: a member may have become a guest', async () => {
    slack.replies = [reply()]
    const a = account({ senderMemoryMs: -1 })
    await a.readThread(thread, ROOT)
    slack.users.U_KIM = { id: 'U_KIM', team_id: 'T1', is_restricted: true }
    const read = await a.readThread(thread, ROOT)
    expect(read.kind === 'read' && read.messages[0]?.sender.kind).toBe('guest')
  })

  it('waits a minute at most', async () => {
    slack.fail('conversations.replies', { status: 429, retryAfter: 600 })
    await account().readThread(thread, ROOT)
    expect(slept[0]).toBe(60_000)
  })

  it('waits as long as Slack asks for, and not forever', async () => {
    slack.fail('conversations.replies', { status: 429, retryAfter: 7 })
    expect(await account().readThread(thread, ROOT)).toMatchObject({ reason: 'rate_limited' })
    expect(slept).toEqual([7_000, 7_000, 7_000])
  })

  it('an unknown author does not stop it', async () => {
    slack.replies = [reply({ user: 'U_GONE' }), reply({ ts: '1764480002.000100' })]
    const read = await account().readThread(thread, ROOT)
    expect(read.kind === 'read' && read.messages.map((m) => m.sender.kind)).toEqual(['unknown', 'member'])
  })

  it('brings nothing rather than an answer of an unknown author when that cannot be looked up', async () => {
    slack.replies = [reply()]
    slack.fail('users.info', { status: 503 })
    expect(await account().readThread(thread, ROOT)).toMatchObject({ kind: 'unavailable' })
  })
})

describe('senderKind', () => {
  it.each([
    [{ id: 'U', team_id: 'T1', is_stranger: true }, 'external'], [{ id: 'U', team_id: 'T2' }, 'external'], [{ id: 'U', team_id: 'T2', is_bot: true }, 'external'],
    [{ id: 'U', team_id: 'T1', is_restricted: true }, 'guest'], [{ id: 'U', team_id: 'T1', is_ultra_restricted: true }, 'guest'],
    [{ id: 'U' }, 'unknown'], [{ id: 'U', team_id: 'T1' }, 'member'], [{ id: 'U_ME', team_id: 'T1' }, 'self'],
  ])('%j is %s', (user, kind) => {
    expect(senderKind(user, { userId: 'U_ME', teamId: 'T1' })).toBe(kind)
  })
})

describe('the adapter', () => {
  it('makes an account from an accounts file entry', () => {
    const config = slackChannel.configSchema.parse({ type: 'slack', accountId: 'slack-1', spaces: ['atlas'], userToken: 'xoxp-1', appToken: 'xapp-1' })
    expect(slackChannel.createThreads(config, { accountId: 'slack-1', spaces: ['atlas'], state: memoryAccountState() })).toMatchObject({ channel: 'slack', accountId: 'slack-1', spaces: ['atlas'] })
  })

  it.each([{ userToken: 'xoxb-bot', appToken: 'xapp-1' }, { userToken: 'xoxp-1', appToken: 'xoxp-1' }, { userToken: 'xoxp-1' }])('refuses %j', (tokens) => {
    expect(slackChannel.configSchema.safeParse({ type: 'slack', ...tokens }).success).toBe(false)
  })
})
