import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SharedMcpHost, sharedLaunchOf, type SharedLaunch } from '../src/infrastructure/plugins/shared-mcp.js'
import { PluginKeys } from '../src/infrastructure/plugins/plugin-keys.js'
import { readManifest, type McpPart, type PluginManifest } from '../src/domain/plugin-manifest.js'
import { McpRelay, type RelayCaller } from '../src/infrastructure/plugins/mcp-relay.js'
import { McpOAuth } from '../src/infrastructure/plugins/mcp-oauth.js'
import { verifyCaller, type CallerClaims } from '@engramprotocol/mcp-server'
import { CallerSigner } from '../src/infrastructure/plugins/caller-assertion.js'
import { chatCaller, pluginCaller, sessionInSpace } from '../src/plugin-caller.js'
import type { Connection } from '../src/domain/space-plugins.js'
import type { BrainSpace } from '../src/brain-space.js'

// A plugin server that needs its caller (a stdio part with `shared` and `caller`): the relay checks the calling
// session, gives the plugin's one process a signed caller assertion for it, and never lets a session say who it is
// itself. The server is a small fake that echoes what reached it; every id and key is a placeholder.

const FAKE = `
const http = require('http')
const key = process.env.EML_MCP_HTTP_KEY
let served = 0
const server = http.createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer ' + key) { res.writeHead(401); return res.end() }
  served++
  req.resume().on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ pid: process.pid, served, caller: req.headers['x-eml-caller'] ?? null }))
  })
})
server.listen(0, '127.0.0.1', () => process.stdout.write('EML_MCP_LISTENING ' + server.address().port + '\\n'))
process.stdin.on('end', () => process.exit(0)).resume()
`

type Echo = { pid: number; served: number; caller: string | null }
type StdioPart = Extract<McpPart, { transport: 'stdio' }>

