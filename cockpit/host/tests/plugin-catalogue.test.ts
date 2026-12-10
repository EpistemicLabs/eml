import { describe, it, expect } from 'vitest'
import { catalogueFor, type CatalogueInput, type OutsideReading } from '../src/domain/plugin-catalogue.js'
import { readManifest, type PluginManifest } from '../src/domain/plugin-manifest.js'
import { emptySpacePlugins, setAddedBy, setOutsideServer, setPlugin, setProjectServer, type Connection, type FoundProjectServer } from '../src/domain/space-plugins.js'

// The catalogue: every plugin, connector, Claude Code plugin, `claude mcp add` server and project server is one
// entry with an origin, and per space a state. Every value here is a placeholder.

const manifest = (raw: unknown, tier: 'official' | 'custom' | 'community' | 'dev'): PluginManifest => {
  const result = readManifest(raw, tier)
  if (!result.ok) throw new Error(result.reason)
  return result.manifest
}
const brain = manifest({ id: 'brain', name: 'Brain', tier: 'official', parts: { pane: { builtin: 'brain' } } }, 'official')
const lookup = manifest({ id: 'lookup', name: 'Lookup', tier: 'custom', parts: { mcp: { transport: 'stdio', command: 'lookup-mcp', args: ['--token', { secret: 'token' }], env: {} } } }, 'custom')
const remote = manifest({ id: 'remote', name: 'Remote', tier: 'custom', auth: { kind: 'mcp-oauth', scopes: [] }, parts: { mcp: { transport: 'http', url: 'https://mcp.example.com/path/mcp', headers: {} } } }, 'custom')
const community = manifest({ id: 'clock', name: 'Clock', tier: 'community', parts: { pane: { entry: 'index.html' } } }, 'community')

const slack = { name: 'claude.ai Slack', kind: 'connector' as const, url: 'https://mcp.slack.com/mcp' }
const stripe = { name: 'plugin:stripe:stripe', kind: 'claude-plugin' as const, url: 'https://mcp.stripe.com/v1' }
const github = { name: 'github', kind: 'claude-server' as const, command: 'github-mcp' }

const signedIn = { kind: 'account', signedIn: true, label: 'me@example.com' } as const
const reading = (listed: OutsideReading['listed'], more: Partial<OutsideReading> = {}): OutsideReading => ({ listed, signIns: {}, installed: {}, plugins: {}, ...more })

const input = (more: Partial<CatalogueInput> = {}): CatalogueInput => ({
  manifests: [brain, lookup, remote, community],
  state: emptySpacePlugins(),
  connections: [],
  now: Date.parse('2026-12-09T10:00:00Z'),
  spaces: [{ id: 'a', claude: signedIn }],
  outside: { a: reading([]) },
  projects: {},
  ...more,
})

const entry = (catalogue: ReturnType<typeof catalogueFor>, id: string) => {
  const found = catalogue.find((e) => e.id === id)
  if (!found) throw new Error(`no entry ${id} in ${catalogue.map((e) => e.id).join(', ')}`)
  return found
}

