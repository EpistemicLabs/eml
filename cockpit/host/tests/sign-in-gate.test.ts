import { describe, it, expect } from 'vitest'
import { readManifest, type PluginManifest } from '../src/domain/plugin-manifest.js'
import { emptySpacePlugins, setPlugin, type Connection } from '../src/domain/space-plugins.js'
import { readNeeds, signInAsk, signInGaps } from '../src/domain/sign-in-gate.js'
import { recordKeeping, newRecord } from '../src/domain/job.js'
import { qwenPluginEntries, qwenServerArgs, serverArgsOf } from '../src/infrastructure/providers/qwen/plugin-servers.js'

// The sign-in check before a run (domain/sign-in-gate.ts) and the plugin servers for Qwen Code. Every value is a placeholder.

const manifest = (raw: unknown): PluginManifest => {
  const result = readManifest(raw, 'custom')
  if (!result.ok) throw new Error(result.reason)
  return result.manifest
}
const mixpanel = manifest({ id: 'mixpanel', name: 'Mixpanel', tier: 'custom', auth: { kind: 'mcp-oauth' }, parts: { mcp: { transport: 'http', serverName: 'mixpanel', url: 'https://mcp.example.com/mcp', headers: {} } } })
const mail = manifest({ id: 'mail', name: 'Mail', tier: 'custom', auth: { kind: 'mcp-oauth' }, parts: { mcp: { transport: 'http', serverName: 'mail', url: 'https://mail.example.com/mcp', headers: {} } } })
const local = manifest({ id: 'health', name: 'Health', tier: 'custom', parts: { mcp: { transport: 'stdio', command: 'health-mcp', args: [], env: {} } } })
const NOW = Date.parse('2026-12-02T00:00:00Z')
const oauth = (id: string, plugin: string, extra: Partial<Connection> = {}): Connection => ({
  id, plugin, label: id, values: { tokenEndpoint: 'https://example.com/token', accessToken: 'a', refreshToken: 'r', expiresAt: String(NOW + 3600_000), relayKey: 'k' }, ...extra,
})

describe('signInGaps', () => {
  const state = [
    (s: ReturnType<typeof emptySpacePlugins>) => setPlugin(s, 'a', 'mixpanel', { connections: ['mp'] }),
    (s: ReturnType<typeof emptySpacePlugins>) => setPlugin(s, 'a', 'mail', { connections: ['work', 'invoice'] }),
    (s: ReturnType<typeof emptySpacePlugins>) => setPlugin(s, 'a', 'health', { connections: [] }),
  ].reduce((s, f) => f(s), emptySpacePlugins())
  const manifests = [mixpanel, mail, local]

  it('finds nothing while the sign-ins work, an access token that ran out included (the relay renews it)', () => {
    const connections = [oauth('mp', 'mixpanel', { values: { ...oauth('mp', 'mixpanel').values, expiresAt: String(NOW - 1) } }), oauth('work', 'mail'), oauth('invoice', 'mail', { slug: 'invoice' })]
    expect(signInGaps(['mixpanel', 'mail', 'health'], 'a', state, manifests, connections, NOW)).toEqual([])
  })

  it('names a sign-in the server refused, one never picked in the space and a plugin off there', () => {
    const connections = [oauth('mp', 'mixpanel', { signInNeeded: true, label: 'Analytics' }), oauth('work', 'mail'), oauth('invoice', 'mail', { slug: 'invoice' })]
    expect(signInGaps(['Mixpanel'], 'a', state, manifests, connections, NOW)).toEqual([{ server: 'Mixpanel', plugin: 'Mixpanel', why: 'refused', label: 'Analytics' }])
    expect(signInGaps(['mixpanel'], 'b', state, manifests, connections, NOW)).toEqual([{ server: 'mixpanel', plugin: 'Mixpanel', why: 'off' }])
    const none = setPlugin(state, 'a', 'mixpanel', { connections: [] })
    expect(signInGaps(['mixpanel'], 'a', none, manifests, connections, NOW)).toEqual([{ server: 'mixpanel', plugin: 'Mixpanel', why: 'none' }])
  })

  it('a second sign-in\'s server is that sign-in alone; the plugin\'s own name is all of them', () => {
    const connections = [oauth('mp', 'mixpanel'), oauth('work', 'mail'), oauth('invoice', 'mail', { slug: 'invoice', signInNeeded: true })]
    expect(signInGaps(['mail-invoice'], 'a', state, manifests, connections, NOW)).toEqual([{ server: 'mail-invoice', plugin: 'Mail', why: 'refused', label: 'invoice' }])
    expect(signInGaps(['mail'], 'a', state, manifests, connections, NOW)).toEqual([{ server: 'mail', plugin: 'Mail', why: 'refused', label: 'invoice' }])
  })

  it('does not check a name that is no cockpit plugin (a claude.ai connector), nor a local server without a sign-in', () => {
    expect(signInGaps(['claude-docs', 'health'], 'a', state, manifests, [], NOW)).toEqual([])
  })

  it('asks in words the owner can act on', () => {
    expect(signInAsk([{ server: 'mixpanel', plugin: 'Mixpanel', why: 'refused', label: 'Analytics' }, { server: 'mail', plugin: 'Mail', why: 'off' }]))
      .toBe('A run of this task needs Mixpanel, Mail: sign in to Mixpanel again (Analytics); switch Mail on in this space (Settings › Plugins), then mark this done. The run waits until then and does not start without it.')
  })
})