let dir: string
let script: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'plugin-caller-test-'))
  script = join(dir, 'fake-server.cjs')
  writeFileSync(script, FAKE)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the relay to a plugin that needs its caller', () => {
  let relayServer: Server
  let relay: string
  let host: SharedMcpHost
  let instance: McpRelay
  const signer = new CallerSigner()
  const launched: string[] = []
  const onIn: Record<string, string[]> = { 'space-1': ['whatsapp', 'gmail', 'slack'], 'space-2': [] }
  const sessions: Record<string, CallerClaims> = {
    'session-1': { sessionId: 'session-1', space: 'space-1', taskId: 'task-1' },
    'session-2': { sessionId: 'session-2', space: 'space-1', taskId: null },
    'session-3': { sessionId: 'session-3', space: 'space-2', taskId: null },
  }
  /** As index.ts resolves it (plugin-caller.ts): here the session header alone names a known session. */
  const resolver: RelayCaller = (req) => sessions[String(req.headers['x-eml-session'])] ?? { refused: 'Unknown session', status: 409, code: 'UNKNOWN_SESSION' }
  const parts: Record<string, StdioPart> = {
    whatsapp: { transport: 'stdio', shared: true, caller: true, command: 'node', args: [], env: {} },
    gmail: { transport: 'stdio', shared: true, command: 'node', args: [], env: {} },
    slack: { transport: 'stdio', shared: true, caller: true, command: 'node', args: [], env: { SLACK_USER_TOKEN: { secret: 'userToken' } } },
  }
  const connections: Connection[] = [
    { id: 'gmail-a', plugin: 'gmail', label: 'a', values: { address: 'me@work.example' } },
    { id: 'slack-a', plugin: 'slack', label: 'a', values: { userToken: 'placeholder-token' } },
  ]

  beforeAll(async () => {
    host = new SharedMcpHost({
      keyFile: join(dir, 'relay.key'),
      launch: async (target): Promise<SharedLaunch | null> => {
        if (target.plugin !== 'whatsapp' && target.plugin !== 'gmail' && target.plugin !== 'slack') return null
        launched.push(target.id)
        return { command: process.execPath, args: [script], env: {} }
      },
    })
    instance = new McpRelay({
      connections: async () => connections,
      update: async () => undefined,
      server: async () => null,
      part: async (pluginId) => parts[pluginId] ?? null,
      pluginOn: async (spaceId, pluginId) => onIn[spaceId]?.includes(pluginId) ?? false,
      signer,
      oauth: new McpOAuth(),
      isLocal: (req) => req.headers['x-forwarded-for'] === undefined,
      shared: host,
    })
    relayServer = createServer((req, res) => { void instance.handle(req, res) })
    await new Promise<void>((resolve) => relayServer.listen(0, '127.0.0.1', resolve))
    relay = `http://127.0.0.1:${(relayServer.address() as AddressInfo).port}`
  })
  afterAll(() => { relayServer.close(); host.stopAll() })

  const call = (headers: Record<string, string>, path = '/mcp-relay/plugin/whatsapp') =>
    fetch(`${relay}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{"jsonrpc":"2.0"}' })
  const as = (session: string, extra: Record<string, string> = {}) => call({ 'x-eml-relay-key': host.keyFor('plugin/whatsapp'), 'x-eml-session': session, ...extra })
  const echo = async (res: Response) => (await res.json()) as Echo

  it('hands the plugin a signed assertion of the session, its space and task, for this plugin', async () => {
    instance.onCaller(resolver)
    const res = await as('session-1')
    expect(res.status).toBe(200)
    const { caller } = await echo(res)
    expect(verifyCaller(caller ?? undefined, signer.publicKey, 'whatsapp')).toMatchObject(sessions['session-1'])
    const noTask = await echo(await as('session-2'))
    expect(verifyCaller(noTask.caller ?? undefined, signer.publicKey, 'whatsapp')).toMatchObject({ ...sessions['session-2'], taskId: null })
  })

  it('refuses a session it does not know, and the plugin never hears of it', async () => {
    instance.onCaller(resolver)
    const before = await echo(await as('session-1'))
    const refused = await as('session-9')
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: { code: 'UNKNOWN_SESSION', message: 'Unknown session' } })
    expect((await echo(await as('session-1'))).served).toBe(before.served + 1)
  })

  it('never passes on an x-eml-caller the session sent itself', async () => {
    instance.onCaller(resolver)
    const forged = new CallerSigner().mint({ sessionId: 'session-3', space: 'space-2', taskId: null }, 'whatsapp')
    const { caller } = await echo(await as('session-1', { 'x-eml-caller': forged }))
    expect(caller).not.toBe(forged)
    expect(verifyCaller(caller ?? undefined, signer.publicKey, 'whatsapp')?.sessionId).toBe('session-1')
  })

  it('refuses a session of a space the plugin is not on in', async () => {
    instance.onCaller(resolver)
    const res = await as('session-3')
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: { code: 'PLUGIN_OFF', message: 'The plugin is not on in this session\'s space' } })
  })

  it('refuses a wrong key, a request from elsewhere, and everyone while no one checks the callers', async () => {
    instance.onCaller(resolver)
    expect((await call({ 'x-eml-relay-key': 'wrong', 'x-eml-session': 'session-1' })).status).toBe(403)
    expect((await call({ 'x-eml-relay-key': host.keyFor('gmail-a'), 'x-eml-session': 'session-1' })).status).toBe(403)
    expect((await as('session-1', { 'x-forwarded-for': '203.0.113.9' })).status).toBe(403)
    expect((await call({ 'x-eml-relay-key': host.keyFor('plugin/gmail'), 'x-eml-session': 'session-1' }, '/mcp-relay/plugin/gmail')).status).toBe(403)
    const unchecked = new McpRelay({
      connections: async () => [], update: async () => undefined, server: async () => null, oauth: new McpOAuth(), isLocal: () => true,
      shared: host, signer, part: async () => ({ transport: 'stdio', shared: true, caller: true, command: 'node', args: [], env: {} }), pluginOn: async () => true,
    })
    const server = createServer((req, res) => { void unchecked.handle(req, res) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp-relay/plugin/whatsapp`, { method: 'POST', headers: { 'x-eml-relay-key': host.keyFor('plugin/whatsapp'), 'x-eml-session': 'session-1' }, body: '{}' })
    server.close()
    expect(res.status).toBe(503)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('UNAVAILABLE')
  })

  it('gives a plugin that does not need its caller no assertion, and serves it as before', async () => {
    instance.onCaller(resolver)
    const res = await call({ 'x-eml-relay-key': host.keyFor('gmail-a'), 'x-eml-caller': 'forged' }, '/mcp-relay/gmail-a')
    expect(res.status).toBe(200)
    expect((await echo(res)).caller).toBeNull()
  })

  it('hands a sign-in\'s process that needs its caller a signed assertion for that plugin', async () => {
    instance.onCaller(resolver)
    const slack = (headers: Record<string, string>) => call({ 'x-eml-relay-key': host.keyFor('slack-a'), ...headers }, '/mcp-relay/slack-a')
    const res = await slack({ 'x-eml-session': 'session-1', 'x-eml-caller': 'forged' })
    expect(res.status).toBe(200)
    const { caller } = await echo(res)
    expect(verifyCaller(caller ?? undefined, signer.publicKey, 'slack')).toMatchObject(sessions['session-1'])
    expect(verifyCaller(caller ?? undefined, signer.publicKey, 'whatsapp')).toBeNull()
  })

  it('refuses a sign-in\'s process that needs its caller to an unknown session, to a space it is off in, and to a wrong key', async () => {
    instance.onCaller(resolver)
    const slack = (headers: Record<string, string>) => call({ 'x-eml-relay-key': host.keyFor('slack-a'), ...headers }, '/mcp-relay/slack-a')
    const before = await echo(await slack({ 'x-eml-session': 'session-1' }))
    const unknown = await slack({ 'x-eml-session': 'session-9' })
    expect(unknown.status).toBe(409)
    expect(await unknown.json()).toEqual({ error: { code: 'UNKNOWN_SESSION', message: 'Unknown session' } })
    const off = await slack({ 'x-eml-session': 'session-3' })
    expect(off.status).toBe(409)
    expect(((await off.json()) as { error: { code: string } }).error.code).toBe('PLUGIN_OFF')
    expect((await call({ 'x-eml-relay-key': host.keyFor('gmail-a'), 'x-eml-session': 'session-1' }, '/mcp-relay/slack-a')).status).toBe(403)
    expect((await echo(await slack({ 'x-eml-session': 'session-1' }))).served).toBe(before.served + 1)
  })

  it('runs one process for every session, and starts it once more after it ended', async () => {
    instance.onCaller(resolver)
    const [one, two] = await Promise.all([echo(await as('session-1')), echo(await as('session-2'))])
    expect(one.pid).toBe(two.pid)
    expect(launched.filter((id) => id === 'plugin/whatsapp').length).toBeGreaterThan(0)
    process.kill(one.pid, 'SIGKILL')
    await new Promise((resolve) => setTimeout(resolve, 200))
    const again = await echo(await as('session-1'))
    expect(again.pid).not.toBe(one.pid)
    expect((await echo(await as('session-2'))).pid).toBe(again.pid)
  })
})

