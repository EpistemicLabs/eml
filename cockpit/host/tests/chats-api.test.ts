import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { bridgeKey, handleChatsApi, type ChatsApiDeps } from '../src/chats-api.js'
import { SeenAssertions } from '../src/plugin-callback.js'
import { verifyCaller, type CallerClaims } from '@engramprotocol/mcp-server'
import { CallerSigner } from '../src/infrastructure/plugins/caller-assertion.js'
import { PluginKeys } from '../src/infrastructure/plugins/plugin-keys.js'

// The WhatsApp tool routes (chats-api.ts): the whatsapp plugin's own process calls them with its plugin key and the
// caller assertion of the tool call it serves; the session is the assertion's, never one a body names. Every id is a
// placeholder.

let now = Date.now()
const signer = new CallerSigner(() => now)
const keys = new PluginKeys()
const TASK: CallerClaims = { sessionId: 's-task', space: 'atlas', taskId: 'task-1' }
const FREE: CallerClaims = { sessionId: 's-free', space: 'atlas', taskId: null }

let calls: string[]
let sentKeys: string[]
let timeOutOnce: boolean
let ids: number

const tools: ChatsApiDeps['tools'] = {
  send: async (caller, input) => {
    calls.push(`send ${caller.sessionId} ${caller.space} ${caller.taskId} ${input.sendId}`)
    if (!sentKeys.includes(input.idempotencyKey)) sentKeys.push(input.idempotencyKey)
    if (timeOutOnce) { timeOutOnce = false; return { isError: true, text: `No answer.\nsend_id: ${input.sendId}` } }
    return { isError: false, text: 'Sent.' }
  },
  read: async (caller, input) => { calls.push(`read ${caller.sessionId} ${input.chat} ${input.limit}`); return { isError: false, text: 'Read.' } },
  contacts: async (caller, input) => { calls.push(`contacts ${caller.sessionId} ${input.query}`); return { isError: false, text: 'Found.' } },
  link: async (caller, input) => { calls.push(`link ${caller.sessionId} ${input.chat}`); return { isError: false, text: 'Linked.' } },
}