describe('readNeeds and the record that keeps them', () => {
  it('takes server names, lower case and once each, and refuses anything else', () => {
    expect(readNeeds(['Mixpanel', 'mixpanel', 'gmail-invoice'])).toEqual(['mixpanel', 'gmail-invoice'])
    expect(readNeeds([])).toEqual([])
    expect(readNeeds('mixpanel')).toBeNull()
    expect(readNeeds(['has space'])).toBeNull()
    expect(readNeeds(Array.from({ length: 21 }, (_, i) => `s${i}`))).toBeNull()
  })

  it('a record that names what its runs need stays, like a limit', () => {
    const record = newRecord({ id: 't', spaceId: null }, '2026-12-02T00:00:00.000Z')
    expect(recordKeeping(record, 'open', []).remove).toBe(true)
    expect(recordKeeping({ ...record, needs: ['mixpanel'] }, 'open', []).remove).toBe(false)
  })
})

describe('plugin servers for Qwen Code', () => {
  const relay = { type: 'http' as const, url: 'http://127.0.0.1:4317/mcp-relay/mp', headers: { 'x-eml-relay-key': 'k' } }
  it('writes each server once, by name, and a name two spaces fill differently twice', () => {
    const { servers, names } = qwenPluginEntries({
      a: { mixpanel: relay, health: { type: 'stdio', command: 'health-mcp', args: ['--x'], env: {} } },
      b: { mixpanel: relay, cockpit: { type: 'sse', url: 'https://example.com/sse', headers: {} } },
      c: { mixpanel: { ...relay, url: 'http://127.0.0.1:4317/mcp-relay/mp2' } },
    })
    expect(servers).toEqual({
      mixpanel: { httpUrl: relay.url, headers: relay.headers },
      // The session's variables blanked: Qwen Code hands its own environment to a stdio server (qwen/env.ts).
      health: { command: 'health-mcp', args: ['--x'], env: expect.objectContaining({ COCKPIT_MCP_TOKEN: '', COCKPIT_SPAWN_TOKEN: '', OPENAI_API_KEY: '' }) },
      cockpit_2: { url: 'https://example.com/sse' },
      mixpanel_2: { httpUrl: 'http://127.0.0.1:4317/mcp-relay/mp2', headers: relay.headers },
    })
    expect(names).toEqual({ a: ['health', 'mixpanel'], b: ['cockpit_2', 'mixpanel'], c: ['mixpanel_2'] })
  })

  it('a session starts the cockpit\'s servers and its space\'s, narrowed by its tool profile', () => {
    expect(qwenServerArgs(['mixpanel', 'health'], null)).toEqual(['--allowed-mcp-server-names', 'eml_brain', 'cockpit', 'mixpanel', 'health'])
    expect(qwenServerArgs(['mixpanel', 'health'], [])).toEqual(['--allowed-mcp-server-names', 'eml_brain', 'cockpit'])
    expect(qwenServerArgs(['mixpanel', 'health'], ['health'])).toEqual(['--allowed-mcp-server-names', 'eml_brain', 'cockpit', 'health'])
  })

  it('the chat runtime takes the same list from the launch', () => {
    expect(serverArgsOf(['qwen', '--session-id', 's', '--allowed-mcp-server-names', 'eml_brain', 'cockpit', 'mixpanel', '--approval-mode', 'auto'])).toEqual(['--allowed-mcp-server-names', 'eml_brain', 'cockpit', 'mixpanel'])
    expect(serverArgsOf(['qwen'])).toEqual([])
  })
})
