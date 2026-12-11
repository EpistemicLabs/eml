import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readManifest, runsPerPlugin, type PluginManifest } from '../src/domain/plugin-manifest.js'
import { carryOutsideOn, connectionHealth, projectServersFor, setAddedBy, setProjectServer, type FoundProjectServer, outsideRepaired, repairOutsideOn, localServersOf, outsidePendingOff, dueForRenewal, emptySpacePlugins, bridgeAccountsFor, mcpServersFor, stdioLaunch, needsCockpitSignIn, outsideOnFor, setOutsideServer, setPlugin, SECRET_MAX_AGE_MS, spacePluginsSchema, type Connection, type OutsideOn } from '../src/domain/space-plugins.js'
import { PluginRegistry } from '../src/infrastructure/plugins/plugin-registry.js'
import { PluginStore } from '../src/infrastructure/plugins/plugin-store.js'
import { importMcpServers, splitDefinition } from '../src/infrastructure/plugins/mcp-import.js'
import { asOutsideOn, isCockpitOwn, OutsideServers, outsideServersPerSpace, parseMcpList, readLocalServers, readOutsideSignIns } from '../src/infrastructure/plugins/outside-servers.js'
import { codexPluginArgs, codexPluginTables } from '../src/infrastructure/providers/codex/plugin-servers.js'
import { qwenPluginEntries } from '../src/infrastructure/providers/qwen/plugin-servers.js'
import { SpacePluginService } from '../src/application/space-plugins.js'

// Plugins per space (domain/space-plugins.ts, application/space-plugins.ts): what each space's
// session files get, the one-time import of the servers configured outside the plugins, and Codex.
// Every value here is a placeholder.

const manifest = (raw: unknown): PluginManifest => {
  const result = readManifest(raw, 'custom')
  if (!result.ok) throw new Error(result.reason)
  return result.manifest
}
const lookup = manifest({ id: 'lookup', name: 'Lookup', tier: 'custom', parts: { mcp: { transport: 'stdio', command: 'lookup-mcp', args: ['--token', { secret: 'arg:1' }], env: { KEY: { secret: 'key' }, MODE: 'fast' } } } })
const remote = manifest({ id: 'remote', name: 'Remote', tier: 'custom', parts: { mcp: { transport: 'http', serverName: 'Remote_Server', url: 'https://mcp.example.com/mcp', headers: {} } } })

describe('mcpServersFor', () => {
  it('fills the secrets from the connection the space picked and names a server by its server name', () => {
    let state = setPlugin(emptySpacePlugins(), 'a', 'lookup', { connections: ['c1'] })
    state = setPlugin(state, 'a', 'remote', { connections: [] })
    const connections = [{ id: 'c1', plugin: 'lookup', label: 'x', values: { key: 'placeholder-key', 'arg:1': 'placeholder-token' } }]
    const { servers, problems } = mcpServersFor('a', state, [lookup, remote], connections)
    expect(problems).toEqual([])
    expect(servers).toEqual({
      lookup: { type: 'stdio', command: 'lookup-mcp', args: ['--token', 'placeholder-token'], env: { KEY: 'placeholder-key', MODE: 'fast' } },
      Remote_Server: { type: 'http', url: 'https://mcp.example.com/mcp', headers: {} },
    })
    expect(mcpServersFor('b', state, [lookup, remote], connections).servers).toEqual({})
  })

  it('leaves out a server whose secret is missing, or whose mcp part is off, saying why without values', () => {
    const state = setPlugin(emptySpacePlugins(), 'a', 'lookup', { connections: [] })
    expect(mcpServersFor('a', state, [lookup], [])).toEqual({ servers: {}, problems: ['Lookup: no sign-in picked for this space'] })
    const off = { ...setPlugin(emptySpacePlugins(), 'a', 'remote', { connections: [] }), partsOff: { remote: ['mcp' as const] } }
    expect(mcpServersFor('a', off, [remote], []).servers).toEqual({})
  })

  it('passes an optional secret a connection lacks as empty, and skips a sign-in that serves other parts', () => {
    const mail = manifest({ id: 'mail', name: 'Mail', tier: 'custom', parts: { mcp: { transport: 'stdio', command: 'mail-mcp', args: [], env: { KEY: { secret: 'key' }, TOKEN: { secret: 'token', optional: true } } } } })
    const state = setPlugin(emptySpacePlugins(), 'a', 'mail', { connections: ['keyed', 'channel-only'] })
    const connections: Connection[] = [
      { id: 'keyed', plugin: 'mail', label: 'x', values: { key: 'placeholder-key' }, parts: ['mcp' as const] },
      { id: 'channel-only', plugin: 'mail', label: 'y', values: { key: 'placeholder-2', token: 'placeholder-3' }, parts: ['channel' as const] },
    ]
    expect(mcpServersFor('a', state, [mail], connections)).toEqual({ servers: { mail: { type: 'stdio', command: 'mail-mcp', args: [], env: { KEY: 'placeholder-key', TOKEN: '' } } }, problems: [] })
  })

  it('switches outside servers on in a space, additive, by name with their address', () => {
    const slack = { name: 'claude.ai Slack', kind: 'connector' as const, url: 'https://mcp.slack.com/mcp' }
    const drive = { name: 'claude.ai Drive', kind: 'connector' as const, url: 'https://drivemcp.googleapis.com/mcp/v1' }
    let state = setOutsideServer(emptySpacePlugins(), 'a', slack, true)
    state = setOutsideServer(state, 'a', drive, true)
    state = setOutsideServer(state, 'a', { ...slack, url: 'https://mcp.slack.com/mcp/v2' }, true)
    state = setOutsideServer(state, 'a', drive, false)
    expect(outsideOnFor('a', state)).toEqual([{ ...slack, url: 'https://mcp.slack.com/mcp/v2' }])
    // Nothing on: none, in a space without a list and in one the store does not know.
    expect(outsideOnFor('b', state)).toEqual([])
    // The carry is pending here: the switch off is kept by name too, so it stays off when the carry comes.
    expect(state.spaces.a.off).toEqual(['claude.ai Drive'])
  })

  it('reads a file from before the on lists: the off list stays readable, no on list yet', () => {
    const old = spacePluginsSchema.parse({ version: 1, spaces: { a: { plugins: {}, off: ['claude.ai Slack'] } } })
    expect(old.spaces.a.off).toEqual(['claude.ai Slack'])
    expect(old.spaces.a.on).toBeUndefined()
    expect(outsideOnFor('a', old)).toEqual([])
  })
})

describe('carryOutsideOn', () => {
  const slack = { name: 'claude.ai Slack', kind: 'connector' as const, url: 'https://mcp.slack.com/mcp' }
  const drive = { name: 'claude.ai Drive', kind: 'connector' as const, url: 'https://drivemcp.googleapis.com/mcp/v1' }
  const stripe = { name: 'plugin:stripe:stripe', kind: 'claude-plugin' as const, url: 'https://mcp.stripe.com' }

  it('switches on what loads today: every known server not in the space\'s off list; an own runtime none', () => {
    const before = spacePluginsSchema.parse({ version: 1, spaces: { a: { plugins: {}, off: ['claude.ai Drive'] } } })
    const state = carryOutsideOn(before, [{ id: 'a', ownRuntime: false }, { id: 'b', ownRuntime: false }, { id: 'own', ownRuntime: true }], { a: [slack, drive, stripe], b: [slack], own: [slack] })
    expect(outsideOnFor('a', state)).toEqual([slack, stripe])
    expect(outsideOnFor('b', state)).toEqual([slack])
    expect(state.spaces.own.on).toEqual([])
    expect(state.spaces.a.off).toEqual(['claude.ai Drive'])
  })

  it('merges into an on list a user switch made while the carry was pending, the switch winning', () => {
    const before = setOutsideServer(emptySpacePlugins(), 'a', drive, true)
    const state = carryOutsideOn(before, [{ id: 'a', ownRuntime: false }], { a: [slack, { ...drive, url: 'https://other.example/mcp' }] })
    expect(outsideOnFor('a', state)).toEqual([drive, slack])
  })

  it('carries each space once: a space carried before keeps its list as it is', () => {
    const first = carryOutsideOn(emptySpacePlugins(), [{ id: 'a', ownRuntime: false }], { a: [slack] })
    const again = carryOutsideOn(setOutsideServer(first, 'a', slack, false), [{ id: 'a', ownRuntime: false }], { a: [slack, drive] })
    expect(outsideOnFor('a', again)).toEqual([])
  })

  it('leaves a space whose servers are unknown pending and carries the others; all carried, the step is done', () => {
    const spaces = [{ id: 'a', ownRuntime: false }, { id: 'b', ownRuntime: false }, { id: 'own', ownRuntime: true }]
    const partly = carryOutsideOn(emptySpacePlugins(), spaces, { a: [slack] })
    expect(outsidePendingOff('a', partly)).toBeNull()
    expect(outsidePendingOff('own', partly)).toBeNull()
    expect(outsidePendingOff('b', partly)).toEqual([])
    expect(partly.spaces.b).toBeUndefined()
    const all = carryOutsideOn(partly, spaces, { b: [drive] })
    expect(outsideOnFor('b', all)).toEqual([drive])
    expect(all.done).toEqual(['carry:outside-on'])
    // A space that comes later is no longer pending: it starts with none switched on.
    expect(outsidePendingOff('later', all)).toBeNull()
  })

  it('while pending, a space loads every outside server but those switched off; a switch then is kept for the carry', () => {
    const before = spacePluginsSchema.parse({ version: 1, spaces: { a: { plugins: {}, off: ['claude.ai Drive'] } } })
    expect(outsidePendingOff('a', before)).toEqual(['claude.ai Drive'])
    let state = setOutsideServer(before, 'a', stripe, false)
    state = setOutsideServer(state, 'a', drive, true)
    expect(outsidePendingOff('a', state)).toEqual(['plugin:stripe:stripe'])
    expect(outsideOnFor('a', state)).toEqual([drive])
    const carried = carryOutsideOn(state, [{ id: 'a', ownRuntime: false }], { a: [slack, drive, stripe] })
    expect(outsideOnFor('a', carried)).toEqual([drive, slack])
    // Once carried, a switch changes the on list only.
    expect(setOutsideServer(carried, 'a', slack, false).spaces.a.off).toEqual(carried.spaces.a.off)
  })
})

