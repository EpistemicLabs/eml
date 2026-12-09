import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addMcpForSession } from '../src/application/add-mcp-for-session.js'
import { SpacePluginService } from '../src/application/space-plugins.js'
import { PluginRegistry } from '../src/infrastructure/plugins/plugin-registry.js'
import { PluginStore } from '../src/infrastructure/plugins/plugin-store.js'

// An agent adds an MCP server for its own space, from its session: the server is on in that space at once, the user is
// not asked first, a secret never reaches custom.json. Every value here is a placeholder.

let dir: string
let registry: PluginRegistry
let store: PluginStore
let service: SpacePluginService
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cockpit-add-mcp-'))
  registry = new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'p', 'custom.json') })
  store = new PluginStore(join(dir, 'p'))
  service = new SpacePluginService(registry, store, { RELAY: 'http://127.0.0.1:4317/mcp-relay' })
  await service.adoptSpace('a', 'main')
  await service.adoptSpace('b', 'main')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const caller = { spaceId: 'a', spaceName: 'Work', agent: 'kira', sessionId: 's1' }
const add = (input: Record<string, unknown>, who = caller) => addMcpForSession({ registry, service }, who, input, () => new Date('2026-12-09T10:00:00Z'))

describe('addMcpForSession', () => {
  it('adds a local server, on in the caller\'s space only, and says when it loads', async () => {
    const answer = await add({ name: 'Lookup Tool', command: 'lookup-mcp', args: ['--fast'], env: { MODE: 'fast' } })
    expect(answer).toEqual({ text: 'Added and on in Work. It loads in sessions started from now on.', isError: false })
    const manifest = await registry.get('lookup-tool')
    expect(manifest).toMatchObject({ tier: 'custom', name: 'Lookup Tool', parts: { mcp: { transport: 'stdio', command: 'lookup-mcp', args: ['--fast'], env: { MODE: 'fast' } } } })
    expect(await service.enabled('a', 'lookup-tool')).toBe(true)
    expect(await service.enabled('b', 'lookup-tool')).toBe(false)
    expect(Object.keys((await service.snapshot()).filesFor('a').mcpServers)).toEqual(['lookup-tool'])
    expect((await service.snapshot()).filesFor('b').mcpServers).toEqual({})
  })

  it('takes the space from the caller, never from the input', async () => {
    await add({ name: 'Lookup', command: 'lookup-mcp', space: 'b', spaceId: 'b' })
    expect(await service.enabled('a', 'lookup')).toBe(true)
    expect(await service.enabled('b', 'lookup')).toBe(false)
    await add({ name: 'Other', command: 'other-mcp' }, { ...caller, spaceId: 'b', spaceName: 'Home' })
    expect(await service.enabled('b', 'other')).toBe(true)
    expect(await service.enabled('a', 'other')).toBe(false)
  })

  it('records which agent added it from which session, and when', async () => {
    await add({ name: 'Lookup', command: 'lookup-mcp' })
    expect((await store.spaces()).addedBy).toEqual({ lookup: { agent: 'kira', sessionId: 's1', at: '2026-12-09T10:00:00.000Z' } })
  })

  it('forgets who added a plugin once it is removed', async () => {
    await add({ name: 'Lookup', command: 'lookup-mcp' })
    await registry.removeCustom('lookup')
    await service.forget('lookup')
    expect((await store.spaces()).addedBy).toEqual({})
  })

  it('keeps a secret out of custom.json: the manifest names it, a sign-in holds it, the space uses that sign-in', async () => {
    const answer = await add({ name: 'Lookup', command: 'lookup-mcp', env: { API_KEY: 'sk-placeholder-123', MODE: 'fast' }, secrets: ['API_KEY'] })
    expect(answer.isError).toBe(false)
    const custom = readFileSync(join(dir, 'p', 'custom.json'), 'utf8')
    expect(custom).not.toContain('sk-placeholder-123')
    expect(JSON.parse(custom).plugins[0].parts.mcp.env).toEqual({ API_KEY: { secret: 'API_KEY' }, MODE: 'fast' })
    const [connection] = await service.connections()
    expect(connection).toMatchObject({ plugin: 'lookup', label: 'Lookup', values: { API_KEY: 'sk-placeholder-123' } })
    if (process.platform !== 'win32') expect(statSync(join(dir, 'p', 'connections.json')).mode & 0o777).toBe(0o600)
    expect((await store.spaces()).spaces.a?.plugins.lookup?.connections).toEqual([connection?.id])
    expect((await service.snapshot()).filesFor('a').mcpServers.lookup).toMatchObject({ type: 'stdio', env: { API_KEY: 'sk-placeholder-123', MODE: 'fast' } })
  })

  it('gives a remote server the cockpit\'s own sign-in, and tells the agent the user signs in', async () => {
    const answer = await add({ name: 'Docs', url: 'https://docs.example.com/mcp' })
    expect(answer).toEqual({ text: 'Added and on in Work. It loads in sessions started from now on. It is a remote server: the user signs in under Settings › EML Plugins.', isError: false })
    expect((await registry.get('docs'))?.auth).toEqual({ kind: 'mcp-oauth', scopes: [] })
    expect(await service.enabled('a', 'docs')).toBe(true)
    expect(await service.enabled('b', 'docs')).toBe(false)
  })

  it('takes a remote server that brings its own key as it is: a header secret is kept in a sign-in, no cockpit sign-in is asked', async () => {
    const answer = await add({ name: 'Keyed', url: 'https://keyed.example.com/mcp', headers: { Authorization: 'Bearer placeholder-token' }, secrets: ['Authorization'] })
    expect(answer).toEqual({ text: 'Added and on in Work. It loads in sessions started from now on.', isError: false })
    const manifest = await registry.get('keyed')
    expect(manifest?.auth).toBeUndefined()
    expect(readFileSync(join(dir, 'p', 'custom.json'), 'utf8')).not.toContain('placeholder-token')
    expect((await service.connections())[0]?.values.Authorization).toBe('Bearer placeholder-token')
  })

  it('refuses what cannot be added, says why, and changes nothing', async () => {
    const refused = async (input: Record<string, unknown>) => {
      const answer = await add(input)
      expect(answer.isError).toBe(true)
      expect(answer.text).toMatch(/^Not added: /)
      return answer.text
    }
    expect(await refused({ command: 'x-mcp' })).toContain('name')
    expect(await refused({ name: 'Both', command: 'x-mcp', url: 'https://x.example.com/mcp' })).toContain('command or a url')
    expect(await refused({ name: 'Neither' })).toContain('command or a url')
    expect(await refused({ name: '!!!', command: 'x-mcp' })).toContain('name')
    expect(await refused({ name: 'Missing', command: 'x-mcp', secrets: ['NOPE'] })).toContain('NOPE')
    expect(await refused({ name: 'Bad', url: 'not a url' })).toContain('url')
    await add({ name: 'Taken', command: 'x-mcp' })
    expect(await refused({ name: 'Taken', command: 'other-mcp' })).toContain('taken')
    expect((await registry.custom()).map((m) => m.id)).toEqual(['taken'])
    expect(await service.connections()).toEqual([])
  })

  it('names a plugin by its name in lower case, with dashes', async () => {
    expect((await add({ name: 'My  Mail_Server 2', command: 'x-mcp' })).isError).toBe(false)
    expect((await registry.custom()).map((m) => m.id)).toEqual(['my-mail-server-2'])
  })
})
