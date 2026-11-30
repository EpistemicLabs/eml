import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import type { ThreadListener, ThreadMessage } from '@engramprotocol/channel-bridge-sdk'
import { SlackAccount } from '../src/slack-account'
import { slackChannel } from '../src/index'
import { FakeSlack } from './support/fake-slack'

const ROOT = '1764480000.000100'
const reply = (over: Record<string, unknown> = {}) => ({ ts: '1764480001.000100', thread_ts: ROOT, user: 'U_KIM', text: 'Friday works', ...over })

let slack: FakeSlack
let dir: string
let received: ThreadMessage[]
let stops: (() => void)[]

const account = () => new SlackAccount({ accountId: 'slack-1', spaces: ['atlas'], tokensFile: join(dir, 'tokens.json'), apiBase: slack.url, reconnectMs: 10 })
function listen(over: Partial<ThreadListener> = {}): void {
  const handle = account().listen({ onConnected: async () => undefined, onMessage: async (m) => { received.push(m) }, ...over })
  stops.push(() => handle.stop())
}
const connected = () => vi.waitFor(() => expect(slack.connections).toBe(1))
const acked = (id: string) => vi.waitFor(() => expect(slack.acks).toContain(id))
const settled = () => new Promise((resolve) => setTimeout(resolve, 60))

beforeEach(async () => {
  slack = new FakeSlack()
  await slack.start()
  dir = mkdtempSync(join(tmpdir(), 'slack-account-'))
  writeFileSync(join(dir, 'tokens.json'), JSON.stringify({ userToken: 'xoxp-1', appToken: 'xapp-1' }))
  received = []
  stops = []
})
afterEach(async () => {
  for (const stop of stops) stop()
  await slack.stop()
  rmSync(dir, { recursive: true, force: true })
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

describe('the connection', () => {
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
    const handle = account().listen({ onConnected: async () => undefined, onMessage: async () => undefined })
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

  it('brings nothing rather than an answer of an unknown author when that cannot be looked up', async () => {
    slack.replies = [reply()]
    slack.fail('users.info', { status: 503 })
    expect(await account().readThread(thread, ROOT)).toMatchObject({ kind: 'unavailable' })
  })

  it('needs both tokens', async () => {
    writeFileSync(join(dir, 'tokens.json'), JSON.stringify({ userToken: 'xoxb-bot', appToken: 'xapp-1' }))
    expect(await account().readThread(thread, ROOT)).toMatchObject({ kind: 'unavailable', reason: 'access_revoked' })
  })
})

describe('the adapter', () => {
  it('makes an account from an accounts file entry', () => {
    const config = slackChannel.configSchema.parse({ type: 'slack', accountId: 'slack-1', spaces: ['atlas'], tokensFile: '/x' })
    expect(slackChannel.createThreads(config, { accountId: 'slack-1', spaces: ['atlas'] })).toMatchObject({ accountId: 'slack-1', spaces: ['atlas'] })
  })
})