describe('repairOutsideOn', () => {
  const slack = { name: 'claude.ai Slack', kind: 'connector' as const, url: 'https://mcp.slack.com/mcp' }
  const drive = { name: 'claude.ai Drive', kind: 'connector' as const, url: 'https://drivemcp.googleapis.com/mcp/v1' }
  const stripe = { name: 'plugin:stripe:stripe', kind: 'claude-plugin' as const, url: 'https://mcp.stripe.com' }
  // A space carried from a signed-out folder: its list holds no connector, its off list what the user had switched off.
  const carriedEmpty = () => carryOutsideOn(
    spacePluginsSchema.parse({ version: 1, spaces: { a: { plugins: {}, off: ['claude.ai Drive'] }, b: { plugins: {}, off: [] }, c: { plugins: {}, off: [] } } }),
    [{ id: 'a', ownRuntime: false }, { id: 'b', ownRuntime: false }, { id: 'c', ownRuntime: false }],
    { a: [stripe], b: [slack], c: [] },
  )

  it('switches on every known server a space without a connector lacks, never one of its off list, and marks it', () => {
    const state = repairOutsideOn(carriedEmpty(), ['a'], { a: [slack, drive, stripe] })
    expect(outsideOnFor('a', state)).toEqual([stripe, slack])
    expect(state.spaces.a.off).toEqual(['claude.ai Drive'])
    expect(outsideRepaired(state, 'a')).toBe(true)
    expect(state.done).toContain('repair:outside-signed-out:a')
    // Kept for the notice on the Plugins page until the user has seen it.
    expect(state.repaired).toEqual({ a: ['claude.ai Slack'] })
  })

  it('leaves a space with a connector on its list as it is, and marks it', () => {
    const state = repairOutsideOn(carriedEmpty(), ['b'], { b: [slack, stripe] })
    expect(outsideOnFor('b', state)).toEqual([slack])
    expect(outsideRepaired(state, 'b')).toBe(true)
    expect(state.repaired).toEqual({})
  })

  it('runs once per space: a repaired space keeps what the user switched afterwards', () => {
    const first = repairOutsideOn(carriedEmpty(), ['a'], { a: [slack] })
    const switchedOff = setOutsideServer(first, 'a', slack, false)
    const again = repairOutsideOn(switchedOff, ['a'], { a: [slack, stripe] })
    expect(outsideOnFor('a', again)).toEqual([stripe])
  })

  it('leaves a space whose servers are unknown waiting, and a space outside the set untouched', () => {
    const before = carriedEmpty()
    const state = repairOutsideOn(before, ['a'], { c: [slack] })
    expect(outsideRepaired(state, 'a')).toBe(false)
    expect(outsideOnFor('a', state)).toEqual([stripe])
    expect(outsideOnFor('c', state)).toEqual([])
    expect(outsideRepaired(state, 'c')).toBe(false)
    expect(state.done).toEqual(before.done)
  })

  it('waits for a space whose carry is still pending', () => {
    const partly = carryOutsideOn(emptySpacePlugins(), [{ id: 'a', ownRuntime: false }, { id: 'b', ownRuntime: false }], { a: [] })
    const state = repairOutsideOn(partly, ['b'], { b: [slack] })
    expect(state.spaces.b).toBeUndefined()
    expect(outsideRepaired(state, 'b')).toBe(false)
  })
})

describe('localServersOf', () => {
  const db = { name: 'db', kind: 'claude-server' as const, stdio: true as const }
  const docs = { name: 'docs', kind: 'claude-server' as const, url: 'https://docs.example/mcp' }

  it('gives a project\'s servers to the spaces on the folder that work there, else to every space on the folder', () => {
    const local = { '/work/app': [db], '/work/unknown': [docs] }
    const projects = { a: ['/work/app'], b: ['/work/other'], c: ['/work/app'] }
    const onFolder = ['a', 'b']
    expect(localServersOf('a', local, projects, onFolder)).toEqual([db, docs])
    expect(localServersOf('b', local, projects, onFolder)).toEqual([docs])
    // A space on another folder works there too, but this folder's servers are not its.
    expect(localServersOf('c', local, projects, onFolder)).toEqual([])
  })
})

describe('splitDefinition', () => {
  it('moves env and header values, a keyed URL and token arguments into the values', () => {
    const stdio = splitDefinition({ command: 'npx', args: ['-y', 'some-mcp', '--api-key', 'placeholder-1', '--mode=fast'], env: { A: 'placeholder-2' } })
    expect(stdio?.part).toEqual({ transport: 'stdio', command: 'npx', args: ['-y', 'some-mcp', '--api-key', { secret: 'arg:3' }, '--mode=fast'], env: { A: { secret: 'env:A' } } })
    expect(stdio?.values).toEqual({ 'arg:3': 'placeholder-1', 'env:A': 'placeholder-2' })
    const http = splitDefinition({ type: 'http', url: 'https://mcp.example.com/mcp?key=placeholder-3', headers: { Authorization: 'Bearer placeholder-4' } })
    expect(http?.part).toEqual({ transport: 'http', url: { secret: 'url' }, headers: { Authorization: { secret: 'header:Authorization' } } })
    expect(splitDefinition({ type: 'http', url: 'https://mcp.example.com/mcp' })?.part).toMatchObject({ url: 'https://mcp.example.com/mcp' })
    expect(splitDefinition({ type: 'weird' })).toBeNull()
  })
})

describe('importMcpServers', () => {
  let dir: string
  let registry: PluginRegistry
  let store: PluginStore
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cockpit-mcp-import-'))
    mkdirSync(join(dir, 'official', 'gmail'), { recursive: true })
    writeFileSync(join(dir, 'official', 'gmail', 'plugin.json'), JSON.stringify({ id: 'gmail', name: 'Gmail', tier: 'official', parts: { channel: { adapter: 'gmail' } } }))
    registry = new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'plugins', 'custom.json') })
    store = new PluginStore(join(dir, 'plugins'))
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({
      theme: 'auto',
      mcpServers: {
        gmail: { type: 'http', url: 'http://127.0.0.1:8765/mcp', headers: { 'X-Key': 'placeholder-a' } },
        stripe: { command: 'npx', args: ['-y', 'stripe-mcp'], env: { STRIPE_KEY: 'placeholder-b' } },
        broken: { type: 'pigeon' },
      },
    }))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const spaces = [
    { id: 'main', agent: 'atlas', ownRuntime: false },
    { id: 'shared', agent: 'atlas', ownRuntime: false },
    { id: 'sachi-space', agent: 'sachi', ownRuntime: true },
  ]
  const source = () => ({
    claudeJson: join(dir, '.claude.json'),
    agents: [{ id: 'sachi', allowed: ['qonto'], definitions: { qonto: { command: 'qonto-mcp', env: { QONTO_KEY: 'placeholder-c' } }, unused: { command: 'x' } } }],
  })

  it('makes each server a custom plugin on in the spaces that load it today, secrets in the owner-only store', async () => {
    const result = await importMcpServers(source(), spaces, { registry, store, backupsDir: join(dir, 'plugins', 'backups') })
    expect(result.imported).toEqual([
      { plugin: 'gmail-claude-config', serverName: 'gmail', spaces: ['main', 'shared'] },
      { plugin: 'stripe', serverName: 'stripe', spaces: ['main', 'shared'] },
      { plugin: 'qonto', serverName: 'qonto', spaces: ['sachi-space'] },
    ])
    expect(result.skipped).toEqual([{ serverName: 'broken', reason: expect.any(String) }])
    expect((await store.spaces()).imported).toEqual(['gmail-claude-config', 'stripe', 'qonto'])
    // No value in the manifests; all of them in connections.json, owner-only.
    const custom = readFileSync(join(dir, 'plugins', 'custom.json'), 'utf8')
    expect(custom).not.toMatch(/placeholder/)
    expect(JSON.parse(custom).plugins[0].parts.mcp).toMatchObject({ serverName: 'gmail' })
    expect(readFileSync(join(dir, 'plugins', 'connections.json'), 'utf8')).toMatch(/placeholder-a/)
    if (process.platform !== 'win32') expect(statSync(join(dir, 'plugins', 'connections.json')).mode & 0o777).toBe(0o600)
    // The config keeps what couldn't be imported, and everything else it had; a backup holds the rest.
    const left = JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8'))
    expect(left).toEqual({ theme: 'auto', mcpServers: { broken: { type: 'pigeon' } } })
    expect(JSON.parse(readFileSync(result.backup ?? '', 'utf8')).mcpServers.stripe).toBeDefined()
    if (process.platform !== 'win32') expect(statSync(result.backup ?? '').mode & 0o777).toBe(0o600)
    // The space's mcp.json gets the same servers under the same names as before.
    const service = new SpacePluginService(registry, store)
    const files = (await service.snapshot()).filesFor('main')
    expect(Object.keys(files.mcpServers).sort()).toEqual(['gmail', 'stripe'])
    expect(files.mcpServers.stripe).toEqual({ type: 'stdio', command: 'npx', args: ['-y', 'stripe-mcp'], env: { STRIPE_KEY: 'placeholder-b' } })
    expect(Object.keys((await service.snapshot()).filesFor('sachi-space').mcpServers)).toEqual(['qonto'])
  })

  it('makes no second plugin when a run was cut off before it was marked done', async () => {
    await importMcpServers(source(), spaces, { registry, store, backupsDir: join(dir, 'plugins', 'backups') })
    // As if the cockpit had stopped before writing the steps: the config still lists the servers.
    await store.updateSpaces((state) => ({ ...state, done: [] }))
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ mcpServers: { stripe: { command: 'npx', args: ['-y', 'stripe-mcp'], env: { STRIPE_KEY: 'placeholder-b' } } } }))
    await importMcpServers(source(), spaces, { registry, store, backupsDir: join(dir, 'plugins', 'backups') })
    expect((await registry.custom()).map((m) => m.id).sort()).toEqual(['gmail-claude-config', 'qonto', 'stripe'])
  })

  it('changes nothing when it runs again', async () => {
    await importMcpServers(source(), spaces, { registry, store, backupsDir: join(dir, 'plugins', 'backups') })
    const before = ['custom.json', 'connections.json', 'spaces.json'].map((f) => readFileSync(join(dir, 'plugins', f), 'utf8'))
    const again = await importMcpServers(source(), spaces, { registry, store, backupsDir: join(dir, 'plugins', 'backups') })
    expect(again).toEqual({ imported: [], skipped: [], backup: null })
    expect(['custom.json', 'connections.json', 'spaces.json'].map((f) => readFileSync(join(dir, 'plugins', f), 'utf8'))).toEqual(before)
    expect(readdirSync(join(dir, 'plugins', 'backups'))).toHaveLength(1)
  })
})