describe('who calls through the relay (plugin-caller.ts)', () => {
  const space = (id: string, ledgerKey: string | null, mcpToken: string, shared = false) => ({ id, name: id, ledgerKey, mcpToken, shared }) as unknown as BrainSpace
  const main = space('brain-main', null, 'a'.repeat(64))
  const other = space('brain-other', 'brain-other', 'b'.repeat(64))
  const entries: Record<string, { spaceId: string | null; taskId: string | null }> = {
    's-main': { spaceId: null, taskId: 'task-1' },
    's-free': { spaceId: null, taskId: null },
    's-other': { spaceId: 'brain-other', taskId: null },
  }
  const resolve = pluginCaller({
    spaces: { main, get: (id) => [main, other].find((s) => s.id === id), byMcpToken: (token) => [main, other].find((s) => s.mcpToken === token) ?? null },
    ledger: { get: (id) => entries[id] as never },
  })
  const req = (headers: Record<string, string>) => ({ headers: { host: '127.0.0.1:4317', ...headers } }) as unknown as IncomingMessage

  it('is a session the ledger knows in the space whose token it sends, with its task', () => {
    expect(resolve(req({ 'x-cockpit-mcp-token': 'a'.repeat(64), 'x-eml-session': 's-main' }))).toEqual({ sessionId: 's-main', space: 'brain-main', taskId: 'task-1' })
    expect(resolve(req({ 'x-cockpit-mcp-token': 'a'.repeat(64), 'x-eml-session': 's-free' }))).toEqual({ sessionId: 's-free', space: 'brain-main', taskId: null })
  })

  it('refuses an unknown session, one of another space, a wrong or missing token (409 for a local caller), and a caller from elsewhere (403)', () => {
    expect(resolve(req({ 'x-cockpit-mcp-token': 'a'.repeat(64), 'x-eml-session': 's-gone' }))).toEqual({ refused: 'Unknown session', status: 409, code: 'UNKNOWN_SESSION' })
    expect(resolve(req({ 'x-cockpit-mcp-token': 'a'.repeat(64), 'x-eml-session': 's-other' }))).toEqual({ refused: 'The session belongs to another space', status: 409, code: 'OTHER_SPACE' })
    expect(resolve(req({ 'x-cockpit-mcp-token': 'c'.repeat(64), 'x-eml-session': 's-main' }))).toEqual({ refused: 'Bad MCP token', status: 409, code: 'BAD_TOKEN' })
    expect(resolve(req({ 'x-eml-session': 's-main' }))).toEqual({ refused: 'Bad MCP token', status: 409, code: 'BAD_TOKEN' })
    expect(resolve(req({ 'x-cockpit-mcp-token': 'a'.repeat(64) }))).toEqual({ refused: 'Unknown session', status: 409, code: 'UNKNOWN_SESSION' })
    expect(resolve(req({ 'x-cockpit-mcp-token': 'a'.repeat(64), 'x-eml-session': 's-main', 'x-forwarded-for': '203.0.113.9' }))).toEqual({ refused: 'The plugin relay is local only', status: 403, code: 'NOT_LOCAL' })
  })
})