describe('cockpit plugins', () => {
  it('are one entry each, with their origin, parts and target, never an argument', () => {
    const catalogue = catalogueFor(input())
    expect(catalogue.map((e) => [e.id, e.origin])).toEqual([['plugin:brain', 'official'], ['plugin:lookup', 'custom'], ['plugin:remote', 'custom'], ['plugin:clock', 'community']])
    expect(entry(catalogue, 'plugin:lookup')).toMatchObject({ name: 'Lookup', parts: ['mcp'], target: 'lookup-mcp', scope: { kind: 'space' }, removable: true, locked: false, imported: false, addedBy: null, version: null, installedAt: null })
    expect(entry(catalogue, 'plugin:remote').target).toBe('https://mcp.example.com')
    expect(entry(catalogue, 'plugin:brain')).toMatchObject({ parts: ['pane'], removable: false })
  })

  it('shows imported and added-by from the state', () => {
    const by = { agent: 'kira', sessionId: 's1', at: '2026-12-09T09:00:00.000Z' }
    const state = setAddedBy({ ...emptySpacePlugins(), imported: ['lookup'] }, 'lookup', by)
    expect(entry(catalogueFor(input({ state })), 'plugin:lookup')).toMatchObject({ imported: true, addedBy: by })
  })

  it('lock the brain, in every space', () => {
    expect(entry(catalogueFor(input()), 'plugin:brain').locked).toBe(true)
    expect(entry(catalogueFor(input()), 'plugin:lookup').locked).toBe(false)
  })

  it('are on or off per space', () => {
    const state = setPlugin(emptySpacePlugins(), 'a', 'clock', { connections: [] })
    const catalogue = catalogueFor(input({ state, spaces: [{ id: 'a', claude: signedIn }, { id: 'b', claude: signedIn }], outside: {} }))
    expect(entry(catalogue, 'plugin:clock').spaces).toEqual({ a: { on: true, state: 'on' }, b: { on: false, state: 'off' } })
  })

  it('need a sign-in when on without one picked', () => {
    const state = setPlugin(setPlugin(emptySpacePlugins(), 'a', 'remote', { connections: [] }), 'a', 'lookup', { connections: [] })
    const catalogue = catalogueFor(input({ state }))
    expect(entry(catalogue, 'plugin:remote').spaces.a).toEqual({ on: true, state: 'needs-sign-in' })
    expect(entry(catalogue, 'plugin:lookup').spaces.a).toEqual({ on: true, state: 'needs-sign-in' })
  })

  it('are on once a sign-in is picked, and need a new one when the server refused it', () => {
    const good: Connection = { id: 'c1', plugin: 'remote', label: 'x', values: { relayKey: 'k' } }
    const state = setPlugin(emptySpacePlugins(), 'a', 'remote', { connections: ['c1'] })
    expect(entry(catalogueFor(input({ state, connections: [good] })), 'plugin:remote').spaces.a?.state).toBe('on')
    const refused = { ...good, signInNeeded: true }
    expect(entry(catalogueFor(input({ state, connections: [refused] })), 'plugin:remote').spaces.a).toEqual({ on: true, state: 'needs-sign-in' })
  })

  it('need no sign-in when the plugin asks for none', () => {
    const state = setPlugin(emptySpacePlugins(), 'a', 'brain', { connections: [] })
    expect(entry(catalogueFor(input({ state })), 'plugin:brain').spaces.a).toEqual({ on: true, state: 'on' })
  })
})