describe('the cockpit\'s own sign-in for remote servers', () => {
  let dir: string
  let registry: PluginRegistry
  let store: PluginStore
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cockpit-require-sign-in-'))
    mkdirSync(join(dir, 'official'), { recursive: true })
    registry = new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'plugins', 'custom.json') })
    store = new PluginStore(join(dir, 'plugins'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('needsCockpitSignIn: a remote Streamable HTTP server without a key of its own, nothing else', () => {
    const http = (url: string, headers: Record<string, unknown> = {}) => manifest({ id: 'x', name: 'X', tier: 'custom', parts: { mcp: { transport: 'http', url, headers } } })
    expect(needsCockpitSignIn(http('https://mcp.example.com/mcp'))).toBe(true)
    expect(needsCockpitSignIn(http('https://mcp.example.com/mcp', { Authorization: { secret: 'header:Authorization' } }))).toBe(false)
    expect(needsCockpitSignIn(http('http://127.0.0.1:3101/mcp'))).toBe(false)
    expect(needsCockpitSignIn(http('http://localhost:3101/mcp'))).toBe(false)
    expect(needsCockpitSignIn(manifest({ id: 'x', name: 'X', tier: 'custom', parts: { mcp: { transport: 'http', url: { secret: 'url' }, headers: {} } } }))).toBe(false)
    expect(needsCockpitSignIn(manifest({ id: 'x', name: 'X', tier: 'custom', parts: { mcp: { transport: 'sse', url: 'https://mcp.example.com/sse', headers: {} } } }))).toBe(false)
    expect(needsCockpitSignIn(manifest({ id: 'x', name: 'X', tier: 'custom', auth: { kind: 'mcp-oauth' }, parts: { mcp: { transport: 'http', url: 'https://mcp.example.com/mcp', headers: {} } } }))).toBe(false)
    expect(needsCockpitSignIn(lookup)).toBe(false)
  })

  it('the import signs a remote server without a key in through the cockpit: it stays out of the space until signed in', async () => {
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ mcpServers: {
      voice: { type: 'http', url: 'https://mcp.example.com/mcp' },
      keyed: { type: 'http', url: 'https://keyed.example.com/mcp', headers: { Authorization: 'Bearer placeholder' } },
    } }))
    await importMcpServers({ claudeJson: join(dir, '.claude.json'), agents: [] }, [{ id: 'main', agent: null, ownRuntime: false }], { registry, store, backupsDir: join(dir, 'plugins', 'backups') })
    expect((await registry.get('voice'))?.auth).toEqual({ kind: 'mcp-oauth', scopes: [] })
    expect((await registry.get('keyed'))?.auth).toBeUndefined()
    const files = (await new SpacePluginService(registry, store, { RELAY: 'http://127.0.0.1:4317/mcp-relay' }).snapshot()).filesFor('main')
    expect(Object.keys(files.mcpServers)).toEqual(['keyed'])
    expect(files.problems).toContain('voice: no sign-in picked for this space')
  })

  it('moves the remote servers imported before onto the cockpit\'s sign-in, once, and keeps them on in their spaces', async () => {
    await registry.addCustom({ id: 'voice', name: 'voice', parts: { mcp: { transport: 'http', serverName: 'voice', url: 'https://mcp.example.com/mcp', headers: {} } } })
    await registry.addCustom({ id: 'local', name: 'local', parts: { mcp: { transport: 'http', url: 'http://127.0.0.1:3101/mcp', headers: {} } } })
    await store.updateSpaces((state) => setPlugin(state, 'main', 'voice', { connections: [] }))
    const service = new SpacePluginService(registry, store)
    expect(await service.requireCockpitSignIn()).toEqual(['voice'])
    expect((await registry.get('voice'))?.auth?.kind).toBe('mcp-oauth')
    expect((await registry.get('local'))?.auth).toBeUndefined()
    expect((await store.spaces()).spaces.main.plugins.voice).toEqual({ connections: [] })
    // a second run changes nothing, also for a server added since by hand
    await registry.addCustom({ id: 'later', name: 'later', parts: { mcp: { transport: 'http', url: 'https://later.example.com/mcp', headers: {} } } })
    expect(await service.requireCockpitSignIn()).toEqual([])
    expect((await registry.get('later'))?.auth).toBeUndefined()
  })
})