describe('what a plugin\'s shared process starts with', () => {
  const official = (raw: unknown): PluginManifest => {
    const result = readManifest(raw, 'official')
    if (!result.ok) throw new Error(result.reason)
    return result.manifest
  }
  const manifests: Record<string, PluginManifest> = {
    whatsapp: official({ id: 'whatsapp', name: 'WhatsApp', tier: 'official', parts: { mcp: { transport: 'stdio', shared: true, caller: true, command: '${NODE}', args: ['${COCKPIT_DIST}/whatsapp-mcp.cjs'] } } }),
    gmail: official({ id: 'gmail', name: 'Gmail', tier: 'official', parts: { mcp: { transport: 'stdio', shared: true, command: '${NODE}', args: ['${COCKPIT_DIST}/gmail-mcp.cjs'], env: { GMAIL_ADDRESS: { secret: 'address' } } } } }),
    notes: official({ id: 'notes', name: 'Notes', tier: 'official', parts: { mcp: { transport: 'stdio', shared: true, caller: true, command: 'notes-mcp' } } }),
    slack: official({ id: 'slack', name: 'Slack', tier: 'official', parts: { mcp: { transport: 'stdio', shared: true, caller: true, command: '${NODE}', args: ['${COCKPIT_DIST}/slack-mcp.cjs'], env: { SLACK_USER_TOKEN: { secret: 'userToken' } } } } }),
  }
  const keys = new PluginKeys()
  const signer = new CallerSigner()
  const launch = sharedLaunchOf({
    manifest: async (id) => manifests[id] ?? null,
    vars: { NODE: '/bin/node', COCKPIT_DIST: '/dist' },
    keys,
    publicKey: signer.publicKey,
    cockpitUrl: 'http://127.0.0.1:4317',
  })

  it('gives a plugin the host grants routes to its key, the cockpit\'s address and the public key, and no session variable', async () => {
    const started = await launch({ id: 'plugin/whatsapp', plugin: 'whatsapp', connection: null })
    expect(started).toEqual({
      command: '/bin/node', args: ['/dist/whatsapp-mcp.cjs'],
      env: { EML_COCKPIT_URL: 'http://127.0.0.1:4317', EML_PLUGIN_KEY: keys.keyFor('whatsapp'), EML_CALLER_PUBLIC_KEY: signer.publicKey },
    })
    expect(Object.keys(started?.env ?? {}).some((name) => name.startsWith('COCKPIT_'))).toBe(false)
  })

  it('gives a plugin without a grant no key and no address, and one that does not need its caller no public key either', async () => {
    expect((await launch({ id: 'plugin/notes', plugin: 'notes', connection: null }))?.env).toEqual({ EML_CALLER_PUBLIC_KEY: signer.publicKey })
    const gmail = await launch({ id: 'gmail-a', plugin: 'gmail', connection: { id: 'gmail-a', plugin: 'gmail', label: 'a', values: { address: 'me@work.example' } } })
    expect(gmail?.env).toEqual({ GMAIL_ADDRESS: 'me@work.example' })
  })

  it('starts a sign-in\'s process that needs its caller with its secrets, the public key and its granted way back, and no session variable', async () => {
    const started = await launch({ id: 'slack-a', plugin: 'slack', connection: { id: 'slack-a', plugin: 'slack', label: 'a', values: { userToken: 'placeholder-token' } } })
    expect(started).toEqual({
      command: '/bin/node', args: ['/dist/slack-mcp.cjs'],
      env: { SLACK_USER_TOKEN: 'placeholder-token', EML_COCKPIT_URL: 'http://127.0.0.1:4317', EML_PLUGIN_KEY: keys.keyFor('slack'), EML_CALLER_PUBLIC_KEY: signer.publicKey },
    })
    expect(await launch({ id: 'plugin/slack', plugin: 'slack', connection: null })).toBeNull()
    expect(await launch({ id: 'slack-b', plugin: 'slack', connection: { id: 'slack-b', plugin: 'slack', label: 'b', values: {} } })).toBeNull()
  })

  it('starts nothing for a plugin\'s target when its part does not need its caller, nor for a sign-in that lacks a secret', async () => {
    expect(await launch({ id: 'plugin/gmail', plugin: 'gmail', connection: null })).toBeNull()
    expect(await launch({ id: 'gmail-b', plugin: 'gmail', connection: { id: 'gmail-b', plugin: 'gmail', label: 'b', values: {} } })).toBeNull()
  })
})

