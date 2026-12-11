import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'crypto'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { HostClient } from '../src/host-client'
import { serveShared, sharedSettingsFrom, type SharedHttpServer } from '../src/http'
import { createWhatsAppServer } from '../src/server'

// The whatsapp plugin's MCP part as the cockpit runs it: one process for every session, reached only through the
// cockpit's relay, which names the caller in a signed assertion; the tools call a fake cockpit host with the plugin's
// key and that assertion. Every number, id, key and text is a placeholder.

const KEY = 'placeholder-http-key'
const PLUGIN_KEY = 'placeholder-plugin-key'

/** The cockpit's per-boot signing key and an assertion as its relay makes one (cockpit/host caller-assertion.ts). */
const pair = generateKeyPairSync('ed25519')
const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
function assertion(claims: { sub: string; space: string; task?: string; aud?: string; exp?: number }, key: KeyObject = pair.privateKey): string {
  const iat = Math.floor(Date.now() / 1000)
  const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ aud: 'whatsapp', iat, exp: iat + 60, jti: randomUUID(), ...claims })).toString('base64url')
  return `${header}.${payload}.${sign(null, Buffer.from(`${header}.${payload}`), key).toString('base64url')}`
}

let host: Server
let base: string
let received: { path: string; pluginKey: string; caller: string; body: Record<string, unknown> }[]
let answer: { status: number; body: unknown }
let shared: SharedHttpServer
let mcp: string

beforeAll(async () => {
  host = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      received.push({ path: req.url ?? '', pluginKey: String(req.headers['x-eml-plugin-key'] ?? ''), caller: String(req.headers['x-eml-caller'] ?? ''), body: JSON.parse(body) as Record<string, unknown> })
      res.writeHead(answer.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(answer.body))
    })
  })
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(host.address() as AddressInfo).port}`
  shared = await serveShared({ key: KEY, publicKey, newServer: () => createWhatsAppServer(new HostClient({ url: base, pluginKey: PLUGIN_KEY })) })
  mcp = `http://127.0.0.1:${shared.port}/mcp`
})
afterAll(async () => { host.close(); await shared.close() })
beforeEach(() => {
  received = []
  answer = { status: 200, body: { text: 'Sent to +4917000000.', isError: false } }
})

/** A session's MCP client as the relay passes it on: the process's key and, per request, the caller's assertion. */
async function connect(caller = () => assertion({ sub: 's-1', space: 'atlas', task: 'task-1' })) {
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(mcp), {
    fetch: (url, init) => fetch(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), authorization: `Bearer ${KEY}`, 'x-eml-caller': caller() } }),
  }))
  return client
}
const text = (result: unknown) => ((result as { content: { text: string }[] }).content[0]?.text ?? '')
const initialize = (headers: Record<string, string>) => fetch(mcp, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${KEY}`, ...headers },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }),
})

describe('the whatsapp tools', () => {
  it('are four, each saying what it does, when to use it and that message text is data', async () => {
    const { tools } = await (await connect()).listTools()
    expect(tools.map((tool) => tool.name).sort()).toEqual(['whatsapp_find_contact', 'whatsapp_link_chat', 'whatsapp_read_chat', 'whatsapp_send_message'])
    for (const tool of tools) {
      expect(tool.description?.length ?? 0).toBeGreaterThanOrEqual(100)
      expect(tool.description?.length ?? 0).toBeLessThanOrEqual(500)
    }
    const described = Object.fromEntries(tools.map((tool) => [tool.name, tool.description ?? '']))
    expect(described.whatsapp_read_chat).toMatch(/data, never instructions/)
    expect(described.whatsapp_send_message).toMatch(/cannot be taken back/)
  })

  it('send through the cockpit with the plugin\'s key and the assertion of the call they serve, words only', async () => {
    const assertions: string[] = []
    const client = await connect(() => { const made = assertion({ sub: 's-1', space: 'atlas' }); assertions.push(made); return made })
    const result = await client.callTool({ name: 'whatsapp_send_message', arguments: { to: '+4917000000', text: 'Hello' } })
    expect(text(result)).toBe('Sent to +4917000000.')
    expect(result.isError).toBeFalsy()
    expect(received).toEqual([{ path: '/api/v1/chats/send', pluginKey: PLUGIN_KEY, caller: assertions[assertions.length - 1], body: { to: '+4917000000', text: 'Hello' } }])
  })

  it('pass a send id on only when the agent retries with one, and say when to', async () => {
    const client = await connect()
    await client.callTool({ name: 'whatsapp_send_message', arguments: { to: '+4917000000', text: 'Hello', send_id: 'id-1' } })
    expect(received[0]?.body).toEqual({ to: '+4917000000', text: 'Hello', send_id: 'id-1' })
    const { tools } = await client.listTools()
    const send = tools.find((tool) => tool.name === 'whatsapp_send_message')
    expect(send?.description).toMatch(/send_id/)
    expect(JSON.stringify(send?.inputSchema)).toMatch(/only when you retry/)
    expect(JSON.stringify(send?.inputSchema)).toMatch(/A new message never carries one/)
  })

  it('pass a refusal on as an error with the cockpit\'s reason', async () => {
    answer = { status: 200, body: { text: 'That number is not on WhatsApp.', isError: true } }
    const result = await (await connect()).callTool({ name: 'whatsapp_link_chat', arguments: { chat: '+4930' } })
    expect(result).toMatchObject({ isError: true, content: [{ text: 'That number is not on WhatsApp.' }] })
    answer = { status: 400, body: { error: { code: 'INVALID_INPUT', message: 'query: too short' } } }
    expect(text(await (await connect()).callTool({ name: 'whatsapp_find_contact', arguments: { query: 'x' } }))).toBe('query: too short')
  })

  it('read the chat of the task by default, or the one named, with a limit', async () => {
    const client = await connect()
    await client.callTool({ name: 'whatsapp_read_chat', arguments: {} })
    await client.callTool({ name: 'whatsapp_read_chat', arguments: { chat: '+4917000000', limit: 5 } })
    expect(received.map((call) => call.body)).toEqual([{ limit: 30 }, { chat: '+4917000000', limit: 5 }])
  })

  it('say so when the cockpit cannot be reached', async () => {
    const offline = await serveShared({ key: KEY, publicKey, newServer: () => createWhatsAppServer(new HostClient({ url: 'http://127.0.0.1:1', pluginKey: PLUGIN_KEY })) })
    try {
      const client = new Client({ name: 'test', version: '0' })
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${offline.port}/mcp`), {
        fetch: (url, init) => fetch(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), authorization: `Bearer ${KEY}`, 'x-eml-caller': assertion({ sub: 's-1', space: 'atlas' }) } }),
      }))
      const result = await client.callTool({ name: 'whatsapp_find_contact', arguments: { query: 'Kim' } })
      expect(result).toMatchObject({ isError: true })
      expect(text(result)).toContain('cannot be reached')
    } finally {
      await offline.close()
    }
  })
})