describe('connectors and Claude Code plugin servers', () => {
  const on = (...servers: Array<typeof slack | typeof stripe | typeof github>) => servers.reduce((state, server) => setOutsideServer(state, 'a', server, true), emptySpacePlugins())

  it('are one entry per name with origin, target and the version the folder installed', () => {
    const installed = { stripe: { version: '1.2.0', installedAt: '2026-11-01T08:00:00.000Z' } }
    const catalogue = catalogueFor(input({ state: on(slack, stripe, github), outside: { a: reading([slack, stripe, github], { installed, plugins: { 'stripe@market': 'on' } }) } }))
    expect(entry(catalogue, 'outside:claude.ai Slack')).toMatchObject({ origin: 'connector', parts: ['mcp'], target: 'https://mcp.slack.com', removable: false, locked: false, version: null })
    expect(entry(catalogue, 'outside:plugin:stripe:stripe')).toMatchObject({ origin: 'claude-plugin', target: 'https://mcp.stripe.com', version: '1.2.0', installedAt: '2026-11-01T08:00:00.000Z' })
    expect(entry(catalogue, 'outside:github')).toMatchObject({ origin: 'claude-server' })
  })

  it('are on when switched on, listed and signed in; off when not switched on', () => {
    const catalogue = catalogueFor(input({ state: on(slack), outside: { a: reading([slack, stripe]) } }))
    expect(entry(catalogue, 'outside:claude.ai Slack').spaces.a).toEqual({ on: true, state: 'on' })
    expect(entry(catalogue, 'outside:plugin:stripe:stripe').spaces.a).toEqual({ on: false, state: 'off' })
  })

  it('are missing in the account when on, the folder signed in and the list known without them', () => {
    const catalogue = catalogueFor(input({ state: on(slack, stripe), outside: { a: reading([stripe]) } }))
    expect(entry(catalogue, 'outside:claude.ai Slack').spaces.a).toEqual({ on: true, state: 'missing-in-account' })
    expect(entry(catalogue, 'outside:plugin:stripe:stripe').spaces.a?.state).toBe('on')
  })

  it('stay on when the list is unknown (null), not missing', () => {
    const catalogue = catalogueFor(input({ state: on(slack), outside: { a: reading(null) } }))
    expect(entry(catalogue, 'outside:claude.ai Slack').spaces.a).toEqual({ on: true, state: 'on' })
  })

  it('stay on when the list was never read for the space', () => {
    expect(entry(catalogueFor(input({ state: on(slack), outside: {} })), 'outside:claude.ai Slack').spaces.a).toEqual({ on: true, state: 'on' })
  })

  it('are not on the token of a space on a token or an API, and keep the stored switch', () => {
    const spaces = [{ id: 'a', claude: { kind: 'token' } as const }, { id: 'b', claude: { kind: 'api' } as const }]
    const state = setOutsideServer(on(slack, stripe), 'b', slack, true)
    const catalogue = catalogueFor(input({ state, spaces, outside: { a: reading([slack, stripe]), b: reading([slack]) } }))
    expect(entry(catalogue, 'outside:claude.ai Slack').spaces).toEqual({ a: { on: true, state: 'not-on-token' }, b: { on: true, state: 'not-on-token' } })
    expect(entry(catalogue, 'outside:plugin:stripe:stripe').spaces.a).toEqual({ on: true, state: 'not-on-token' })
  })

  it('a Claude Code plugin\'s server is plugin-off where its plugin is off in the space, whatever its own switch, which is kept', () => {
    const off: Partial<OutsideReading> = { plugins: { 'stripe@market': 'switched-off' } }
    expect(entry(catalogueFor(input({ state: on(stripe), outside: { a: reading([stripe], off) } })), 'outside:plugin:stripe:stripe').spaces.a).toEqual({ on: true, state: 'plugin-off', claudePlugin: 'stripe@market' })
    expect(entry(catalogueFor(input({ state: on(), outside: { a: reading([stripe], off) } })), 'outside:plugin:stripe:stripe').spaces.a).toEqual({ on: false, state: 'plugin-off', claudePlugin: 'stripe@market' })
    expect(entry(catalogueFor(input({ state: on(stripe), outside: { a: reading([stripe], { plugins: { 'stripe@market': 'on' } }) } })), 'outside:plugin:stripe:stripe').spaces.a).toEqual({ on: true, state: 'on' })
  })

  it('a Claude Code plugin\'s server loads where one install of its plugin\'s name is on, and is not touched where no plugin of its name is known', () => {
    const two: Partial<OutsideReading> = { plugins: { 'stripe@market': 'switched-off', 'stripe@other': 'on' } }
    expect(entry(catalogueFor(input({ state: on(stripe), outside: { a: reading([stripe], two) } })), 'outside:plugin:stripe:stripe').spaces.a?.state).toBe('on')
    expect(entry(catalogueFor(input({ state: on(stripe), outside: { a: reading([stripe], { plugins: { 'slack@market': 'switched-off' } }) } })), 'outside:plugin:stripe:stripe').spaces.a?.state).toBe('on')
    expect(entry(catalogueFor(input({ state: on(slack), outside: { a: reading([slack], { plugins: { 'claude.ai Slack@x': 'switched-off' } }) } })), 'outside:claude.ai Slack').spaces.a?.state).toBe('on')
  })

  it('a Claude Code plugin\'s server whose plugin its Claude folder enables nowhere is off-in-claude-code there', () => {
    const notEnabled = { plugins: { 'stripe@market': 'not-enabled' as const } }
    expect(entry(catalogueFor(input({ state: on(stripe), outside: { a: reading([stripe], notEnabled) } })), 'outside:plugin:stripe:stripe').spaces.a)
      .toEqual({ on: true, state: 'off-in-claude-code', claudePlugin: 'stripe@market' })
    // One switched off in Skills has a switch to turn it on again: it is named before one the folder leaves off.
    const both = { plugins: { 'stripe@market': 'not-enabled' as const, 'stripe@other': 'switched-off' as const } }
    expect(entry(catalogueFor(input({ state: on(stripe), outside: { a: reading([stripe], both) } })), 'outside:plugin:stripe:stripe').spaces.a)
      .toEqual({ on: true, state: 'plugin-off', claudePlugin: 'stripe@other' })
  })

  it('a plugin-off server names the plugin that is off in each space, from that space\'s own reading', () => {
    const spaces = [{ id: 'a', claude: signedIn }, { id: 'b', claude: signedIn }]
    const outside = {
      a: reading([stripe], { plugins: { 'stripe@market': 'switched-off' } }),
      b: reading([stripe], { plugins: { 'stripe@other': 'switched-off' } }),
    }
    const catalogue = catalogueFor(input({ state: setOutsideServer(on(stripe), 'b', stripe, true), spaces, outside }))
    expect(entry(catalogue, 'outside:plugin:stripe:stripe').spaces).toEqual({
      a: { on: true, state: 'plugin-off', claudePlugin: 'stripe@market' },
      b: { on: true, state: 'plugin-off', claudePlugin: 'stripe@other' },
    })
  })

  it('a space on a token says so before a plugin that is off', () => {
    const catalogue = catalogueFor(input({ state: on(stripe), spaces: [{ id: 'a', claude: { kind: 'token' } }], outside: { a: reading([stripe], { plugins: { 'stripe@market': 'switched-off' } }) } }))
    expect(entry(catalogue, 'outside:plugin:stripe:stripe').spaces.a).toEqual({ on: true, state: 'not-on-token' })
  })

  it('are signed out with the folder of a space whose account is signed out', () => {
    const spaces = [{ id: 'a', claude: { kind: 'account', signedIn: false, label: null } as const }]
    const catalogue = catalogueFor(input({ state: on(slack), spaces, outside: { a: reading([]) } }))
    expect(entry(catalogue, 'outside:claude.ai Slack').spaces.a).toEqual({ on: true, state: 'claude-signed-out' })
  })

  it('need a sign-in when Claude Code noted it, only while on', () => {
    const signIns: OutsideReading['signIns'] = { 'claude.ai Slack': 'needs-sign-in', 'plugin:stripe:stripe': 'needs-sign-in', github: 'signed-in' }
    const catalogue = catalogueFor(input({ state: on(slack, github), outside: { a: reading([slack, stripe, github], { signIns }) } }))
    expect(entry(catalogue, 'outside:claude.ai Slack').spaces.a).toEqual({ on: true, state: 'needs-sign-in' })
    expect(entry(catalogue, 'outside:plugin:stripe:stripe').spaces.a).toEqual({ on: false, state: 'off' })
    expect(entry(catalogue, 'outside:github').spaces.a?.state).toBe('on')
  })

  it('show a server the space switched on that no folder lists, from the state alone', () => {
    const catalogue = catalogueFor(input({ state: on(slack), outside: { a: reading(null) } }))
    expect(entry(catalogue, 'outside:claude.ai Slack')).toMatchObject({ origin: 'connector', target: 'https://mcp.slack.com' })
  })

  it('a `claude mcp add` server follows the list: on when listed, missing when the list lacks it, on while unknown', () => {
    expect(entry(catalogueFor(input({ state: on(github), outside: { a: reading([github]) } })), 'outside:github').spaces.a?.state).toBe('on')
    expect(entry(catalogueFor(input({ state: on(github), outside: { a: reading([slack]) } })), 'outside:github').spaces.a?.state).toBe('missing-in-account')
    expect(entry(catalogueFor(input({ state: on(github), outside: { a: reading(null) } })), 'outside:github').spaces.a?.state).toBe('on')
  })

  it('a `claude mcp add` server is not tied to the account: no token or signed-out state', () => {
    const token = [{ id: 'a', claude: { kind: 'token' } as const }]
    const out = [{ id: 'a', claude: { kind: 'account', signedIn: false, label: null } as const }]
    expect(entry(catalogueFor(input({ state: on(github), spaces: token, outside: { a: reading([github]) } })), 'outside:github').spaces.a?.state).toBe('on')
    expect(entry(catalogueFor(input({ state: on(github), spaces: out, outside: { a: reading([github]) } })), 'outside:github').spaces.a?.state).toBe('on')
  })

  it('are not offered in a space whose folder lists the others but not them, unless already on there', () => {
    const spaces = [{ id: 'a', claude: signedIn }, { id: 'b', claude: signedIn }, { id: 'c', claude: signedIn }]
    const state = setOutsideServer(on(slack), 'c', github, true)
    const catalogue = catalogueFor(input({ state, spaces, outside: { a: reading([slack, github]), b: reading([]), c: reading([slack]) } }))
    expect(entry(catalogue, 'outside:claude.ai Slack').spaces).toEqual({ a: { on: true, state: 'on' }, b: null, c: { on: false, state: 'off' } })
    expect(entry(catalogue, 'outside:github').spaces).toEqual({ a: { on: false, state: 'off' }, b: null, c: { on: true, state: 'missing-in-account' } })
  })

  it('are offered in a space whose list is unknown or was never read', () => {
    const spaces = [{ id: 'a', claude: signedIn }, { id: 'b', claude: signedIn }, { id: 'c', claude: signedIn }]
    const catalogue = catalogueFor(input({ state: on(slack), spaces, outside: { a: reading([slack]), b: reading(null) } }))
    expect(entry(catalogue, 'outside:claude.ai Slack').spaces).toEqual({ a: { on: true, state: 'on' }, b: { on: false, state: 'off' }, c: { on: false, state: 'off' } })
  })

  it('a command is a target without its arguments', () => {
    const withArgs = { name: 'fs', kind: 'claude-server' as const, command: 'npx -y server-fs --token abc' }
    expect(entry(catalogueFor(input({ outside: { a: reading([withArgs]) } })), 'outside:fs').target).toBe('npx')
  })
})