describe('the plugin keys', () => {
  it('name the plugin a key belongs to, and nothing for any other key', () => {
    const keys = new PluginKeys()
    const key = keys.keyFor('whatsapp')
    expect(keys.keyFor('whatsapp')).toBe(key)
    expect(keys.pluginOf(key)).toBe('whatsapp')
    expect(keys.pluginOf(keys.keyFor('gmail'))).toBe('gmail')
    expect(keys.pluginOf(undefined)).toBeNull()
    expect(keys.pluginOf('')).toBeNull()
    expect(keys.pluginOf(`${key}x`)).toBeNull()
    expect(new PluginKeys().pluginOf(key)).toBeNull()
  })
})

describe('where a verified caller\'s WhatsApp tools act (plugin-caller.ts chatCaller)', () => {
  const space = (id: string, shared: boolean | null) => ({ id, name: id, shared }) as unknown as BrainSpace
  const main = space('brain-main', false)
  const team = space('brain-team', true)
  const entries: Record<string, { spaceId: string | null; taskId: string | null }> = {
    's-main': { spaceId: null, taskId: 'task-ledger' },
    's-team': { spaceId: 'brain-team', taskId: null },
    's-gone-space': { spaceId: 'brain-removed', taskId: null },
  }
  const where = chatCaller({ spaces: { main, get: (id) => [main, team].find((s) => s.id === id) }, ledger: { get: (id) => entries[id] as never } })

  it('is the claims\' space and task, when the ledger still puts the session in that space', () => {
    expect(where({ sessionId: 's-main', space: 'brain-main', taskId: 'task-1' })).toEqual({ space: 'brain-main', taskId: 'task-1' })
    expect(where({ sessionId: 's-main', space: 'brain-main', taskId: null })).toEqual({ space: 'brain-main', taskId: null })
  })

  it('is unknown for a session gone, moved to another space, or in a space gone', () => {
    expect(where({ sessionId: 's-gone', space: 'brain-main', taskId: null })).toBe('unknown')
    expect(where({ sessionId: 's-main', space: 'brain-team', taskId: null })).toBe('unknown')
    expect(where({ sessionId: 's-gone-space', space: 'brain-removed', taskId: null })).toBe('unknown')
  })

  it('is shared for a session of a shared space', () => {
    expect(where({ sessionId: 's-team', space: 'brain-team', taskId: null })).toBe('shared')
  })

  it('says whether the ledger still puts a session in a space, a shared one too (sessionInSpace)', () => {
    const inSpace = sessionInSpace({ spaces: { main, get: (id) => [main, team].find((s) => s.id === id) }, ledger: { get: (id) => entries[id] as never } })
    expect(inSpace('s-main', 'brain-main')).toBe(true)
    expect(inSpace('s-team', 'brain-team')).toBe(true)
    expect(inSpace('s-main', 'brain-team')).toBe(false)
    expect(inSpace('s-gone', 'brain-main')).toBe(false)
    expect(inSpace('s-gone-space', 'brain-removed')).toBe(false)
  })
})