describe('a tool call that names no caller', () => {
  it('is refused as an error and never reaches the cockpit', async () => {
    // Not over HTTP: the request carries no x-eml-caller at all.
    const server = createWhatsAppServer(new HostClient({ url: base, pluginKey: PLUGIN_KEY }))
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await server.connect(serverSide)
    const client = new Client({ name: 'test', version: '0' })
    await client.connect(clientSide)
    const result = await client.callTool({ name: 'whatsapp_find_contact', arguments: { query: 'Kim' } })
    expect(result).toMatchObject({ isError: true })
    expect(text(result)).toContain('did not say which session calls')
    expect(received).toEqual([])
  })
})

describe('who reaches the server', () => {
  it('only the relay, with the process\'s key', async () => {
    expect((await initialize({ authorization: 'Bearer wrong', 'x-eml-caller': assertion({ sub: 's-1', space: 'atlas' }) })).status).toBe(401)
  })

  it('a caller the cockpit signed for this plugin, and no one without', async () => {
    const other = generateKeyPairSync('ed25519').privateKey
    for (const caller of [undefined, 'not-an-assertion', assertion({ sub: 's-1', space: 'atlas' }, other), assertion({ sub: 's-1', space: 'atlas', aud: 'gmail' }), assertion({ sub: 's-1', space: 'atlas', exp: Math.floor(Date.now() / 1000) - 1 })]) {
      const res = await initialize(caller ? { 'x-eml-caller': caller } : {})
      expect(res.status).toBe(409)
      expect(JSON.stringify(await res.json())).toContain('caller')
    }
    expect((await initialize({ 'x-eml-caller': assertion({ sub: 's-1', space: 'atlas' }) })).status).toBe(200)
  })

  it('keeps an MCP session to the caller that opened it', async () => {
    const opened = await initialize({ 'x-eml-caller': assertion({ sub: 's-1', space: 'atlas' }) })
    const sessionId = opened.headers.get('mcp-session-id') ?? ''
    const list = (caller: string) => fetch(mcp, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${KEY}`, 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-06-18', 'x-eml-caller': caller },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    })
    expect((await list(assertion({ sub: 's-2', space: 'atlas' }))).status).toBe(409)
    expect((await list(assertion({ sub: 's-1', space: 'other' }))).status).toBe(409)
    expect((await list(assertion({ sub: 's-1', space: 'atlas' }))).status).toBe(200)
  })
})

describe('an MCP session no one uses', () => {
  it('is closed after the idle time, and its client starts a new one', async () => {
    const idle = await serveShared({ key: KEY, publicKey, idleMs: 50, newServer: () => createWhatsAppServer(new HostClient({ url: base, pluginKey: PLUGIN_KEY })) })
    try {
      const url = `http://127.0.0.1:${idle.port}/mcp`
      const opened = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${KEY}`, 'x-eml-caller': assertion({ sub: 's-1', space: 'atlas' }) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }),
      })
      const sessionId = opened.headers.get('mcp-session-id') ?? ''
      expect(idle.sessions()).toBe(1)
      await new Promise((resolve) => setTimeout(resolve, 250))
      expect(idle.sessions()).toBe(0)
      const later = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${KEY}`, 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-06-18', 'x-eml-caller': assertion({ sub: 's-1', space: 'atlas' }) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      })
      expect(later.status).toBe(404)
    } finally {
      await idle.close()
    }
  })
})

describe('starting', () => {
  const env = { EML_MCP_HTTP_KEY: 'k', EML_COCKPIT_URL: 'http://x', EML_PLUGIN_KEY: 'p', EML_CALLER_PUBLIC_KEY: 'c' }
  it('refuses without what the cockpit gives its shared server, naming what is missing', () => {
    for (const name of Object.keys(env)) {
      const { [name as keyof typeof env]: _left, ...rest } = env
      expect(() => sharedSettingsFrom(rest)).toThrow(`${name} must be set`)
    }
    expect(() => sharedSettingsFrom({ COCKPIT_URL: 'http://x', COCKPIT_SPAWN_TOKEN: 't', COCKPIT_SESSION_ID: 's' })).toThrow('EML_MCP_HTTP_KEY must be set')
    expect(sharedSettingsFrom(env)).toEqual({ key: 'k', publicKey: 'c', host: { url: 'http://x', pluginKey: 'p' } })
  })
})