describe('SpacePluginService.setup', () => {
  it('carries the cockpit-wide switches an older cockpit kept over to every space, once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-space-setup-'))
    try {
      mkdirSync(join(dir, 'official', 'time'), { recursive: true })
      writeFileSync(join(dir, 'official', 'time', 'plugin.json'), JSON.stringify({ id: 'time', name: 'Time', tier: 'official', parts: { pane: { builtin: 'time' } } }))
      mkdirSync(join(dir, 'official', 'note'), { recursive: true })
      writeFileSync(join(dir, 'official', 'note', 'plugin.json'), JSON.stringify({ id: 'note', name: 'Note', tier: 'official', defaultEnabled: true, parts: { pane: { builtin: 'note' } } }))
      const registry = new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'p', 'custom.json') })
      const store = new PluginStore(join(dir, 'p'))
      const service = new SpacePluginService(registry, store)
      const spaces = [{ id: 'a', agent: null, ownRuntime: false }, { id: 'b', agent: null, ownRuntime: false }]
      const source = { claudeJson: join(dir, 'missing.json'), agents: [] }
      await service.setup(spaces, { time: true, note: false }, source, join(dir, 'backups'))
      expect((await store.spaces()).spaces).toEqual({ a: { plugins: { time: { connections: [] } }, off: [], projectOff: [] }, b: { plugins: { time: { connections: [] } }, off: [], projectOff: [] } })
      expect((await store.spaces()).imported).toEqual([])
      await service.setPlugin('a', 'time', false)
      await service.setup(spaces, { time: true }, source, join(dir, 'backups'))
      expect(await service.enabled('a', 'time')).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('SpacePluginService carries the outside servers on today over, once per space', () => {
  const slack = { name: 'claude.ai Slack', kind: 'connector' as const, url: 'https://mcp.slack.com/mcp' }
  const drive = { name: 'claude.ai Drive', kind: 'connector' as const, url: 'https://drivemcp.googleapis.com/mcp/v1' }
  const stripe = { name: 'plugin:stripe:stripe', kind: 'claude-plugin' as const, url: 'https://mcp.stripe.com' }

  it('respects the off lists, gives an own runtime none, and leaves servers that appear later off', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-outside-carry-'))
    try {
      const registry = new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'p', 'custom.json') })
      const store = new PluginStore(join(dir, 'p'))
      await store.updateSpaces((state) => ({ ...state, spaces: { a: { plugins: {}, off: ['claude.ai Drive'], projectOff: [] } } }))
      const service = new SpacePluginService(registry, store)
      const spaces = [{ id: 'a', agent: null, ownRuntime: false }, { id: 'b', agent: 'kira', ownRuntime: true }]
      const source = { claudeJson: join(dir, 'missing.json'), agents: [] }
      let known: OutsideOn[] | null = null
      const asked: string[] = []
      const outside = async (space: { id: string }) => { asked.push(space.id); return known }
      await service.setup(spaces, {}, source, join(dir, 'backups'))
      // Claude Code could not be asked: nothing is carried, and the step waits for a later try.
      expect(await service.carryOutside(spaces, outside)).toBe(false)
      expect((await store.spaces()).spaces.a.on).toBeUndefined()
      known = [slack, drive, stripe]
      expect(await service.carryOutside(spaces, outside)).toBe(true)
      const state = await store.spaces()
      expect(state.spaces.a.on).toEqual([slack, stripe])
      expect(state.spaces.b.on).toEqual([])
      expect((await service.snapshot()).filesFor('a').outsideOn).toEqual([slack, stripe])
      // Once only: a server that appears later stays off.
      known = [slack, drive, stripe, { name: 'claude.ai New', kind: 'connector' as const, url: 'https://new.example/mcp' }]
      asked.length = 0
      expect(await service.carryOutside(spaces, outside)).toBe(true)
      expect(asked).toEqual([])
      expect((await store.spaces()).spaces.a.on).toEqual([slack, stripe])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('asks for every pending space at once, not one after the other, and never at setup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-outside-parallel-'))
    try {
      const store = new PluginStore(join(dir, 'p'))
      const service = new SpacePluginService(new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'p', 'custom.json') }), store)
      const spaces = [{ id: 'a', agent: null, ownRuntime: false }, { id: 'b', agent: null, ownRuntime: false }]
      await service.setup(spaces, {}, { claudeJson: join(dir, 'missing.json'), agents: [] }, join(dir, 'backups'))
      expect((await store.spaces()).done).not.toContain('carry:outside-on')
      const asked: string[] = []
      let answer: (servers: OutsideOn[] | null) => void = () => {}
      const gate = new Promise<OutsideOn[] | null>((resolve) => { answer = resolve })
      const carrying = service.carryOutside(spaces, (space) => { asked.push(space.id); return gate })
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(asked).toEqual(['a', 'b'])
      answer([slack])
      expect(await carrying).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('starts a new space with no outside server, whether or not the carry is done', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-outside-new-space-'))
    try {
      const store = new PluginStore(join(dir, 'p'))
      const service = new SpacePluginService(new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'p', 'custom.json') }), store)
      await service.adoptSpace('new', 'main')
      const files = (await service.snapshot()).filesFor('new')
      expect(files.pendingOff).toBeUndefined()
      expect(files.outsideOn).toEqual([])
      expect(await service.carryOutside([{ id: 'new', agent: null, ownRuntime: false }], async () => [slack])).toBe(true)
      expect((await service.snapshot()).filesFor('new').outsideOn).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('gives a space whose carry is pending the servers switched off, and none once carried', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-outside-pending-'))
    try {
      const store = new PluginStore(join(dir, 'p'))
      await store.updateSpaces((state) => ({ ...state, spaces: { a: { plugins: {}, off: ['claude.ai Drive'], projectOff: [] } } }))
      const service = new SpacePluginService(new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'p', 'custom.json') }), store)
      expect((await service.snapshot()).filesFor('a').pendingOff).toEqual(['claude.ai Drive'])
      expect(await service.carryOutside([{ id: 'a', agent: null, ownRuntime: false }], async () => [slack, drive])).toBe(true)
      const files = (await service.snapshot()).filesFor('a')
      expect(files.pendingOff).toBeUndefined()
      expect(files.outsideOn).toEqual([slack])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports an outside server on without a known address among the space\'s problems', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-outside-problem-'))
    try {
      const store = new PluginStore(join(dir, 'p'))
      const service = new SpacePluginService(new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'p', 'custom.json') }), store)
      await service.setOutside('a', { name: 'claude.ai Drive', kind: 'connector' }, true)
      expect((await service.snapshot()).filesFor('a').problems).toEqual(['claude.ai Drive: left out, the cockpit does not know its address; switch it off and on again in Settings › Plugins'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('outside servers and Codex', () => {
  it('reads the connector and Claude Code plugin names from claude mcp list', () => {
    const out = 'Checking MCP server health…\n\nclaude.ai Slack: https://mcp.slack.example/mcp - ✔ Connected\nplugin:stripe:stripe: https://mcp.stripe.example (HTTP) - ! Needs authentication\nlocal: npx x - ✔ Connected\n'
    expect(parseMcpList(out)).toEqual([
      { name: 'claude.ai Slack', kind: 'connector', url: 'https://mcp.slack.example/mcp' },
      { name: 'plugin:stripe:stripe', kind: 'claude-plugin', url: 'https://mcp.stripe.example' },
      { name: 'local', kind: 'claude-server', command: 'npx x' },
    ])
  })

  it('reads each server\'s address or command from the lines Claude Code 2.1 prints', () => {
    const out = [
      'Checking MCP server health…',
      '',
      'claude.ai Slack: https://mcp.slack.com/mcp - ✔ Connected',
      'claude.ai Google Drive: https://drivemcp.googleapis.com/mcp/v1 - ! Needs authentication',
      'claude.ai Old: https://old.example/sse (SSE) - ✘ Failed to connect — SSE error: getaddrinfo ENOTFOUND old.example',
      'plugin:stripe:stripe: https://mcp.stripe.com (HTTP) - ! Needs authentication',
      'plugin:fmt:fmt: node /opt/fmt - x/server.js --port 1 - ✔ Connected',
      'plugin:dead:dead: npx dead-mcp - ✘ Failed to connect — CONNECTION_CLOSED: Connection closed',
      'mystdio: node -e 1 - ✘ Failed to connect — CONNECTION_CLOSED: Connection closed',
      'myhttp: https://example.invalid/mcp (HTTP) - ✘ Failed to connect',
    ].join('\n')
    expect(parseMcpList(out)).toEqual([
      { name: 'claude.ai Slack', kind: 'connector', url: 'https://mcp.slack.com/mcp' },
      { name: 'claude.ai Google Drive', kind: 'connector', url: 'https://drivemcp.googleapis.com/mcp/v1' },
      { name: 'claude.ai Old', kind: 'connector', url: 'https://old.example/sse' },
      { name: 'plugin:stripe:stripe', kind: 'claude-plugin', url: 'https://mcp.stripe.com' },
      { name: 'plugin:fmt:fmt', kind: 'claude-plugin', command: 'node /opt/fmt - x/server.js --port 1' },
      { name: 'plugin:dead:dead', kind: 'claude-plugin', command: 'npx dead-mcp' },
      { name: 'mystdio', kind: 'claude-server', command: 'node -e 1' },
      { name: 'myhttp', kind: 'claude-server', url: 'https://example.invalid/mcp' },
    ])
  })

  it('reads the servers a folder\'s .claude.json keeps per project (claude mcp add, local scope)', () => {
    const configDir = mkdtempSync(join(tmpdir(), 'cockpit-outside-local-'))
    try {
      expect(readLocalServers(configDir)).toEqual({})
      writeFileSync(join(configDir, '.claude.json'), JSON.stringify({
        mcpServers: { user: { command: 'user-mcp' } },
        projects: {
          '/work/app': { mcpServers: { db: { command: 'db-mcp', env: { KEY: 'placeholder' } }, docs: { type: 'http', url: 'https://docs.example/mcp' } } },
          '/work/empty': { allowedTools: [] },
          '/work/odd': { mcpServers: { broken: { type: 'stdio' } } },
        },
      }))
      expect(readLocalServers(configDir)).toEqual({
        '/work/app': [{ name: 'db', kind: 'claude-server', command: 'db-mcp' }, { name: 'docs', kind: 'claude-server', url: 'https://docs.example/mcp' }],
      })
    } finally {
      rmSync(configDir, { recursive: true, force: true })
    }
  })

  it('knows the cockpit\'s own servers apart: the brain, its session tools and its relay', () => {
    const origin = 'http://127.0.0.1:4317'
    expect(isCockpitOwn({ name: 'eml_brain', kind: 'claude-server', url: 'http://127.0.0.1:9999/mcp' }, origin)).toBe(true)
    expect(isCockpitOwn({ name: 'cockpit', kind: 'claude-server', command: 'x' }, origin)).toBe(true)
    expect(isCockpitOwn({ name: 'whatsapp', kind: 'claude-server', url: 'http://127.0.0.1:4317/mcp-relay/plugin/whatsapp' }, origin)).toBe(true)
    expect(isCockpitOwn({ name: 'claude.ai Slack', kind: 'connector', url: 'https://mcp.slack.com/mcp' }, origin)).toBe(false)
    expect(isCockpitOwn({ name: 'other', kind: 'claude-server', url: 'http://127.0.0.1:5000/mcp' }, origin)).toBe(false)
  })

  it('switches an outside server on with its address, a stdio one by its name', () => {
    expect(asOutsideOn({ name: 'claude.ai Slack', kind: 'connector', url: 'https://mcp.slack.com/mcp' })).toEqual({ name: 'claude.ai Slack', kind: 'connector', url: 'https://mcp.slack.com/mcp' })
    expect(asOutsideOn({ name: 'plugin:fmt:fmt', kind: 'claude-plugin', command: 'node fmt.js' })).toEqual({ name: 'plugin:fmt:fmt', kind: 'claude-plugin', stdio: true })
    expect(asOutsideOn({ name: 'claude.ai X', kind: 'connector' })).toEqual({ name: 'claude.ai X', kind: 'connector' })
  })

  it('asks Claude Code once per folder, in that folder, and keeps an empty answer too', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'cockpit-outside-folder-'))
    try {
      // Run as `<node> mcp list` in the folder: node runs the folder's file `mcp`, which counts the calls and prints nothing.
      writeFileSync(join(configDir, 'mcp'), "require('fs').appendFileSync('calls', process.env.CLAUDE_CONFIG_DIR + '\\n')")
      const servers = new OutsideServers({ bin: process.execPath, configDir })
      expect(await Promise.all([servers.known(), servers.known()])).toEqual([[], []])
      expect(await servers.known()).toEqual([])
      expect(readFileSync(join(configDir, 'calls'), 'utf8').trim().split('\n')).toEqual([configDir])
    } finally {
      rmSync(configDir, { recursive: true, force: true })
    }
  })

  it('gives up on a Claude Code that does not answer in time: unknown, asked again next time', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'cockpit-outside-slow-'))
    try {
      writeFileSync(join(configDir, 'mcp'), 'setTimeout(() => {}, 10_000)')
      const servers = new OutsideServers({ bin: process.execPath, configDir, timeoutMs: 200 })
      const started = Date.now()
      expect(await servers.known()).toBeNull()
      expect(Date.now() - started).toBeLessThan(5_000)
    } finally {
      rmSync(configDir, { recursive: true, force: true })
    }
  })

  it('tells a list Claude Code could not give apart from an empty one', async () => {
    const failing = new OutsideServers({ bin: join(tmpdir(), 'no-such-claude-binary'), configDir: tmpdir() })
    expect(await failing.known()).toBeNull()
    expect(await failing.list()).toEqual([])
  })

  it('reads them per space from the Claude folder its runtime names, and from no folder for a space without one', () => {
    const opened: string[] = []
    const of = outsideServersPerSpace((configDir) => { opened.push(configDir); return new OutsideServers({ bin: 'claude', configDir }) })
    const atlas = of({ runtime: { configDirs: { claude: '/agents/atlas/claude' } } })
    const kira = of({ runtime: { configDirs: { claude: '/agents/kira/claude' } } })
    expect(kira).not.toBe(atlas)
    expect(of({ runtime: { configDirs: { claude: '/agents/kira/claude' } } })).toBe(kira)
    // A space without a runtime, or a runtime without a Claude Code folder, reads none: there is no home folder.
    expect(of({ runtime: null })).toBeNull()
    expect(of({ runtime: { configDirs: {} } })).toBeNull()
    expect(opened).toEqual(['/agents/atlas/claude', '/agents/kira/claude'])
  })

  it('writes each server once, off, a second entry for another fill, and switches a space on by name', () => {
    const a = { type: 'stdio' as const, command: 'q', args: [], env: { K: 'placeholder-1' } }
    const b = { ...a, env: { K: 'placeholder-2' } }
    const { tables, names } = codexPluginTables({ one: { qonto: a }, two: { qonto: b, web: { type: 'sse', url: 'https://x.example', headers: {} } } })
    expect(tables.map((t) => t.header)).toEqual(['mcp_servers.qonto', 'mcp_servers.qonto_2'])
    expect(tables[0].lines).toContain('enabled = false')
    expect(names).toEqual({ one: ['qonto'], two: ['qonto_2'] })
    expect(codexPluginArgs(names.two)).toEqual(['--config', 'mcp_servers.qonto_2.enabled=true'])
  })

  it('passes a stdio server no session variable, and a caller entry the session\'s token and id as headers from its env', () => {
    const caller = { type: 'http' as const, url: 'http://127.0.0.1:4317/mcp-relay/plugin/whatsapp', headers: { 'x-eml-relay-key': 'placeholder-key' }, caller: true as const }
    const { tables } = codexPluginTables({ one: { lookup: { type: 'stdio', command: 'node', args: ['lookup-mcp.cjs'], env: {} }, whatsapp: caller, web: { type: 'http', url: 'https://x.example', headers: {} } } })
    expect(tables.some((t) => t.lines.some((line) => line.startsWith('env_vars')))).toBe(false)
    expect(tables.find((t) => t.header === 'mcp_servers.whatsapp')?.lines).toEqual([
      'url = "http://127.0.0.1:4317/mcp-relay/plugin/whatsapp"',
      'http_headers = { "x-eml-relay-key" = "placeholder-key" }',
      'env_http_headers = { "x-cockpit-mcp-token" = "COCKPIT_MCP_TOKEN", "x-eml-session" = "COCKPIT_SESSION_ID" }',
      'enabled = false',
    ])
    expect(tables.find((t) => t.header === 'mcp_servers.web')?.lines.some((line) => line.startsWith('env_http_headers'))).toBe(false)
  })
})

