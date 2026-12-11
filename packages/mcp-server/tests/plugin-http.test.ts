import { describe, it, expect, afterEach } from 'vitest'
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { LISTENING_PREFIX, hostSettingsFrom, serveSharedPlugin, sharedPluginSettingsFrom, type SharedPluginServer } from '../src/server'

// The shared server of a plugin that needs its caller (plugin-http.ts), as the EML cockpit runs one: the cockpit's
// key on every request and a caller assertion made for this plugin, an MCP session bound to its caller. Every key and
// id is a placeholder.

const KEY = 'placeholder-http-key'
const pair = generateKeyPairSync('ed25519')
const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
const assertion = (claims: { sub?: string; space?: string; aud?: string; exp?: number } = {}, key: KeyObject = pair.privateKey) => {
  const iat = Math.floor(Date.now() / 1000)
  const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ sub: 's-1', space: 'atlas', aud: 'notes', iat, exp: iat + 60, jti: randomUUID(), ...claims })).toString('base64url')
  return `${header}.${payload}.${sign(null, Buffer.from(`${header}.${payload}`), key).toString('base64url')}`
}
const newServer = () => {
  const server = new McpServer({ name: 'test', version: '0' })
  server.registerTool('ping', { description: 'Answers pong.' }, async () => ({ content: [{ type: 'text' as const, text: 'pong' }] }))
  return server
}
const initialize = (url: string, headers: Record<string, string>) => fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${KEY}`, ...headers },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }),
})

let shared: SharedPluginServer | null = null
afterEach(async () => { await shared?.close(); shared = null })
const serve = async (refusal?: string) => {
  shared = await serveSharedPlugin({ pluginId: 'notes', key: KEY, publicKey, newServer, ...(refusal ? { refusal } : {}) })
  return `http://127.0.0.1:${shared.port}/mcp`
}

describe('the shared server of a plugin that needs its caller', () => {
  it('serves a caller with an assertion made for the plugin', async () => {
    const url = await serve()
    const client = new Client({ name: 'test', version: '0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), {
      fetch: (to, init) => fetch(to, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), authorization: `Bearer ${KEY}`, 'x-eml-caller': assertion() } }),
    }))
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['ping'])
    expect(shared?.sessions()).toBe(1)
    await client.close()
  })

  it('refuses a wrong key with 401', async () => {
    const url = await serve()
    expect((await initialize(url, { authorization: 'Bearer wrong', 'x-eml-caller': assertion() })).status).toBe(401)
  })

  it('answers 409 with its refusal, never 401 or 403, without a valid assertion for the plugin', async () => {
    const url = await serve('No caller here')
    for (const caller of [undefined, 'nonsense', assertion({ aud: 'other' }), assertion({ exp: Math.floor(Date.now() / 1000) - 1 }), assertion({}, generateKeyPairSync('ed25519').privateKey)]) {
      const res = await initialize(url, caller ? { 'x-eml-caller': caller } : {})
      expect(res.status).toBe(409)
      expect(((await res.json()) as { error: { message: string } }).error.message).toBe('No caller here')
    }
    expect(shared?.sessions()).toBe(0)
  })

  it('refuses an MCP session to another caller than the one that opened it', async () => {
    const url = await serve()
    const session = (await initialize(url, { 'x-eml-caller': assertion() })).headers.get('mcp-session-id') ?? ''
    const list = (caller: string) => fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${KEY}`, 'mcp-session-id': session, 'mcp-protocol-version': '2025-06-18', 'x-eml-caller': caller },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    })
    expect((await list(assertion({ sub: 's-2' }))).status).toBe(409)
    expect((await list(assertion({ space: 'other' }))).status).toBe(409)
  })

  it('closes MCP sessions no request reached for the idle time', async () => {
    shared = await serveSharedPlugin({ pluginId: 'notes', key: KEY, publicKey, newServer, idleMs: 50 })
    await initialize(`http://127.0.0.1:${shared.port}/mcp`, { 'x-eml-caller': assertion() })
    expect(shared.sessions()).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(shared.sessions()).toBe(0)
  })
})

describe('the settings the cockpit starts a shared plugin process with', () => {
  const env = { EML_MCP_HTTP_KEY: 'k', EML_CALLER_PUBLIC_KEY: 'c', EML_COCKPIT_URL: 'http://x', EML_PLUGIN_KEY: 'p' }
  const missing = (name: string) => new Error(`${name} is missing`)

  it('are read from the environment, the way back to the cockpit with them when both its values are set', () => {
    expect(sharedPluginSettingsFrom(env, missing)).toEqual({ key: 'k', publicKey: 'c', host: { url: 'http://x', pluginKey: 'p' } })
  })

  it('leave the way back out for a plugin the cockpit grants no routes, which gets neither value or only one', () => {
    const { EML_COCKPIT_URL: _url, EML_PLUGIN_KEY: _pluginKey, ...bare } = env
    expect(sharedPluginSettingsFrom(bare, missing)).toEqual({ key: 'k', publicKey: 'c' })
    expect(sharedPluginSettingsFrom({ ...bare, EML_COCKPIT_URL: 'http://x' }, missing)).toEqual({ key: 'k', publicKey: 'c' })
    expect(sharedPluginSettingsFrom({ ...bare, EML_PLUGIN_KEY: 'p' }, missing)).toEqual({ key: 'k', publicKey: 'c' })
  })

  it('refuse with the error the plugin makes for its key or public key missing', () => {
    for (const name of ['EML_MCP_HTTP_KEY', 'EML_CALLER_PUBLIC_KEY'] as const) {
      const { [name]: _gone, ...rest } = env
      expect(() => sharedPluginSettingsFrom(rest, missing)).toThrow(`${name} is missing`)
    }
  })

  it('give a plugin that needs the way back its values, or the error it makes for the first one missing', () => {
    expect(hostSettingsFrom(env, missing)).toEqual({ url: 'http://x', pluginKey: 'p' })
    for (const name of ['EML_COCKPIT_URL', 'EML_PLUGIN_KEY'] as const) {
      const { [name]: _gone, ...rest } = env
      expect(() => hostSettingsFrom(rest, missing)).toThrow(`${name} is missing`)
    }
  })

  it('name the line the process writes once it listens', () => {
    expect(LISTENING_PREFIX).toBe('EML_MCP_LISTENING ')
  })
})
