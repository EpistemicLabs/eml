import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer } from 'http'
import type { Server } from 'http'
import type { AddressInfo } from 'net'
import { mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import type { ThreadAccount, ThreadListener, ThreadMessage } from '@engramprotocol/channel-bridge-sdk'
import { openBridgeDatabase } from '../src/adapters/sqlite/bridge-database'
import { SqliteThreadStore } from '../src/adapters/sqlite/sqlite-thread-store'
import { SqliteChatStore } from '../src/adapters/sqlite/sqlite-chat-store'
import { FsMediaFiles } from '../src/adapters/fs/media-files'
import { CockpitHttpClient } from '../src/adapters/cockpit-http/cockpit-http-client'
import { FixedClock } from '../src/adapters/memory/fixed-clock'
import { createBridgeApi } from '../src/entrypoints/bridge-api'
import type { BridgeApiDeps } from '../src/entrypoints/bridge-api'
import { listenToThreads, runThreadTick } from '../src/entrypoints/thread-loop'

const ROOT = '1764480000.000100'
const thread = { channelId: 'C1', threadTs: ROOT }
const message = (ts: string): ThreadMessage => ({ thread, ts, sender: { kind: 'member', name: 'Kim' }, text: 'SECRET text' })

/** A channel under the test's control: connect and push by hand. */
class ScriptedThreads implements ThreadAccount {
  readonly channel = 'slack' as const
  listener!: ThreadListener
  missed: ThreadMessage[] = []
  broken = false
  constructor(readonly accountId: string, readonly spaces: readonly string[]) {}
  listen(listener: ThreadListener) { this.listener = listener; return { stop() {} } }
  async readThread() { return this.broken ? ({ kind: 'unavailable', reason: 'rate_limited', retryable: true } as const) : ({ kind: 'read', messages: this.missed } as const) }
}

let dir: string
let db: ReturnType<typeof openBridgeDatabase>
let threads: SqliteThreadStore
let accounts: ScriptedThreads[]
let clock: FixedClock
let api: Server
let cockpit: Server
let bridgeUrl: string
let logged: string[]
let woken: { path: string; auth: string; body: Record<string, unknown> }[]
let answer: { status: number; body: unknown }
let tasks: CockpitHttpClient
let closedTasks: string[]
const url = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`
const up = (server: Server) => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const log = (event: string, fields: Record<string, unknown>) => { logged.push(JSON.stringify({ event, ...fields })) }
const deps = () => ({ threads, tasks, clock, threadAccounts: accounts, chats: new SqliteChatStore(db), media: new FsMediaFiles(join(dir, 'media')) })
const options = () => ({ accounts, collectMs: 120_000, log })
const call = async (path: string, body?: unknown, token = 'cockpit') => {
  const response = await fetch(`${bridgeUrl}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: response.status, body: (await response.json()) as Record<string, any> }
}
const linkBody = { space: 'atlas', taskId: 'task-1', sessionId: 'session-1', ...thread, ts: ROOT }

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'thread-api-'))
  db = openBridgeDatabase(join(dir, 'bridge.db'))
  threads = new SqliteThreadStore(db)
  accounts = [new ScriptedThreads('slack-1', ['atlas'])]
  clock = new FixedClock('2026-11-30T10:00:00.000Z')
  logged = []
  woken = []
  closedTasks = []
  answer = { status: 200, body: { outcome: 'delivered' } }
  cockpit = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += String(chunk)
    woken.push({ path: req.url ?? '', auth: req.headers.authorization ?? '', body: JSON.parse(text) as Record<string, unknown> })
    const closed = req.url === '/v1/tasks/closed'
    if (closed) woken.pop()
    res.writeHead(closed ? 200 : answer.status).end(JSON.stringify(closed ? { closed: closedTasks } : answer.body))
  })
  await up(cockpit)
  tasks = new CockpitHttpClient({ url: url(cockpit), spaces: [{ space: 'atlas', token: 'space-token' }] })
  api = createBridgeApi({ threads, threadAccounts: accounts, clock } as unknown as BridgeApiDeps, { toolToken: 'tool', cockpitToken: 'cockpit', log })
  await up(api)
  bridgeUrl = url(api)
})
afterEach(async () => {
  await new Promise((resolve) => api.close(resolve))
  await new Promise((resolve) => cockpit.close(resolve))
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('the thread routes', () => {
  it.each([['/v1/threads/link', linkBody], ['/v1/tasks/task-1/answers/read', {}], ['/v1/tasks/task-1/answers/confirm', { ids: ['a'] }], ['/v1/tasks/task-1/threads', undefined], ['/v1/tasks/task-1/threads/unlink', {}]])('%s takes the cockpit token only', async (path, body) => {
    expect((await call(path, body, 'tool')).status).toBe(401)
    expect((await call(path, body, '')).status).toBe(401)
  })

  it('links a thread and lists it at its task', async () => {
    expect(await call('/v1/threads/link', linkBody)).toEqual({ status: 200, body: { kind: 'linked' } })
    expect((await call('/v1/tasks/task-1/threads')).body.threads).toMatchObject([{ ...thread, taskId: 'task-1', channel: 'slack', address: null }])
  })

  it.each([{ ts: 'x' }, { url: 'javascript:alert(1)' }, { channelId: '../x' }, { threadTs: '' }, { taskId: '' }])('refuses a link with %j', async (over) => {
    expect((await call('/v1/threads/link', { ...linkBody, ...over })).status).toBe(400)
  })

  it('links nothing in a space without an account, or with several', async () => {
    expect((await call('/v1/threads/link', { ...linkBody, space: 'shared' })).body).toMatchObject({ reason: 'no_account' })
    accounts.push(new ScriptedThreads('slack-2', ['atlas']))
    expect((await call('/v1/threads/link', linkBody)).body).toMatchObject({ reason: 'several_accounts' })
    expect(await threads.linksOfTask('task-1')).toEqual([])
  })

  it('unlinks, and says so when there is nothing to unlink', async () => {
    await call('/v1/threads/link', linkBody)
    expect((await call('/v1/tasks/task-1/threads/unlink', { accountId: 'slack-1', ...thread })).body).toEqual({ kind: 'unlinked' })
    expect((await call('/v1/tasks/task-1/threads/unlink', { accountId: 'slack-1', ...thread })).status).toBe(404)
  })
})

describe('from a pushed answer to the agent', () => {
  it('is fetched when missed, pushed when live, woken once, read, confirmed, and never logged', async () => {
    await call('/v1/threads/link', linkBody)
    const [account] = accounts as [ScriptedThreads]
    account.missed = [message('1764480001.000100')]
    listenToThreads(deps(), options())
    await account.listener.onConnected()
    await account.listener.onMessage(message('1764480001.000100'))
    await account.listener.onMessage(message('1764480002.000100'))
    await account.listener.onMessage({ ...message('1764480003.000100'), thread: { channelId: 'C2', threadTs: ROOT } })
    clock.advance(120_000)
    await runThreadTick(deps(), options())
    await runThreadTick(deps(), options())
    expect(woken).toHaveLength(1)
    expect(woken[0]).toMatchObject({ path: '/v1/tasks/task-1/wake', auth: 'Bearer space-token', body: { sessionId: 'session-1' } })
    const read = await call('/v1/tasks/task-1/answers/read', {})
    expect(read.body.answers.map((a: ThreadMessage) => a.ts)).toEqual(['1764480001.000100', '1764480002.000100'])
    const ids = read.body.answers.map((a: { id: string }) => a.id)
    expect((await call('/v1/tasks/task-2/answers/confirm', { ids })).body).toEqual({ kind: 'confirmed' })
    expect((await call('/v1/tasks/task-1/answers/read', {})).body.answers).toHaveLength(2)
    expect((await call('/v1/tasks/task-1/answers/confirm', {})).status).toBe(400)
    await call('/v1/tasks/task-1/answers/confirm', { ids })
    expect((await call('/v1/tasks/task-1/answers/read', {})).body.answers).toEqual([])
    expect(logged.join()).not.toMatch(/SECRET|Kim/)
  })

  it('waits for the messages of linked threads only, where the account is on', async () => {
    await call('/v1/threads/link', linkBody)
    const [account] = accounts as [ScriptedThreads]
    listenToThreads(deps(), options())
    expect(await account.listener.wants(thread)).toBe(true)
    expect(await account.listener.wants({ channelId: 'C2', threadTs: ROOT })).toBe(false)
    const off = new ScriptedThreads('slack-1', ['other'])
    listenToThreads(deps(), { ...options(), accounts: [off] })
    expect(await off.listener.wants(thread)).toBe(false)
  })

  it('a connection on which a thread could not be read counts as failed', async () => {
    await call('/v1/threads/link', linkBody)
    const [account] = accounts as [ScriptedThreads]
    account.broken = true
    listenToThreads(deps(), options())
    await expect(account.listener.onConnected()).rejects.toThrow()
  })

  it.each([[503, {}, 'pending'], [200, { odd: 1 }, 'pending'], [401, {}, 'pending'], [404, {}, 'pending'], [200, { outcome: 'closed' }, 'dead'], [200, { outcome: 'refused' }, 'dead']])('a cockpit that answers %s %j leaves it %s', async (status, body, where) => {
    await call('/v1/threads/link', linkBody)
    listenToThreads(deps(), options())
    await (accounts[0] as ScriptedThreads).listener.onMessage(message('1764480001.000100'))
    answer = { status, body }
    clock.advance(120_000)
    await runThreadTick(deps(), options())
    expect((await threads.pending()).length).toBe(where === 'pending' ? 1 : 0)
  })

  it('the text goes 30 days after the task closed', async () => {
    await call('/v1/threads/link', linkBody)
    listenToThreads(deps(), options())
    await (accounts[0] as ScriptedThreads).listener.onMessage(message('1764480001.000100'))
    closedTasks = ['task-1']
    await runThreadTick(deps(), options())
    clock.advance(29 * 86_400_000)
    await runThreadTick(deps(), options())
    expect(await threads.unread('task-1')).toHaveLength(1)
    clock.advance(2 * 86_400_000)
    await runThreadTick(deps(), options())
    expect(await threads.unread('task-1')).toEqual([])
    expect(await threads.linksOfTask('task-1')).toEqual([])
  })
})