describe('project servers', () => {
  const docs: FoundProjectServer = { project: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json', name: 'docs', url: 'https://docs.example.com/mcp', selfAllowed: false }
  const tool: FoundProjectServer = { project: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json', name: 'tool', command: 'tool-mcp', selfAllowed: true }
  const spaces = [{ id: 'a', claude: signedIn }, { id: 'b', claude: signedIn }]

  it('are one entry per project and name, scoped to the project, null in a space without the project', () => {
    const catalogue = catalogueFor(input({ spaces, outside: {}, projects: { a: [docs, tool] } }))
    expect(entry(catalogue, 'project:p1:docs')).toMatchObject({
      origin: 'project', name: 'docs', parts: ['mcp'], target: 'https://docs.example.com', removable: false, locked: false,
      scope: { kind: 'project', projectId: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json' },
    })
    expect(entry(catalogue, 'project:p1:docs').spaces).toEqual({ a: { on: true, state: 'on' }, b: null })
    expect(entry(catalogue, 'project:p1:tool').target).toBe('tool-mcp')
  })

  it('are on without a projectOff record, off with it', () => {
    const state = setProjectServer(emptySpacePlugins(), 'a', { project: 'p1', name: 'docs' }, false)
    const catalogue = catalogueFor(input({ state, spaces, outside: {}, projects: { a: [docs, tool] } }))
    expect(entry(catalogue, 'project:p1:docs').spaces.a).toEqual({ on: false, state: 'off' })
    expect(entry(catalogue, 'project:p1:tool').spaces.a).toEqual({ on: true, state: 'on' })
  })

  it('are in every space that has the project, each with its own switch', () => {
    const state = setProjectServer(emptySpacePlugins(), 'b', { project: 'p1', name: 'docs' }, false)
    const catalogue = catalogueFor(input({ state, spaces, outside: {}, projects: { a: [docs], b: [docs] } }))
    expect(entry(catalogue, 'project:p1:docs').spaces).toEqual({ a: { on: true, state: 'on' }, b: { on: false, state: 'off' } })
  })

  describe('sameNameIn: the other projects of a space that define a server of the same name', () => {
    const docs2: FoundProjectServer = { project: 'p2', projectName: 'Blog', file: '/work/blog/.mcp.json', name: 'docs', url: 'https://docs.example.com/other', selfAllowed: false }
    const docs3: FoundProjectServer = { project: 'p3', projectName: 'Atlas', file: '/work/atlas/.mcp.json', name: 'docs', command: 'docs-mcp', selfAllowed: false }
    const sameName = (projects: Record<string, FoundProjectServer[]>, id: string) => {
      const scope = entry(catalogueFor(input({ spaces, outside: {}, projects })), id).scope
      if (scope.kind !== 'project') throw new Error('expected a project entry')
      return scope.sameNameIn
    }

    it('names the other project in the space for each of two projects that both define docs', () => {
      const projects = { a: [docs, docs2] }
      expect(sameName(projects, 'project:p1:docs')).toEqual({ a: ['Blog'] })
      expect(sameName(projects, 'project:p2:docs')).toEqual({ a: ['Shop'] })
    })

    it('lists the other projects sorted and without repeats', () => {
      expect(sameName({ a: [docs, docs3, docs2, { ...docs2, file: '/work/blog/other.json' }] }, 'project:p1:docs')).toEqual({ a: ['Atlas', 'Blog'] })
    })

    it('has no key for a single project, or for a different name in another project', () => {
      expect(sameName({ a: [docs] }, 'project:p1:docs')).toEqual({})
      expect(sameName({ a: [docs, { ...docs2, name: 'other' }] }, 'project:p1:docs')).toEqual({})
    })

    it('does not count the same project in two spaces as a duplicate', () => {
      expect(sameName({ a: [docs], b: [docs] }, 'project:p1:docs')).toEqual({})
    })

    it('keys only the space where the duplicate is', () => {
      expect(sameName({ a: [docs, docs2], b: [docs] }, 'project:p1:docs')).toEqual({ a: ['Blog'] })
    })
  })
})

describe('the catalogue as a whole', () => {
  it('lists plugins, then outside servers by name, then project servers', () => {
    const state = setOutsideServer(emptySpacePlugins(), 'a', slack, true)
    const docs: FoundProjectServer = { project: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json', name: 'docs', url: 'https://docs.example.com/mcp', selfAllowed: false }
    const catalogue = catalogueFor(input({ manifests: [brain], state, outside: { a: reading([stripe, slack]) }, projects: { a: [docs] } }))
    expect(catalogue.map((e) => e.id)).toEqual(['plugin:brain', 'outside:claude.ai Slack', 'outside:plugin:stripe:stripe', 'project:p1:docs'])
  })

  it('carries no secret: nothing of a connection or an argument is in an entry', () => {
    const connection: Connection = { id: 'c1', plugin: 'lookup', label: 'x', values: { token: 'secret-value-123', relayKey: 'relay-secret-456' } }
    const state = setPlugin(emptySpacePlugins(), 'a', 'lookup', { connections: ['c1'] })
    const json = JSON.stringify(catalogueFor(input({ state, connections: [connection] })))
    expect(json).not.toContain('secret-value-123')
    expect(json).not.toContain('relay-secret-456')
    expect(json).not.toContain('--token')
  })
})