let server: http.Server
let base: string
beforeEach(async () => {
  now = Date.now()
  calls = []
  sentKeys = []
  timeOutOnce = false
  ids = 0
  const json = (res: http.ServerResponse, status: number, payload: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)) }
  const readJson = (req: http.IncomingMessage) => new Promise<Record<string, unknown>>((resolve) => { let body = ''; req.on('data', (c) => { body += c }); req.on('end', () => resolve(body ? JSON.parse(body) : {})) })
  const deps: ChatsApiDeps = {
    tools,
    pluginOf: (key) => keys.pluginOf(key),
    callerOf: (assertion, pluginId) => verifyCaller(assertion, signer.publicKey, pluginId),
    newSendId: () => `id-${++ids}`,
    seen: new SeenAssertions(),
  }
  server = http.createServer((req, res) => {
    void handleChatsApi(req, res, deps, new URL(req.url ?? '/', 'http://x').pathname, req.method ?? 'GET', json, readJson).then((handled) => { if (!handled) json(res, 404, {}) })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(() => { server.close() })

const post = async (path: string, body: unknown, headers: Record<string, string>) => {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}
/** What the whatsapp plugin sends: its key and the assertion of the call it serves. */
const as = (caller: CallerClaims, over: Record<string, string> = {}) => ({ 'x-eml-plugin-key': keys.keyFor('whatsapp'), 'x-eml-caller': signer.mint(caller, 'whatsapp'), ...over })

describe('who may call the WhatsApp tool routes', () => {
  it('the whatsapp plugin with a caller assertion made for it', async () => {
    expect(await post('/api/v1/chats/contacts', { query: 'Kim' }, as(TASK))).toEqual({ status: 200, body: { isError: false, text: 'Found.' } })
    expect(calls).toEqual(['contacts s-task Kim'])
  })

  it('no one with the plugin key alone, an assertion alone, or the spawn token', async () => {
    const assertion = signer.mint(TASK, 'whatsapp')
    const alone: Array<Record<string, string>> = [{ 'x-eml-plugin-key': keys.keyFor('whatsapp') }, { 'x-eml-caller': assertion }, { 'x-cockpit-token': 'spawn-token', 'x-eml-caller': assertion }]
    for (const headers of alone) {
      for (const tool of ['send', 'read', 'contacts', 'link']) expect((await post(`/api/v1/chats/${tool}`, { query: 'Kim', chat: 'c', to: '+49', text: 'x', fromSession: 's-task' }, headers)).status).toBe(403)
    }
    expect(calls).toEqual([])
  })

  it('no other plugin, nor an assertion made for one, nor an expired one', async () => {
    expect((await post('/api/v1/chats/contacts', { query: 'Kim' }, as(TASK, { 'x-eml-plugin-key': keys.keyFor('gmail') }))).status).toBe(403)
    expect((await post('/api/v1/chats/contacts', { query: 'Kim' }, as(TASK, { 'x-eml-plugin-key': keys.keyFor('gmail'), 'x-eml-caller': signer.mint(TASK, 'gmail') }))).status).toBe(403)
    expect((await post('/api/v1/chats/contacts', { query: 'Kim' }, as(TASK, { 'x-eml-caller': signer.mint(TASK, 'gmail') }))).status).toBe(403)
    now -= 61_000
    const expired = signer.mint(TASK, 'whatsapp')
    now += 61_000
    expect((await post('/api/v1/chats/contacts', { query: 'Kim' }, as(TASK, { 'x-eml-caller': expired }))).status).toBe(403)
    expect(calls).toEqual([])
  })

  it('take each assertion once: the same one again is refused', async () => {
    const headers = as(TASK)
    expect((await post('/api/v1/chats/contacts', { query: 'Kim' }, headers)).status).toBe(200)
    const replayed = await post('/api/v1/chats/contacts', { query: 'Kim' }, headers)
    expect(replayed.status).toBe(403)
    expect(JSON.stringify(replayed.body)).toContain('used')
    expect((await post('/api/v1/chats/contacts', { query: 'Kim' }, as(TASK))).status).toBe(200)
    expect(calls).toEqual(['contacts s-task Kim', 'contacts s-task Kim'])
  })

  it('act for the assertion\'s session, whatever session a body names', async () => {
    await post('/api/v1/chats/send', { fromSession: 's-free', to: '+491701234567', text: 'Hi' }, as(TASK))
    expect(calls).toEqual(['send s-task atlas task-1 id-1'])
  })
})

describe('the WhatsApp tool routes', () => {
  it('answer with the tool\'s text, and refuse a body that does not fit', async () => {
    expect(await post('/api/v1/chats/send', { to: '+491701234567', text: 'Hi' }, as(TASK))).toMatchObject({ status: 200, body: { isError: false } })
    expect((await post('/api/v1/chats/send', { to: '+491701234567', text: '' }, as(TASK))).status).toBe(400)
    expect((await post('/api/v1/chats/read', { limit: 500 }, as(TASK))).status).toBe(400)
    expect(await post('/api/v1/chats/read', {}, as(FREE))).toMatchObject({ status: 200, body: { text: 'Read.' } })
    expect(await post('/api/v1/chats/link', { chat: '+4917' }, as(TASK))).toMatchObject({ status: 200, body: { text: 'Linked.' } })
    expect(calls).toEqual(['send s-task atlas task-1 id-1', 'read s-free null 30', 'link s-task +4917'])
  })
})

describe('the routes a session reaches without the page', () => {
  it('include the WhatsApp tools, and nothing else of /api/v1/chats', async () => {
    const { isTokenEndpoint } = await import('../src/http.js')
    for (const tool of ['send', 'read', 'contacts', 'link']) expect(isTokenEndpoint(`/api/v1/chats/${tool}`)).toBe(true)
    expect(isTokenEndpoint('/api/v1/chats/unlinked')).toBe(false)
    expect(isTokenEndpoint('/api/v1/contacts/x/start')).toBe(false)
  })
})

describe('a send through the tool route, against a bridge that sends once per key', () => {
  const send = async (body: Record<string, unknown>, caller = TASK) =>
    (await post('/api/v1/chats/send', { to: '+491701234567', ...body }, as(caller))).body as { text: string; isError: boolean }

  it('sends a second identical message as a message of its own', async () => {
    await send({ text: 'Thanks!' })
    await send({ text: 'Thanks!' })
    expect(sentKeys).toEqual([bridgeKey('s-task', 'id-1'), bridgeKey('s-task', 'id-2')])
  })

  it('sends once when the same send id comes twice from one session, and keeps another session\'s send id apart', async () => {
    await send({ text: 'Hi', send_id: 'retry' })
    await send({ text: 'Hi', send_id: 'retry' })
    expect(sentKeys).toEqual([bridgeKey('s-task', 'retry')])
    await send({ text: 'Hi', send_id: 'retry' }, FREE)
    expect(sentKeys).toEqual([bridgeKey('s-task', 'retry'), bridgeKey('s-free', 'retry')])
    expect(bridgeKey('s-task', ' retry ')).not.toBe(bridgeKey('s-task', 'retry'))
  })

  it('a timeout, then the retry with the send id the answer named: no second send', async () => {
    timeOutOnce = true
    const first = await send({ text: 'Hi' })
    expect(first.isError).toBe(true)
    const sendId = /send_id: (\S+)/.exec(first.text)?.[1]
    expect(sendId).toBe('id-1')
    expect(await send({ text: 'Hi', send_id: sendId })).toMatchObject({ isError: false })
    expect(sentKeys).toEqual([bridgeKey('s-task', 'id-1')])
  })
})

describe('the assertions already taken', () => {
  it('are kept until they run out, then forgotten', () => {
    const seen = new SeenAssertions()
    expect(seen.take('jti-1', 1_000, 0)).toBe(true)
    expect(seen.take('jti-1', 1_000, 500)).toBe(false)
    expect(seen.size).toBe(1)
    expect(seen.take('jti-2', 3_000, 2_000)).toBe(true)
    expect(seen.size).toBe(1)
  })
})
