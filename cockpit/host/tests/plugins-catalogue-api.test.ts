import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CatalogueSpace, PluginsApiDeps } from '../src/plugins-api.js'
import type { OutsideFolder, OutsideSignIn } from '../src/infrastructure/plugins/outside-servers.js'
import type { FoundProjectServer } from '../src/domain/space-plugins.js'
import type { ClaudePluginState } from '../src/domain/skill-catalogue.js'
import { SpacePluginService } from '../src/application/space-plugins.js'
import { PluginRegistry } from '../src/infrastructure/plugins/plugin-registry.js'
import { PluginStore } from '../src/infrastructure/plugins/plugin-store.js'

// The plugin catalogue's API: GET /api/v1/plugins/catalogue (every origin, per-space state, answered from the cache),
// PATCH (one switch for the three kinds of entry), POST .../check (Check again). Every value here is a placeholder.

const home = mkdtempSync(join(tmpdir(), 'cockpit-catalogue-api-test-'))
process.env.EML_COCKPIT_HOME = home

const slack = { name: 'claude.ai Slack', kind: 'connector' as const, url: 'https://mcp.slack.com/mcp' }
const stripe = { name: 'plugin:stripe:stripe', kind: 'claude-plugin' as const, url: 'https://mcp.stripe.com/v1' }
const github = { name: 'github', kind: 'claude-server' as const, command: 'github-mcp' }
const docs: FoundProjectServer = { project: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json', name: 'docs', url: 'https://docs.example.com/mcp', selfAllowed: false }

/** One Claude folder as the API sees it: its kept list, and what asking it costs. */
class FakeFolder implements OutsideFolder {
  kept: Array<typeof slack | typeof stripe | typeof github> | null = null
  at: number | null = null
  asked = 0
  forgotten = 0
  hang = false
  private pending = false
  constructor(private readonly onRead: Array<typeof slack | typeof stripe | typeof github>) {}
  peek() { return this.kept }
  get checkedAt() { return this.at }
  get checking() { return this.pending }
  known() {
    this.asked += 1
    if (this.hang) { this.pending = true; return new Promise<never>(() => {}) }
    this.kept = this.onRead
    this.at = Date.parse('2026-12-09T10:00:00Z')
    return Promise.resolve(this.onRead)
  }
  forget() { this.forgotten += 1; this.kept = null; this.at = null }
  reset() { this.kept = null; this.at = null; this.asked = 0; this.forgotten = 0; this.hang = false; this.pending = false }
  async signIns(): Promise<Record<string, OutsideSignIn>> { return { 'claude.ai Slack': 'needs-sign-in' } }
  installed() { return { stripe: { version: '1.2.0', installedAt: '2026-11-01T08:00:00.000Z' } } }
}

let host: http.Server
let base: string
let service: SpacePluginService
let store: PluginStore
let registry: PluginRegistry
let folderA: FakeFolder
let folderB: FakeFolder
let found: FoundProjectServer[]
let reads: number
/** The Claude Code plugins the skills service says are installed in each space's folder, and whether each is on there. */
let claudePlugins: Record<string, Record<string, ClaudePluginState>>
/** How often the skills service was asked to read the Claude folders again. */
let skillChecks: number

const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

beforeAll(async () => {
  const { handlePluginsApi } = await import('../src/plugins-api.js')
  const official = join(home, 'official', 'brain')
  mkdirSync(official, { recursive: true })
  writeFileSync(join(official, 'plugin.json'), JSON.stringify({ id: 'brain', name: 'Brain', tier: 'official', defaultEnabled: true, parts: { pane: { builtin: 'brain' } } }))
  registry = new PluginRegistry({ officialDir: join(home, 'official'), customFile: join(home, 'plugins', 'custom.json') })
  store = new PluginStore(join(home, 'plugins'))
  service = new SpacePluginService(registry, store)
  await registry.addCustom({ id: 'lookup', name: 'Lookup', parts: { mcp: { transport: 'stdio', command: 'lookup-mcp', args: ['--token', 'arg-secret-123'], env: { LOOKUP_KEY: { secret: 'key' }, LOOKUP_REGION: 'env-value-eu' } } } })
  service.onProjectServers(() => { reads += 1; return found })
  folderA = new FakeFolder([slack, stripe, github])
  folderB = new FakeFolder([github])
  const spaces: CatalogueSpace[] = [
    { id: 'a', claude: { kind: 'account', signedIn: true, label: 'me@example.com' }, folder: folderA, local: () => [] },
    { id: 'b', claude: { kind: 'token' }, folder: folderB, local: () => [] },
  ]
  const deps: PluginsApiDeps = {
    plugins: { registry, service, store },
    projectFolder: () => null,
    spaceIds: () => ['a', 'b'],
    catalogue: { spaces: async () => spaces },
    claudePlugins: async (spaceId) => claudePlugins[spaceId] ?? {},
    checkClaudePlugins: async () => { skillChecks += 1 },
  }
  host = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const json = (r: http.ServerResponse, status: number, payload: unknown) => { r.writeHead(status, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(payload)) }
    const readJson = async (r: http.IncomingMessage) => {
      let raw = ''
      for await (const c of r) raw += c
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    }
    void handlePluginsApi(req, res, deps, url, req.method ?? 'GET', json, readJson).then((handled) => { if (!handled) json(res, 418, { passed: true }) })
  })
  base = `http://127.0.0.1:${await listen(host)}`
})