describe('a plugin that needs its caller', () => {
  const whatsapp = (() => {
    const result = readManifest({ id: 'whatsapp', name: 'WhatsApp', tier: 'official', parts: { mcp: { transport: 'stdio', shared: true, caller: true, command: '${NODE}', args: ['${COCKPIT_DIST}/whatsapp-mcp.cjs'] } } }, 'official')
    if (!result.ok) throw new Error(result.reason)
    return result.manifest
  })()
  const state = setPlugin(emptySpacePlugins(), 'a', 'whatsapp', { connections: ['whatsapp-1'] })
  const vars = { NODE: '/bin/node', COCKPIT_DIST: '/dist', RELAY: 'http://127.0.0.1:4317/mcp-relay' }

  it('declares it on a shared stdio part only, with secrets or without', () => {
    const part = (mcp: Record<string, unknown>) => readManifest({ id: 'p', name: 'P', tier: 'official', parts: { mcp } }, 'official')
    expect(part({ transport: 'stdio', caller: true, command: 'p-mcp' })).toEqual({ ok: false, reason: 'a part that needs its caller runs shared: set shared' })
    expect(part({ transport: 'http', caller: true, url: 'https://x.example/mcp' }).ok).toBe(false)
    expect(part({ transport: 'stdio', shared: true, caller: true, command: 'p-mcp', env: { KEY: { secret: 'key' } } }).ok).toBe(true)
    expect(part({ transport: 'stdio', shared: true, caller: true, command: 'p-mcp' }).ok).toBe(true)
  })

  it('runs once for the plugin only without secrets (runsPerPlugin)', () => {
    const stdio = (extra: Record<string, unknown>) => ({ transport: 'stdio' as const, shared: true, command: 'p-mcp', args: [], env: {}, ...extra })
    expect(runsPerPlugin(stdio({ caller: true }))).toBe(true)
    expect(runsPerPlugin(stdio({ caller: true, env: { KEY: { secret: 'key' } } }))).toBe(false)
    expect(runsPerPlugin(stdio({}))).toBe(false)
    expect(runsPerPlugin({ transport: 'http', url: 'https://x.example/mcp', headers: {} })).toBe(false)
  })

  it('is for an official plugin only: a custom or dev plugin may not declare it', () => {
    for (const tier of ['custom', 'dev'] as const) {
      expect(readManifest({ id: 'p', name: 'P', tier, parts: { mcp: { transport: 'stdio', shared: true, caller: true, command: 'p-mcp' } } }, tier))
        .toEqual({ ok: false, reason: `only an official plugin may need its caller, not a ${tier} one` })
    }
  })

  it('reaches the one process of the plugin through the relay, marked to carry the caller', () => {
    expect(mcpServersFor('a', state, [whatsapp], [], vars, (id) => `key-${id}`)).toEqual({
      servers: { whatsapp: { type: 'http', url: 'http://127.0.0.1:4317/mcp-relay/plugin/whatsapp', headers: { 'x-eml-relay-key': 'key-plugin/whatsapp' }, caller: true } },
      problems: [],
    })
    expect(mcpServersFor('b', state, [whatsapp], [], vars, (id) => `key-${id}`).servers).toEqual({})
  })

  it('is left out when another plugin already serves its server name in the space', () => {
    const other = manifest({ id: 'chat-app', name: 'Chat app', tier: 'custom', parts: { mcp: { transport: 'stdio', serverName: 'whatsapp', command: 'chat-mcp' } } })
    const both = setPlugin(state, 'a', 'chat-app', { connections: [] })
    expect(mcpServersFor('a', both, [other, whatsapp], [], vars, (id) => `key-${id}`)).toEqual({
      servers: { whatsapp: { type: 'stdio', command: 'chat-mcp', args: [], env: {} } },
      problems: ['WhatsApp: left out, chat-app serves whatsapp here'],
    })
  })

  it('is left out, never run per session, where the cockpit has no relay', () => {
    const { RELAY: _relay, ...noRelay } = vars
    const without = { servers: {}, problems: ['WhatsApp: left out, it needs the cockpit\'s relay'] }
    expect(mcpServersFor('a', state, [whatsapp], [], noRelay, (id) => `key-${id}`)).toEqual(without)
    expect(mcpServersFor('a', state, [whatsapp], [], vars)).toEqual(without)
  })

  it('reaches the process of each sign-in through the relay, marked to carry the caller, when the part takes secrets', () => {
    const slack = (() => {
      const result = readManifest({ id: 'slack', name: 'Slack', tier: 'official', parts: { mcp: { transport: 'stdio', shared: true, caller: true, command: '${NODE}', args: ['${COCKPIT_DIST}/slack-mcp.cjs'], env: { SLACK_USER_TOKEN: { secret: 'userToken' } } } }, auth: { kind: 'token' } }, 'official')
      if (!result.ok) throw new Error(result.reason)
      return result.manifest
    })()
    const work = { id: 'slack-work', plugin: 'slack', label: 'Work', slug: 'work', values: { userToken: 'placeholder-token' } }
    const team = { id: 'slack-team', plugin: 'slack', label: 'Team', values: { userToken: 'placeholder-token-2' } }
    const picked = setPlugin(state, 'a', 'slack', { connections: ['slack-team', 'slack-work'] })
    expect(mcpServersFor('a', picked, [slack, whatsapp], [work, team], vars, (id) => `key-${id}`)).toEqual({
      servers: {
        slack: { type: 'http', url: 'http://127.0.0.1:4317/mcp-relay/slack-team', headers: { 'x-eml-relay-key': 'key-slack-team' }, caller: true },
        'slack-work': { type: 'http', url: 'http://127.0.0.1:4317/mcp-relay/slack-work', headers: { 'x-eml-relay-key': 'key-slack-work' }, caller: true },
        whatsapp: { type: 'http', url: 'http://127.0.0.1:4317/mcp-relay/plugin/whatsapp', headers: { 'x-eml-relay-key': 'key-plugin/whatsapp' }, caller: true },
      },
      problems: [],
    })
    const { RELAY: _relay, ...noRelay } = vars
    const without = { servers: {}, problems: ['Slack: left out, it needs the cockpit\'s relay'] }
    expect(mcpServersFor('a', picked, [slack], [work, team], noRelay, (id) => `key-${id}`)).toEqual(without)
    expect(mcpServersFor('a', picked, [slack], [work, team], vars)).toEqual(without)
    expect(mcpServersFor('a', setPlugin(state, 'a', 'slack', { connections: [] }), [slack], [work], vars, (id) => `key-${id}`))
      .toEqual({ servers: {}, problems: ['Slack: no sign-in picked for this space'] })
  })

  it('gets the session\'s headers from its env in Codex and Qwen Code on a sign-in\'s relay address too', () => {
    const caller = { type: 'http' as const, url: 'http://127.0.0.1:4317/mcp-relay/slack-work', headers: { 'x-eml-relay-key': 'placeholder-key' }, caller: true as const }
    expect(qwenPluginEntries({ a: { slack: caller } }).servers).toEqual({
      slack: { httpUrl: caller.url, headers: { 'x-eml-relay-key': 'placeholder-key', 'x-cockpit-mcp-token': '${COCKPIT_MCP_TOKEN}', 'x-eml-session': '${COCKPIT_SESSION_ID}' } },
    })
    expect(codexPluginTables({ a: { slack: caller } }).tables[0].lines).toContain('env_http_headers = { "x-cockpit-mcp-token" = "COCKPIT_MCP_TOKEN", "x-eml-session" = "COCKPIT_SESSION_ID" }')
  })

  it('gets the session\'s headers from its env in Qwen Code, and only a caller entry does', () => {
    const caller = { type: 'http' as const, url: 'http://127.0.0.1:4317/mcp-relay/plugin/whatsapp', headers: { 'x-eml-relay-key': 'placeholder-key' }, caller: true as const }
    const relayed = { type: 'http' as const, url: 'http://127.0.0.1:4317/mcp-relay/mp', headers: { 'x-eml-relay-key': 'placeholder-2' } }
    expect(qwenPluginEntries({ a: { whatsapp: caller, mixpanel: relayed } }).servers).toEqual({
      whatsapp: { httpUrl: caller.url, headers: { 'x-eml-relay-key': 'placeholder-key', 'x-cockpit-mcp-token': '${COCKPIT_MCP_TOKEN}', 'x-eml-session': '${COCKPIT_SESSION_ID}' } },
      mixpanel: { httpUrl: relayed.url, headers: relayed.headers },
    })
  })
})

