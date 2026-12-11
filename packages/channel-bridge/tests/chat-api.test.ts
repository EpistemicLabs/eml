import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Server } from 'http'
import type { AddressInfo } from 'net'
import { mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import { openBridgeDatabase } from '../src/adapters/sqlite/bridge-database'
import { SqliteThreadStore } from '../src/adapters/sqlite/sqlite-thread-store'
import { SqliteChatStore } from '../src/adapters/sqlite/sqlite-chat-store'
import { FsMediaFiles } from '../src/adapters/fs/media-files'
import { FixedClock } from '../src/adapters/memory/fixed-clock'
import { ScriptedChat } from '../src/adapters/fake-channel/scripted-chat'
import { receiveAnswer } from '../src/application/receive-answer'
import { createBridgeApi } from '../src/entrypoints/bridge-api'
import type { BridgeApiDeps } from '../src/entrypoints/bridge-api'

const CHAT = 'chat-491701234567'
const chat = { channelId: CHAT, threadTs: '' }

let dir: string
let db: ReturnType<typeof openBridgeDatabase>
let threads: SqliteThreadStore
let media: FsMediaFiles
let wa: ScriptedChat
let accounts: ThreadAccount[]
let api: Server
let base: string
let logged: string[]
const clock = new FixedClock('2026-11-30T10:00:00.000Z')

const call = async (method: string, path: string, body?: unknown, token = 'cockpit') => {
  const response = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const type = response.headers.get('content-type') ?? ''
  return { status: response.status, type, body: type.startsWith('application/json') ? ((await response.json()) as Record<string, unknown>) : new Uint8Array(await response.arrayBuffer()) }
}
const arrive = (ts: string, text = 'SECRET from Kim', files?: { kind: 'image'; mimeType: string; data: Uint8Array }[]) =>
  receiveAnswer({ threads, clock, media }, wa, { thread: chat, ts, sender: { kind: 'contact', name: 'Kim', address: '+491701234567' }, text, ...(files ? { files } : {}) })

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'chat-api-'))
  db = openBridgeDatabase(join(dir, 'bridge.db'))
  threads = new SqliteThreadStore(db)
  media = new FsMediaFiles(join(dir, 'media'))
  wa = new ScriptedChat('wa-1', ['atlas', 'borealis'])
  logged = []
  accounts = [wa]
  const deps = { threads, chats: new SqliteChatStore(db), media, threadAccounts: accounts, clock }
  api = createBridgeApi(deps as unknown as BridgeApiDeps, { toolToken: 'tool', cockpitToken: 'cockpit', log: (event, fields) => { logged.push(JSON.stringify({ event, ...fields })) } })
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`
})
afterEach(async () => {
  await new Promise((resolve) => api.close(resolve))
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const send = { space: 'atlas', taskId: 'task-1', sessionId: 'session-1', channel: 'whatsapp', to: '+491701234567', text: 'Hello', idempotencyKey: 'k-1' }

describe('the chat routes', () => {
  it.each([
    ['GET', '/v1/chats/unlinked', undefined], ['POST', '/v1/chats/link', {}], ['POST', '/v1/chats/ignore', {}], ['GET', '/v1/chats/files/f-1', undefined],
    ['POST', '/v1/chats/send', send], ['POST', '/v1/chats/read', {}], ['POST', '/v1/chats/contacts', {}], ['GET', '/v1/accounts', undefined],
    ['POST', '/v1/accounts/wa-1/link', { method: 'qr' }], ['GET', '/v1/accounts/wa-1/link', undefined], ['POST', '/v1/accounts/wa-1/unlink', {}],
  ])('%s %s takes the cockpit token only', async (method, path, body) => {
    expect((await call(method, path, body, 'tool')).status).toBe(401)
    expect((await call(method, path, body, '')).status).toBe(401)
    expect(wa.sent).toEqual([])
    expect(wa.link.status().state).toBe('connected')
  })

  it('lists the chats no task holds with the spaces they show in, never their text', async () => {
    await arrive('1764480001.A1')
    const listed = await call('GET', '/v1/chats/unlinked')
    expect(listed.status).toBe(200)
    expect(listed.body).toEqual({
      kind: 'unlinked_chats',
      chats: [{ accountId: 'wa-1', channel: 'whatsapp', chatId: CHAT, address: '+491701234567', name: 'Kim', count: 1, firstAt: clock.now(), lastAt: clock.now(), lastTs: '1764480001.A1', spaces: ['atlas', 'borealis'], earlierTaskId: null }],
    })
    expect(JSON.stringify(listed.body)).not.toContain('SECRET')
  })

  it('lists no chat of an account that is on in no space, and none of a thread account', async () => {
    const idle = new ScriptedChat('wa-idle', [])
    accounts.push(idle, { channel: 'slack', accountId: 'slack-1', spaces: ['atlas'], listen: () => ({ stop: () => undefined }), readThread: async () => ({ kind: 'read', messages: [] }) })
    await receiveAnswer({ threads, clock, media }, { ...idle, spaces: ['atlas'], keepsUnlinked: true }, { thread: chat, ts: '1764480001.I1', sender: { kind: 'contact', name: 'Kim' }, text: 'x' })
    await arrive('1764480002.A1')
    const listed = (await call('GET', '/v1/chats/unlinked')).body as { chats: { accountId: string }[] }
    expect(listed.chats.map((one) => one.accountId)).toEqual(['wa-1'])
  })

  it('lists an account that is being linked without a code to link with', async () => {
    await wa.link.start('qr')
    expect((await call('GET', '/v1/accounts')).body).toEqual({ kind: 'accounts', accounts: [{ accountId: 'wa-1', channel: 'whatsapp', spaces: ['atlas', 'borealis'], link: { state: 'linking' } }] })
    await wa.link.start('code')
    expect(JSON.stringify((await call('GET', '/v1/accounts')).body)).not.toContain('ABCD')
  })

  it('links a chat from the Inbox and ignores one, idempotently', async () => {
    await arrive('1764480001.A1')
    const read = await call('POST', '/v1/chats/read', { space: 'atlas', taskId: null, channel: 'whatsapp', chat: CHAT })
    const messageIds = (read.body as { messages: { id: string }[] }).messages.map((m) => m.id)
    expect((await call('POST', '/v1/chats/ignore', { space: 'elsewhere', accountId: 'wa-1', chatId: CHAT, messageIds })).body).toMatchObject({ kind: 'refused', reason: 'unknown_chat' })
    expect((await call('POST', '/v1/chats/ignore', { space: 'atlas', accountId: 'wa-2', chatId: CHAT, messageIds })).status).toBe(404)
    expect((await call('POST', '/v1/chats/ignore', { space: 'atlas', accountId: 'wa-1', chatId: CHAT, messageIds })).body).toEqual({ kind: 'ignored', count: 1 })
    expect((await call('POST', '/v1/chats/ignore', { space: 'atlas', accountId: 'wa-1', chatId: CHAT, messageIds })).body).toEqual({ kind: 'ignored', count: 0 })
    expect((await call('POST', '/v1/chats/ignore', { space: 'atlas', accountId: 'wa-1', chatId: CHAT, messageIds: [] })).status).toBe(400)
    await arrive('1764480002.A2')
    expect(await call('POST', '/v1/chats/link', { space: 'atlas', taskId: 'task-1', sessionId: '', channel: 'whatsapp', chat: CHAT, adopt: 'wake', accountId: 'wa-2' }))
      .toMatchObject({ status: 404, body: { kind: 'refused', reason: 'unknown_chat' } })
    expect(await call('POST', '/v1/chats/link', { space: 'atlas', taskId: 'task-1', sessionId: '', channel: 'whatsapp', chat: CHAT, adopt: 'wake', accountId: 'wa-1' }))
      .toMatchObject({ status: 200, body: { kind: 'linked', accountId: 'wa-1', chatId: CHAT } })
    expect((await call('GET', '/v1/chats/unlinked')).body).toEqual({ kind: 'unlinked_chats', chats: [] })
  })

  it('sends, reads and finds, with the reasons a caller can act on', async () => {
    expect(await call('POST', '/v1/chats/send', send)).toMatchObject({ status: 200, body: { kind: 'sent', chatId: CHAT } })
    expect(await call('POST', '/v1/chats/send', { ...send, space: 'elsewhere' })).toMatchObject({ status: 403, body: { kind: 'refused', reason: 'no_account', retryable: false } })
    wa.failWith = { kind: 'failed', reason: 'not_connected', retryable: true }
    expect(await call('POST', '/v1/chats/send', { ...send, idempotencyKey: 'k-2' })).toMatchObject({ status: 503, body: { reason: 'not_connected', retryable: true } })
    wa.failWith = { kind: 'failed', reason: 'not_on_channel', retryable: false }
    expect(await call('POST', '/v1/chats/send', { ...send, idempotencyKey: 'k-3' })).toMatchObject({ status: 422, body: { reason: 'not_on_channel' } })
    expect((await call('POST', '/v1/chats/send', { ...send, text: '' })).status).toBe(400)
    expect((await call('POST', '/v1/chats/send', { ...send, text: 'x'.repeat(4097) })).status).toBe(400)
    expect(await call('POST', '/v1/chats/read', { space: 'atlas', taskId: 'task-1', channel: 'whatsapp', chat: null })).toMatchObject({ status: 200, body: { kind: 'messages', messages: [{ text: 'Hello' }] } })
    expect(await call('POST', '/v1/chats/read', { space: 'borealis', taskId: null, channel: 'whatsapp', chat: CHAT })).toMatchObject({ status: 403, body: { reason: 'not_allowed' } })
    expect((await call('POST', '/v1/chats/read', { space: 'atlas', taskId: null, channel: 'whatsapp', chat: CHAT, limit: 201 })).status).toBe(400)
    expect(await call('POST', '/v1/chats/contacts', { space: 'atlas', channel: 'whatsapp', query: '+491701234567' })).toMatchObject({ status: 200, body: { kind: 'contacts', lookup: { kind: 'found' } } })
    expect(logged.join()).not.toContain('491701234567')
    expect(logged.join()).not.toContain('Hello')
  })

  it('hands out a stored file by its id, and nothing for another', async () => {
    await arrive('1764480001.A1', 'photo', [{ kind: 'image', mimeType: 'image/png', data: new Uint8Array([7, 8]) }])
    const read = await call('POST', '/v1/chats/read', { space: 'atlas', taskId: null, channel: 'whatsapp', chat: CHAT })
    const fileId = ((read.body as { messages: { files: { id: string }[] }[] }).messages[0]?.files[0]?.id) ?? ''
    expect(await call('GET', `/v1/chats/files/${fileId}`)).toEqual({ status: 200, type: 'image/png', body: new Uint8Array([7, 8]) })
    expect((await call('GET', '/v1/chats/files/nope')).status).toBe(404)
  })

  it('lists the accounts with their link, starts a link and unlinks', async () => {
    expect((await call('GET', '/v1/accounts')).body).toEqual({ kind: 'accounts', accounts: [{ accountId: 'wa-1', channel: 'whatsapp', spaces: ['atlas', 'borealis'], link: { state: 'connected', phone: '+4917000000' } }] })
    expect((await call('POST', '/v1/accounts/wa-1/link', { method: 'code' })).status).toBe(400)
    expect((await call('POST', '/v1/accounts/wa-1/link', { method: 'code', phoneNumber: '+491701234567' })).body).toEqual({ kind: 'link', status: { state: 'linking', pairingCode: 'ABCD-EFGH' } })
    expect((await call('POST', '/v1/accounts/wa-1/link', { method: 'qr' })).body).toEqual({ kind: 'link', status: { state: 'linking', qr: 'qr-1' } })
    expect((await call('GET', '/v1/accounts/wa-1/link')).body).toEqual({ kind: 'link', status: { state: 'linking', qr: 'qr-1' } })
    expect((await call('POST', '/v1/accounts/wa-1/unlink', {})).body).toEqual({ kind: 'unlinked' })
    expect(wa.link.status()).toEqual({ state: 'unlinked' })
    expect((await call('POST', '/v1/accounts/nope/unlink', {})).status).toBe(404)
  })
})

describe('the thread routes with a chat account', () => {
  it('unlink a chat by its own id, and leave its messages out of a task\'s answers', async () => {
    await call('POST', '/v1/chats/link', { space: 'atlas', taskId: 'task-1', sessionId: 's', channel: 'whatsapp', chat: CHAT, adopt: 'quiet' })
    expect((await call('GET', '/v1/tasks/task-1/threads')).body.threads).toMatchObject([{ accountId: 'wa-1', channelId: CHAT, channel: 'whatsapp', address: '+491701234567' }])
    await arrive('1764480001.A1')
    expect((await call('POST', '/v1/tasks/task-1/answers/read', {})).body).toEqual({ kind: 'answers', answers: [] })
    expect((await call('POST', '/v1/tasks/task-1/threads/unlink', { accountId: 'wa-1', channelId: CHAT, threadTs: '' })).body).toEqual({ kind: 'unlinked' })
    expect(await threads.linkOf('wa-1', chat)).toBeNull()
  })
})