beforeEach(async () => {
  found = [docs]
  reads = 0
  claudePlugins = {}
  skillChecks = 0
  for (const folder of [folderA, folderB]) folder.reset()
  await store.updateSpaces(() => ({ version: 1, spaces: {}, partsOff: {}, done: [], imported: [], importNoticeDone: false, repaired: {}, addedBy: {} }))
})

afterAll(async () => {
  await new Promise((r) => host.close(r))
  rmSync(home, { recursive: true, force: true })
})

const get = async () => (await fetch(`${base}/api/v1/plugins/catalogue`)).json()
const send = (method: string, path: string, body: unknown) => fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const patch = (body: unknown) => send('PATCH', '/api/v1/plugins/catalogue', body)
type Entry = { id: string; origin: string; scope: unknown; spaces: Record<string, { on: boolean; state: string } | null> }
const entry = (body: { entries: Entry[] }, id: string) => body.entries.find((e) => e.id === id)

describe('GET /api/v1/plugins/catalogue', () => {
  it('lists every origin with its scope and its state in each space', async () => {
    await store.updateSpaces((state) => state)
    await patch({ space: 'a', entry: 'outside:claude.ai Slack', enabled: true })
    await get()
    const body = await get()
    expect(new Set(body.entries.map((e: Entry) => e.origin))).toEqual(new Set(['official', 'custom', 'connector', 'claude-plugin', 'claude-server', 'project']))
    expect(entry(body, 'plugin:brain')).toMatchObject({ scope: { kind: 'space' }, locked: true })
    expect(entry(body, 'outside:claude.ai Slack')?.spaces).toEqual({ a: { on: true, state: 'needs-sign-in' }, b: null })
    expect(entry(body, 'outside:plugin:stripe:stripe')).toMatchObject({ version: '1.2.0', target: 'https://mcp.stripe.com' })
    expect(entry(body, 'project:p1:docs')).toMatchObject({ scope: { kind: 'project', projectId: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json' } })
    expect(entry(body, 'project:p1:docs')?.spaces).toEqual({ a: { on: true, state: 'on' }, b: { on: true, state: 'on' } })
    expect(body.spaces).toEqual([
      { id: 'a', claude: { kind: 'account', signedIn: true, label: 'me@example.com' }, checkedAt: '2026-12-09T10:00:00.000Z', checking: false },
      { id: 'b', claude: { kind: 'token' }, checkedAt: '2026-12-09T10:00:00.000Z', checking: false },
    ])
    expect(body).toMatchObject({ importNotice: null, repairNotice: null })
  })

  it('never sends an environment value, an argument or a secret', async () => {
    const text = JSON.stringify(await get())
    for (const secret of ['arg-secret-123', 'env-value-eu', 'LOOKUP_KEY', 'LOOKUP_REGION', '--token']) expect(text).not.toContain(secret)
    expect(text).toContain('lookup-mcp')
  })

  it('answers at once from a cold cache, with checking: true, and reads Claude Code in the background', async () => {
    folderA.hang = true
    folderB.hang = true
    const body = await get()
    expect(body.spaces.map((s: { checking: boolean; checkedAt: string | null }) => [s.checking, s.checkedAt])).toEqual([[true, null], [true, null]])
    expect([folderA.asked, folderB.asked]).toEqual([1, 1])
    // An unknown list is not an empty one: nothing is called missing meanwhile.
    expect(entry(body, 'project:p1:docs')).toBeDefined()
  })

  it('answers from the cache without asking again once a folder was read', async () => {
    await get()
    await new Promise((resolve) => setTimeout(resolve, 20))
    await get()
    expect([folderA.asked, folderB.asked]).toEqual([1, 1])
  })

  it('shows the importNotice and repairNotice as the plugins page does', async () => {
    await store.updateSpaces((state) => ({ ...state, imported: ['lookup'], repaired: { a: ['claude.ai Slack'] } }))
    expect(await get()).toMatchObject({ importNotice: { count: 1 }, repairNotice: { spaces: [{ id: 'a', servers: ['claude.ai Slack'] }] } })
  })
})

describe('PATCH /api/v1/plugins/catalogue', () => {
  it('switches a cockpit plugin in one space', async () => {
    const res = await patch({ space: 'a', entry: 'plugin:lookup', enabled: true })
    expect(res.status).toBe(200)
    expect(entry(await res.json(), 'plugin:lookup')?.spaces).toMatchObject({ a: { on: true, state: 'needs-sign-in' }, b: { on: false, state: 'off' } })
    expect((await store.spaces()).spaces.a?.plugins.lookup).toBeDefined()
    await patch({ space: 'a', entry: 'plugin:lookup', enabled: false })
    expect((await store.spaces()).spaces.a?.plugins.lookup).toBeUndefined()
  })

  it('hands the sign-ins a plugin uses to the service, and refuses one that is not its own, with a code', async () => {
    const refused = await patch({ space: 'a', entry: 'plugin:lookup', enabled: true, connections: ['nobody'] })
    expect(refused.status).toBe(400)
    expect((await refused.json()).error).toMatchObject({ code: 'REFUSED' })
    expect((await patch({ space: 'a', entry: 'plugin:lookup', enabled: true, connections: 'x' })).status).toBe(400)
  })

  it('switches an outside server on with the address its space\'s folder reports, and off', async () => {
    expect((await patch({ space: 'a', entry: 'outside:claude.ai Slack', enabled: true })).status).toBe(200)
    expect((await store.spaces()).spaces.a?.on).toEqual([slack])
    expect((await patch({ space: 'a', entry: 'outside:claude.ai Slack', enabled: false })).status).toBe(200)
    expect((await store.spaces()).spaces.a?.on).toEqual([])
  })

  it('switches an outside server off that its folder no longer lists but the space still has on', async () => {
    await store.updateSpaces((state) => ({ ...state, spaces: { ...state.spaces, b: { plugins: {}, off: [], projectOff: [], on: [slack] } } }))
    expect((await patch({ space: 'b', entry: 'outside:claude.ai Slack', enabled: false })).status).toBe(200)
    expect((await store.spaces()).spaces.b?.on).toEqual([])
  })

  it('refuses to switch off an outside server that neither its folder lists nor its space has on, and stores nothing', async () => {
    const before = await store.spaces()
    const res = await patch({ space: 'a', entry: 'outside:made up', enabled: false })
    expect(res.status).toBe(404)
    expect((await res.json()).error).toMatchObject({ code: 'ENTRY_UNKNOWN' })
    expect(await store.spaces()).toEqual(before)
  })

  it('refuses an outside server its folder does not report, keeping SERVER_UNKNOWN', async () => {
    const res = await patch({ space: 'b', entry: 'outside:claude.ai Slack', enabled: true })
    expect(res.status).toBe(422)
    expect((await res.json()).error).toMatchObject({ code: 'SERVER_UNKNOWN' })
  })

  it('shows a Claude Code plugin\'s server as plugin-off where the skills switched its plugin off, and refuses its switch there', async () => {
    expect((await patch({ space: 'a', entry: 'outside:plugin:stripe:stripe', enabled: true })).status).toBe(200)
    claudePlugins = { a: { 'stripe@market': 'switched-off' } }
    expect(entry(await get(), 'outside:plugin:stripe:stripe')?.spaces.a).toEqual({ on: true, state: 'plugin-off', claudePlugin: 'stripe@market' })
    for (const enabled of [false, true]) {
      const res = await patch({ space: 'a', entry: 'outside:plugin:stripe:stripe', enabled })
      expect(res.status).toBe(409)
      expect((await res.json()).error).toMatchObject({ code: 'LOCKED', message: expect.stringContaining('Settings › Skills') })
    }
    expect((await store.spaces()).spaces.a?.on).toEqual([stripe])
    claudePlugins = { a: { 'stripe@market': 'on' } }
    expect(entry(await get(), 'outside:plugin:stripe:stripe')?.spaces.a).toEqual({ on: true, state: 'on' })
  })

  it('says a server whose plugin its Claude folder leaves off is off in Claude Code, and refuses its switch with how to enable it', async () => {
    expect((await patch({ space: 'a', entry: 'outside:plugin:stripe:stripe', enabled: true })).status).toBe(200)
    claudePlugins = { a: { 'stripe@market': 'not-enabled' } }
    expect(entry(await get(), 'outside:plugin:stripe:stripe')?.spaces.a).toEqual({ on: true, state: 'off-in-claude-code', claudePlugin: 'stripe@market' })
    const res = await patch({ space: 'a', entry: 'outside:plugin:stripe:stripe', enabled: false })
    expect(res.status).toBe(409)
    const { error } = await res.json()
    expect(error).toMatchObject({ code: 'LOCKED', message: expect.stringContaining('/plugin') })
    expect(error.message).not.toContain('Switch the plugin in Settings › Skills')
  })

  it('refuses a server of an off plugin it does not know as it refuses any unknown server, not as LOCKED', async () => {
    claudePlugins = { a: { 'stripe@market': 'switched-off' } }
    const off = await patch({ space: 'a', entry: 'outside:plugin:stripe:made-up', enabled: false })
    expect(off.status).toBe(404)
    expect((await off.json()).error).toMatchObject({ code: 'ENTRY_UNKNOWN' })
    const on = await patch({ space: 'a', entry: 'outside:plugin:stripe:made-up', enabled: true })
    expect(on.status).toBe(422)
    expect((await on.json()).error).toMatchObject({ code: 'SERVER_UNKNOWN' })
  })

  it('switches a project server in one space only', async () => {
    const res = await patch({ space: 'a', entry: 'project:p1:docs', enabled: false })
    expect(res.status).toBe(200)
    expect(entry(await res.json(), 'project:p1:docs')?.spaces).toEqual({ a: { on: false, state: 'off' }, b: { on: true, state: 'on' } })
    expect((await store.spaces()).spaces.a?.projectOff).toEqual([{ project: 'p1', name: 'docs' }])
  })

  it('refuses an entry it does not know, with a code', async () => {
    for (const unknown of ['plugin:nothing', 'project:p9:docs', 'project:p1:nothing', 'project:p1', 'something:else', 'plugin:']) {
      const res = await patch({ space: 'a', entry: unknown, enabled: true })
      expect(res.status, unknown).toBe(404)
      expect((await res.json()).error, unknown).toMatchObject({ code: 'ENTRY_UNKNOWN' })
    }
  })

  it('refuses a space it does not know, a locked entry switched off, and a malformed request, each with a code', async () => {
    const space = await patch({ space: 'zzz', entry: 'plugin:lookup', enabled: true })
    expect(space.status).toBe(404)
    expect((await space.json()).error).toMatchObject({ code: 'SPACE_UNKNOWN' })
    const locked = await patch({ space: 'a', entry: 'plugin:brain', enabled: false })
    expect(locked.status).toBe(409)
    expect((await locked.json()).error).toMatchObject({ code: 'LOCKED' })
    for (const bad of [{ entry: 'plugin:lookup', enabled: true }, { space: 'a', enabled: true }, { space: 'a', entry: 'plugin:lookup', enabled: 'yes' }]) {
      const res = await patch(bad)
      expect(res.status).toBe(400)
      expect((await res.json()).error).toMatchObject({ code: 'BAD_REQUEST' })
    }
  })
})

describe('POST /api/v1/plugins/catalogue/check', () => {
  it('answers 202, forgets what was read of the space\'s folder and reads the projects\' files again', async () => {
    await get()
    reads = 0
    const res = await send('POST', '/api/v1/plugins/catalogue/check', { space: 'a' })
    expect(res.status).toBe(202)
    expect(folderA.forgotten).toBe(1)
    expect(folderB.forgotten).toBe(0)
    expect(reads).toBeGreaterThan(0)
    // Read again in the background: the next answer has the folder's list once more.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(folderA.asked).toBe(2)
  })

  it('has the skills read the Claude folders again too, so a plugin enabled with /plugin is seen on either page', async () => {
    expect((await send('POST', '/api/v1/plugins/catalogue/check', { space: 'a' })).status).toBe(202)
    expect(skillChecks).toBe(1)
  })

  it('refuses a request without a known space, with a code', async () => {
    const res = await send('POST', '/api/v1/plugins/catalogue/check', { space: 'zzz' })
    expect(res.status).toBe(404)
    expect((await res.json()).error).toMatchObject({ code: 'SPACE_UNKNOWN' })
    expect((await send('POST', '/api/v1/plugins/catalogue/check', {})).status).toBe(400)
  })
})

describe('the older routes', () => {
  it('still answer as before', async () => {
    const plugins = await (await fetch(`${base}/api/plugins`)).json()
    expect(plugins.plugins.map((p: { id: string }) => p.id).sort()).toEqual(['brain', 'lookup'])
    expect((await fetch(`${base}/api/plugins/connections`)).status).toBe(200)
    expect((await fetch(`${base}/api/plugins/outside`)).status).toBe(200)
    expect((await (await fetch(`${base}/api/plugins`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'lookup', enabled: true, space: 'a' }) })).json()).plugins.find((p: { id: string }) => p.id === 'lookup').enabled).toBe(true)
    expect((await fetch(`${base}/api/v1/plugins/other`)).status).toBe(418)
  })
})