describe('the channel bridge accounts', () => {
  const gmail = (() => {
    const result = readManifest({ id: 'gmail', name: 'Gmail', tier: 'official', parts: { channel: { adapter: 'gmail' } }, auth: { kind: 'google-oauth' } }, 'official')
    if (!result.ok) throw new Error(result.reason)
    return result.manifest
  })()
  const work = { id: 'work-mail', plugin: 'gmail', label: 'Work', values: { address: 'me@work.example', credentialsFile: '/c', tokenFile: '/t' } }
  const home = { id: 'home-mail', plugin: 'gmail', label: 'Home', values: { address: 'me@home.example', credentialsFile: '/c2', tokenFile: '/t2' } }

  it('makes one account per connection, on in every space that picked it, leaving out spaces without a token', async () => {
    const { bridgeAccountsFor } = await import('../src/domain/space-plugins.js')
    let state = setPlugin(emptySpacePlugins(), 'main', 'gmail', { connections: ['work-mail'] })
    state = setPlugin(state, 'eml', 'gmail', { connections: ['work-mail'] })
    state = setPlugin(state, 'shared', 'gmail', { connections: ['work-mail'] })
    state = setPlugin(state, 'private', 'gmail', { connections: [] })
    const { accounts, problems } = bridgeAccountsFor(state, [gmail], [work, home], ['main', 'eml', 'private'])
    expect(accounts).toEqual([{ type: 'gmail', accountId: 'work-mail', spaces: ['eml', 'main'], address: 'me@work.example', credentialsFile: '/c', tokenFile: '/t' }])
    expect(problems).toHaveLength(2)
    // The channel part switched off for every space: no account at all.
    expect(bridgeAccountsFor({ ...state, partsOff: { gmail: ['channel'] } }, [gmail], [work], ['main']).accounts).toEqual([])
    // A sign-in for the mcp part only (a service account) is no bridge account.
    expect(bridgeAccountsFor(state, [gmail], [{ ...work, parts: ['mcp' as const] }], ['main']).accounts).toEqual([])
    const mcpOnly = setPlugin(emptySpacePlugins(), 'eml', 'gmail', { connections: ['work-mail'] })
    expect(bridgeAccountsFor(mcpOnly, [gmail], [{ ...work, parts: ['mcp' as const] }], []).problems).toEqual([])
  })

  it('makes an account of a device-link sign-in also before a space picked it, so it can be linked', async () => {
    const { bridgeAccountsFor } = await import('../src/domain/space-plugins.js')
    const read = readManifest({ id: 'whatsapp', name: 'WhatsApp', tier: 'official', parts: { channel: { adapter: 'whatsapp' } }, auth: { kind: 'device-link' } }, 'official')
    if (!read.ok) throw new Error(read.reason)
    const phone = { id: 'whatsapp-1', plugin: 'whatsapp', label: 'Shop phone', values: {} }
    expect(bridgeAccountsFor(emptySpacePlugins(), [read.manifest, gmail], [phone, work], ['main']).accounts).toEqual([{ type: 'whatsapp', accountId: 'whatsapp-1', spaces: [] }])
    const on = setPlugin(emptySpacePlugins(), 'main', 'whatsapp', { connections: ['whatsapp-1'] })
    expect(bridgeAccountsFor(on, [read.manifest], [phone], ['main']).accounts).toEqual([{ type: 'whatsapp', accountId: 'whatsapp-1', spaces: ['main'] }])
    expect(bridgeAccountsFor({ ...on, partsOff: { whatsapp: ['channel'] } }, [read.manifest], [phone], ['main']).accounts).toEqual([])
  })

  it('turns the accounts file of an older cockpit into connections once, keeping each account id', async () => {
    const { importBridgeAccounts, writeBridgeAccounts } = await import('../src/infrastructure/plugins/bridge-accounts.js')
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-bridge-accounts-'))
    try {
      const file = join(dir, 'accounts.json')
      writeFileSync(file, JSON.stringify([{ type: 'gmail', accountId: 'home-mail', space: 'main', address: 'me@home.example', credentialsFile: '/c2', tokenFile: '/t2' }]))
      const store = new PluginStore(join(dir, 'plugins'))
      expect(await importBridgeAccounts(file, store, join(dir, 'backups'))).toEqual({ imported: ['home-mail'], problem: null })
      expect(await importBridgeAccounts(file, store, join(dir, 'backups'))).toEqual({ imported: [], problem: null })
      expect(await store.connections()).toEqual([{ ...home, label: 'me@home.example' }])
      expect((await store.spaces()).spaces.main.plugins.gmail).toEqual({ connections: ['home-mail'] })
      expect(readdirSync(join(dir, 'backups'))).toHaveLength(1)
      // Written by the cockpit from then on: unchanged is no change, none removes the file.
      const accounts = [{ type: 'gmail', accountId: 'home-mail', spaces: ['main'], address: 'me@home.example' }]
      expect(await writeBridgeAccounts(file, accounts)).toBe(true)
      expect(await writeBridgeAccounts(file, accounts)).toBe(false)
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(await writeBridgeAccounts(file, [])).toBe(true)
      expect(readdirSync(dir)).not.toContain('accounts.json')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('an older cockpit\'s accounts file, when it is not as expected', () => {
  it('leaves a file it cannot read as it is and takes it over only once it can', async () => {
    const { importBridgeAccounts, ownsBridgeAccounts } = await import('../src/infrastructure/plugins/bridge-accounts.js')
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-bridge-accounts-broken-'))
    try {
      const file = join(dir, 'accounts.json')
      writeFileSync(file, '[{ "type": "gmail", }]')
      const store = new PluginStore(join(dir, 'plugins'))
      expect(await importBridgeAccounts(file, store, join(dir, 'backups'))).toMatchObject({ imported: [], problem: expect.stringContaining('not JSON') })
      expect(await ownsBridgeAccounts(store)).toBe(false)
      expect(readFileSync(file, 'utf8')).toBe('[{ "type": "gmail", }]')
      writeFileSync(file, JSON.stringify([{ type: 'gmail', accountId: 'Work_Mail', space: 'main', address: 'me@work.example' }]))
      expect(await importBridgeAccounts(file, store, join(dir, 'backups'))).toEqual({ imported: ['gmail-work-mail'], problem: null })
      expect(await ownsBridgeAccounts(store)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps an account id of another form as the bridge account id, so its cursors carry on', async () => {
    const { bridgeAccountsFor } = await import('../src/domain/space-plugins.js')
    const gmail = (() => { const r = readManifest({ id: 'gmail', name: 'Gmail', tier: 'official', parts: { channel: { adapter: 'gmail' } } }, 'official'); if (!r.ok) throw new Error(r.reason); return r.manifest })()
    const state = setPlugin(emptySpacePlugins(), 'main', 'gmail', { connections: ['gmail-work-mail'] })
    const connection = { id: 'gmail-work-mail', accountId: 'Work_Mail', plugin: 'gmail', label: 'Work', values: { address: 'me@work.example' } }
    expect(bridgeAccountsFor(state, [gmail], [connection], ['main']).accounts).toEqual([{ type: 'gmail', accountId: 'Work_Mail', spaces: ['main'], address: 'me@work.example' }])
  })

  it('counts a missing file as nothing to import', async () => {
    const { importBridgeAccounts, ownsBridgeAccounts } = await import('../src/infrastructure/plugins/bridge-accounts.js')
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-bridge-accounts-none-'))
    try {
      const store = new PluginStore(join(dir, 'plugins'))
      expect(await importBridgeAccounts(join(dir, 'accounts.json'), store, join(dir, 'backups'))).toEqual({ imported: [], problem: null })
      expect(await ownsBridgeAccounts(store)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('several sign-ins and name clashes', () => {
  it('reads an older file with one connection per space', async () => {
    const { spacePluginsSchema } = await import('../src/domain/space-plugins.js')
    const state = spacePluginsSchema.parse({ version: 1, spaces: { a: { plugins: { x: { connection: 'c1' }, y: { connection: null } } } } })
    expect(state.spaces.a.plugins).toEqual({ x: { connections: ['c1'] }, y: { connections: [] } })
  })

  it('lets an official plugin keep its server name: an imported server of that name stays out', () => {
    const official = (() => { const r = readManifest({ id: 'gmail', name: 'Gmail', tier: 'official', parts: { mcp: { transport: 'stdio', command: '${NODE}', args: ['${COCKPIT_DIST}/gmail-mcp.cjs'], env: { T: { secret: 'tokenFile' } } } } }, 'official'); if (!r.ok) throw new Error(r.reason); return r.manifest })()
    const imported = manifest({ id: 'gmail-claude-config', name: 'gmail', tier: 'custom', parts: { mcp: { transport: 'http', serverName: 'gmail', url: 'http://127.0.0.1:1/mcp' } } })
    let state = setPlugin(emptySpacePlugins(), 'a', 'gmail', { connections: ['g1'] })
    state = setPlugin(state, 'a', 'gmail-claude-config', { connections: [] })
    const g1 = { id: 'g1', plugin: 'gmail', label: 'Work', values: { tokenFile: '/t' } }
    const { servers, problems } = mcpServersFor('a', state, [official, imported], [g1], { NODE: '/usr/bin/node', COCKPIT_DIST: '/app/dist' })
    expect(servers).toEqual({ gmail: { type: 'stdio', command: '/usr/bin/node', args: ['/app/dist/gmail-mcp.cjs'], env: { T: '/t' } } })
    expect(problems).toEqual(['gmail: left out, gmail serves gmail here'])
  })
})

describe('a new space and the parts of a plugin', () => {
  it('starts a new space with the main space\'s panes and no server, and switches a part off for every space', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-space-adopt-'))
    try {
      for (const [id, parts] of [['note', { pane: { builtin: 'note' } }], ['gmail', { mcp: { transport: 'stdio', command: 'x' }, channel: { adapter: 'gmail' } }]] as const) {
        mkdirSync(join(dir, 'official', id), { recursive: true })
        writeFileSync(join(dir, 'official', id, 'plugin.json'), JSON.stringify({ id, name: id, tier: 'official', parts }))
      }
      const registry = new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'p', 'custom.json') })
      const store = new PluginStore(join(dir, 'p'))
      const service = new SpacePluginService(registry, store)
      await service.setPlugin('main', 'note', true)
      await service.setPlugin('main', 'gmail', true)
      await service.adoptSpace('new', 'main')
      expect((await store.spaces()).spaces.new.plugins).toEqual({ note: { connections: [] } })
      expect(Object.keys((await service.snapshot()).filesFor('main').mcpServers)).toEqual(['gmail'])
      await service.setPart('gmail', 'mcp', false)
      expect((await service.snapshot()).filesFor('main').mcpServers).toEqual({})
      await service.setPart('gmail', 'mcp', true)
      expect(Object.keys((await service.snapshot()).filesFor('main').mcpServers)).toEqual(['gmail'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('switching a plugin on without naming a connection', () => {
  it('keeps the one it has in the space, else takes the plugin\'s only one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-space-connection-'))
    try {
      const registry = new PluginRegistry({ officialDir: join(dir, 'none'), customFile: join(dir, 'p', 'custom.json') })
      await registry.addCustom({ id: 'lookup', name: 'Lookup', parts: { mcp: { transport: 'stdio', command: 'x', env: { K: { secret: 'k' } } } } })
      const store = new PluginStore(join(dir, 'p'))
      const service = new SpacePluginService(registry, store)
      await service.saveConnection({ id: 'only', plugin: 'lookup', label: 'x', values: { k: 'placeholder' } })
      await service.setPlugin('a', 'lookup', true)
      expect((await store.spaces()).spaces.a.plugins.lookup).toEqual({ connections: ['only'] })
      await service.saveConnection({ id: 'second', plugin: 'lookup', label: 'y', values: { k: 'placeholder-2' } })
      await service.setPlugin('a', 'lookup', true, ['second'])
      await service.setPlugin('a', 'lookup', true)
      expect((await store.spaces()).spaces.a.plugins.lookup).toEqual({ connections: ['second'] })
      // Both at once: one server each, the second under its short name.
      await service.saveConnection({ id: 'third', plugin: 'lookup', label: 'z', slug: 'invoice', values: { k: 'placeholder-3' } })
      await service.setPlugin('a', 'lookup', true, ['second', 'third'])
      expect(Object.keys((await service.snapshot()).filesFor('a').mcpServers)).toEqual(['lookup', 'lookup-invoice'])
      await service.setPlugin('b', 'lookup', true)
      expect((await store.spaces()).spaces.b.plugins.lookup).toEqual({ connections: [] })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('what a sign-in can do now', () => {
  const now = Date.parse('2026-06-01T00:00:00Z')
  const oauth = (values: Record<string, string>, extra: Partial<Connection> = {}): Connection =>
    ({ id: 'o', plugin: 'p', label: 'o', values: { tokenEndpoint: 't', clientId: 'c', resource: 'r', accessToken: 'a', ...values }, ...extra })

  it('tells a good token, one to renew, a refused one and a static secret that is due for a new one apart', () => {
    expect(connectionHealth(oauth({ expiresAt: String(now + 60_000) }), now, false)).toBe('ok')
    expect(connectionHealth(oauth({ expiresAt: String(now - 1), refreshToken: 'r' }), now, false)).toBe('renewing')
    expect(connectionHealth(oauth({ expiresAt: String(now - 1) }), now, false)).toBe('refused')
    expect(connectionHealth(oauth({ refreshToken: 'r' }, { signInNeeded: true }), now, false)).toBe('refused')
    const key = (savedAt?: string): Connection => ({ id: 'k', plugin: 'p', label: 'k', values: { apiKey: 'placeholder' }, ...(savedAt ? { savedAt } : {}) })
    expect(connectionHealth(key(new Date(now - 1000).toISOString()), now, true)).toBe('ok')
    expect(connectionHealth(key(new Date(now - SECRET_MAX_AGE_MS - 1).toISOString()), now, true)).toBe('old')
    expect(connectionHealth(key(), now, true)).toBe('old')
    expect(connectionHealth(key(), now, false)).toBe('ok')
  })

  it('picks the renewable sign-ins that run out within ten minutes', () => {
    const soon = oauth({ expiresAt: String(now + 5 * 60_000), refreshToken: 'r' }, { id: 'soon' })
    const later = oauth({ expiresAt: String(now + 3600_000), refreshToken: 'r' }, { id: 'later' })
    const refused = oauth({ expiresAt: String(now - 1), refreshToken: 'r' }, { id: 'refused', signInNeeded: true })
    const noRefresh = oauth({ expiresAt: String(now - 1) }, { id: 'no-refresh' })
    expect(dueForRenewal([soon, later, refused, noRefresh], now).map((c) => c.id)).toEqual(['soon'])
  })
})

describe('a remote server with a static secret', () => {
  const keyed = manifest({ id: 'keyed', name: 'Keyed', tier: 'custom', parts: { mcp: { transport: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: { secret: 'header:Authorization' } } } } })

  it('reaches it through the relay once the sign-in has a relay key, so mcp.json holds no secret', () => {
    const state = setPlugin(emptySpacePlugins(), 'a', 'keyed', { connections: ['k1'] })
    const vars = { RELAY: 'http://127.0.0.1:4317/mcp-relay' }
    const bare = [{ id: 'k1', plugin: 'keyed', label: 'x', values: { 'header:Authorization': 'Bearer placeholder' } }]
    expect(mcpServersFor('a', state, [keyed], bare, vars).servers.keyed).toEqual({ type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer placeholder' } })
    const relayed = [{ ...bare[0], values: { ...bare[0].values, relayKey: 'relay-placeholder' } }]
    expect(mcpServersFor('a', state, [keyed], relayed, vars).servers.keyed).toEqual({ type: 'http', url: 'http://127.0.0.1:4317/mcp-relay/k1', headers: { 'x-eml-relay-key': 'relay-placeholder' } })
  })
})

describe('the slack plugin\'s two parts', () => {
  const slack = (() => {
    const result = readManifest(JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', 'plugins', 'slack', 'plugin.json'), 'utf8')), 'official')
    if (!result.ok) throw new Error(result.reason)
    return result.manifest
  })()
  const sentinel = 'xoxp-placeholder-user-token'
  const connection = { id: 'slack-1', plugin: 'slack', label: 'Work', values: { userToken: sentinel, appToken: 'xapp-placeholder-app-token' } }
  const vars = { NODE: '/bin/node', COCKPIT_DIST: '/dist', RELAY: 'http://127.0.0.1:4317/mcp-relay' }
  const on = setPlugin(emptySpacePlugins(), 'main', 'slack', { connections: ['slack-1'] })

  it('gives a sign-in without parts a slack server, reached through the relay with no token in its config, marked to carry the caller', () => {
    const { servers, problems } = mcpServersFor('main', on, [slack], [connection], vars, (id) => `key-${id}`)
    expect(problems).toEqual([])
    expect(servers).toEqual({ slack: { type: 'http', url: 'http://127.0.0.1:4317/mcp-relay/slack-1', headers: { 'x-eml-relay-key': 'key-slack-1' }, caller: true } })
    expect(JSON.stringify(servers)).not.toContain(sentinel)
  })

  it('asks for files:read beside its other user scopes, to download files', () => {
    expect(slack.auth?.scopes).toContain('files:read')
    expect(slack.auth?.scopes).toContain('files:write')
  })

  it('starts the process with the user token only, never the app token', () => {
    const part = slack.parts.mcp
    if (!part || part.transport !== 'stdio') throw new Error('the slack plugin has no stdio mcp part')
    const launch = stdioLaunch(part, connection, vars)
    expect(launch).toEqual({ command: '/bin/node', args: ['/dist/slack-mcp.cjs'], env: { SLACK_USER_TOKEN: sentinel }, missing: [] })
  })

  it('removes the server when the mcp part is off, while the bridge keeps its account with both tokens', () => {
    const off = { ...on, partsOff: { slack: ['mcp' as const] } }
    expect(mcpServersFor('main', off, [slack], [connection], vars, (id) => `key-${id}`).servers).toEqual({})
    expect(bridgeAccountsFor(off, [slack], [connection], ['main']).accounts).toEqual([
      { userToken: sentinel, appToken: 'xapp-placeholder-app-token', type: 'slack', accountId: 'slack-1', spaces: ['main'] },
    ])
  })

  it('gives a sign-in for the channel part only no server', () => {
    const channelOnly = { ...connection, parts: ['channel' as const] }
    expect(mcpServersFor('main', on, [slack], [channelOnly], vars, (id) => `key-${id}`).servers).toEqual({})
    expect(bridgeAccountsFor(on, [slack], [channelOnly], ['main']).accounts).toHaveLength(1)
  })
})

describe('sign-ins and the spaces that use them', () => {
  it('stamps a saved sign-in, gives a remote one a relay key, puts a new one to work where none is picked, and rotates its key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-sign-ins-'))
    try {
      const registry = new PluginRegistry({ officialDir: join(dir, 'none'), customFile: join(dir, 'p', 'custom.json') })
      await registry.addCustom({ id: 'keyed', name: 'Keyed', parts: { mcp: { transport: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: { secret: 'header:Authorization' } } } } })
      await registry.addCustom({ id: 'local', name: 'Local', parts: { mcp: { transport: 'stdio', command: 'x', env: { K: { secret: 'k' } } } } })
      const store = new PluginStore(join(dir, 'p'))
      const service = new SpacePluginService(registry, store, { RELAY: 'http://127.0.0.1:4317/mcp-relay' })
      await service.setPlugin('a', 'keyed', true)
      await service.setPlugin('b', 'keyed', true)
      await service.saveConnection({ id: 'k1', plugin: 'keyed', label: 'x', values: { 'header:Authorization': 'Bearer placeholder' } }, new Date('2026-06-01T00:00:00Z'))
      await service.saveConnection({ id: 'l1', plugin: 'local', label: 'y', values: { k: 'placeholder' } })
      const [k1, l1] = await store.connections()
      expect(k1.savedAt).toBe('2026-06-01T00:00:00.000Z')
      expect(k1.values.relayKey).toMatch(/^[\w-]{32}$/)
      expect(l1.values.relayKey).toBeUndefined()

      // Saved after the plugin was on in a and b: both use it at once.
      expect((await store.spaces()).spaces.a.plugins.keyed).toEqual({ connections: ['k1'] })
      expect((await store.spaces()).spaces.b.plugins.keyed).toEqual({ connections: ['k1'] })
      await service.setPlugin('b', 'keyed', true, [])
      await service.saveConnection({ id: 'k2', plugin: 'keyed', label: 'z', values: { 'header:Authorization': 'Bearer placeholder-2' } })
      // Space a has its sign-in already: only b, which has none, takes the new one.
      expect((await store.spaces()).spaces.a.plugins.keyed).toEqual({ connections: ['k1'] })
      expect((await store.spaces()).spaces.b.plugins.keyed).toEqual({ connections: ['k2'] })
      // Saved again (a new key for k1): no space changes.
      await service.saveConnection({ id: 'k1', plugin: 'keyed', label: 'x', values: { 'header:Authorization': 'Bearer placeholder-3', relayKey: k1.values.relayKey } })
      expect((await store.spaces()).spaces.b.plugins.keyed).toEqual({ connections: ['k2'] })
      expect((await service.snapshot()).filesFor('a').mcpServers.keyed).toEqual({ type: 'http', url: 'http://127.0.0.1:4317/mcp-relay/k1', headers: { 'x-eml-relay-key': k1.values.relayKey } })

      expect(await service.rotateRelayKey('k1', new Date('2026-07-01T00:00:00Z'))).toBe(true)
      const rotated = (await store.connections()).find((c) => c.id === 'k1')
      expect(rotated?.values.relayKey).not.toBe(k1.values.relayKey)
      expect(rotated?.keyRotatedAt).toBe('2026-07-01T00:00:00.000Z')
      expect(await service.rotateRelayKey('l1')).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('gives sign-ins of remote servers stored before the relay served them a relay key, once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-relay-keys-'))
    try {
      const registry = new PluginRegistry({ officialDir: join(dir, 'none'), customFile: join(dir, 'p', 'custom.json') })
      await registry.addCustom({ id: 'keyed', name: 'Keyed', parts: { mcp: { transport: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: { secret: 'header:Authorization' } } } } })
      const store = new PluginStore(join(dir, 'p'))
      await store.updateConnections(() => [{ id: 'old', plugin: 'keyed', label: 'x', values: { 'header:Authorization': 'Bearer placeholder' } }])
      const service = new SpacePluginService(registry, store)
      expect(await service.ensureRelayKeys()).toEqual(['old'])
      expect(await service.ensureRelayKeys()).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Claude Code\'s own sign-ins', () => {
  it('reads which servers have a token and which asked for a sign-in, never a value', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-outside-sign-ins-'))
    try {
      writeFileSync(join(dir, '.credentials.json'), JSON.stringify({ mcpOAuth: {
        'plugin:x:y|1': { serverName: 'plugin:x:y', accessToken: '' },
        'plugin:a:b|1': { serverName: 'plugin:a:b', accessToken: 'placeholder' },
        'plugin:a:b|2': { serverName: 'plugin:a:b', accessToken: '' },
      } }))
      writeFileSync(join(dir, 'mcp-needs-auth-cache.json'), JSON.stringify({ 'claude.ai Drive': { timestamp: 1 }, 'plugin:a:b': { timestamp: 1 } }))
      expect(await readOutsideSignIns(dir)).toEqual({ 'plugin:x:y': 'needs-sign-in', 'plugin:a:b': 'signed-in', 'claude.ai Drive': 'needs-sign-in' })
      expect(await readOutsideSignIns(join(dir, 'missing'))).toEqual({})
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})


describe('project servers', () => {
  const docs: FoundProjectServer = { project: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json', name: 'docs', url: 'https://docs.example.com/mcp', selfAllowed: false }
  const tool: FoundProjectServer = { project: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json', name: 'tool', command: 'tool-mcp', selfAllowed: true }

  it('are on in a space without any record, since a found server switches on without a trust step', () => {
    expect(projectServersFor('a', emptySpacePlugins(), [docs, tool])).toEqual({ on: [docs, tool], off: [] })
  })

  it('are off in the space that switched them off, and on in another', () => {
    const state = setProjectServer(emptySpacePlugins(), 'a', { project: 'p1', name: 'docs' }, false)
    expect(projectServersFor('a', state, [docs, tool])).toEqual({ on: [tool], off: [docs] })
    expect(projectServersFor('b', state, [docs, tool])).toEqual({ on: [docs, tool], off: [] })
  })

  it('switch on again by leaving the off list, and a name in another project stays as it is', () => {
    const other = { ...docs, project: 'p2' }
    let state = setProjectServer(emptySpacePlugins(), 'a', { project: 'p1', name: 'docs' }, false)
    state = setProjectServer(state, 'a', { project: 'p2', name: 'docs' }, false)
    state = setProjectServer(state, 'a', { project: 'p1', name: 'docs' }, false)
    expect(state.spaces.a.projectOff).toEqual([{ project: 'p1', name: 'docs' }, { project: 'p2', name: 'docs' }])
    state = setProjectServer(state, 'a', { project: 'p1', name: 'docs' }, true)
    expect(projectServersFor('a', state, [docs, other])).toEqual({ on: [docs], off: [other] })
  })

  it('leave the plugins and outside servers of the space as they are', () => {
    const before = setPlugin(emptySpacePlugins(), 'a', 'lookup', { connections: [] })
    const after = setProjectServer(before, 'a', { project: 'p1', name: 'docs' }, false)
    expect(after.spaces.a.plugins).toEqual(before.spaces.a.plugins)
    expect(after.spaces.a.on).toBeUndefined()
  })

  it('read from a spaces.json written before them: no off list, nobody added', () => {
    const old = spacePluginsSchema.parse({ version: 1, spaces: { a: { plugins: { lookup: { connections: [] } }, off: [] } }, partsOff: {}, done: [], imported: [], importNoticeDone: false, repaired: {} })
    expect(old.spaces.a.projectOff).toEqual([])
    expect(old.addedBy).toEqual({})
    expect(projectServersFor('a', old, [docs])).toEqual({ on: [docs], off: [] })
  })

  it('keep an off list in the file and read it back', () => {
    const state = setProjectServer(emptySpacePlugins(), 'a', { project: 'p1', name: 'docs' }, false)
    expect(spacePluginsSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
  })
})

describe('setAddedBy', () => {
  it('notes which agent in which session added a plugin, and when; an old file has nobody', () => {
    const by = { agent: 'kira', sessionId: 's1', at: '2026-12-09T10:00:00.000Z' }
    const state = setAddedBy(emptySpacePlugins(), 'lookup', by)
    expect(state.addedBy).toEqual({ lookup: by })
    expect(spacePluginsSchema.parse(JSON.parse(JSON.stringify(state))).addedBy).toEqual({ lookup: by })
    expect(setAddedBy(state, 'lookup', null).addedBy).toEqual({})
  })
})
