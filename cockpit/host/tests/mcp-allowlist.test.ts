import { describe, it, expect } from 'vitest'
import { allowlistFor } from '../src/domain/mcp-allowlist.js'

// The MCP servers a space's Claude Code sessions may load (settings.json allowedMcpServers). Claude Code matches a
// stdio server by its name and an http/sse server only by its URL. Every value here is a placeholder.

const brainUrl = 'http://127.0.0.1:4317/mcp'
const brain = { serverUrl: brainUrl }

describe('allowlistFor', () => {
  it('nothing on: the brain only, never an empty or absent list', () => {
    expect(allowlistFor({ brainUrl, pluginServers: {}, outsideOn: [] })).toEqual({ entries: [brain], problems: [] })
  })

  it('a stdio plugin server by its name', () => {
    const lookup = { type: 'stdio', command: 'lookup-mcp', args: [], env: {} }
    expect(allowlistFor({ brainUrl, pluginServers: { lookup }, outsideOn: [] }).entries).toEqual([brain, { serverName: 'lookup' }])
  })

  it('a stdio server of an agent\'s own MCP file, written without a type, by its name', () => {
    expect(allowlistFor({ brainUrl, pluginServers: { gmail: { command: 'gmail-mcp' } }, outsideOn: [] }).entries).toEqual([brain, { serverName: 'gmail' }])
  })

  it('a relay plugin and a remote http or sse server by their URL', () => {
    const relay = { type: 'http', url: 'http://127.0.0.1:4317/mcp-relay/plugin/whatsapp', headers: {} }
    const sse = { type: 'sse', url: 'https://mcp.example.com/sse', headers: {} }
    expect(allowlistFor({ brainUrl, pluginServers: { whatsapp: relay, events: sse }, outsideOn: [] }).entries)
      .toEqual([brain, { serverUrl: relay.url }, { serverUrl: sse.url }])
  })

  it('a claude.ai connector and a Claude Code plugin server by their URL', () => {
    const { entries, problems } = allowlistFor({
      brainUrl,
      pluginServers: {},
      outsideOn: [
        { name: 'claude.ai Slack', kind: 'connector', url: 'https://mcp.slack.com/mcp' },
        { name: 'plugin:stripe:stripe', kind: 'claude-plugin', url: 'https://mcp.stripe.com' },
      ],
    })
    expect(problems).toEqual([])
    expect(entries).toEqual([brain, { serverUrl: 'https://mcp.slack.com/mcp' }, { serverUrl: 'https://mcp.stripe.com' }])
  })

  it('a Claude Code plugin\'s stdio server by its name', () => {
    expect(allowlistFor({ brainUrl, pluginServers: {}, outsideOn: [{ name: 'plugin:fmt:fmt', kind: 'claude-plugin', stdio: true }] }).entries)
      .toEqual([brain, { serverName: 'plugin:fmt:fmt' }])
  })

  it('leaves out an outside server whose URL is unknown, and says so', () => {
    expect(allowlistFor({ brainUrl, pluginServers: {}, outsideOn: [{ name: 'claude.ai Drive', kind: 'connector' }] })).toEqual({
      entries: [brain],
      problems: ['claude.ai Drive: left out, the cockpit does not know its address; switch it off and on again in Settings › Plugins'],
    })
  })

  it('names each entry once (one URL serves a connector and a plugin server)', () => {
    const slack = 'https://mcp.slack.com/mcp'
    const { entries } = allowlistFor({
      brainUrl,
      pluginServers: { eml_brain: { type: 'http', url: brainUrl, headers: {} } },
      outsideOn: [{ name: 'claude.ai Slack', kind: 'connector', url: slack }, { name: 'plugin:slack:slack', kind: 'claude-plugin', url: slack }],
    })
    expect(entries).toEqual([brain, { serverUrl: slack }])
  })
  it('a server of a project\'s .mcp.json by its URL when it has one, by its name when it is stdio', () => {
    const { entries } = allowlistFor({
      brainUrl,
      pluginServers: {},
      outsideOn: [],
      projectOn: [{ name: 'docs', url: 'https://docs.example.com/mcp' }, { name: 'local-tool' }],
    })
    expect(entries).toEqual([brain, { serverUrl: 'https://docs.example.com/mcp' }, { serverName: 'local-tool' }])
  })

  it('names a project server once, also when a plugin or an outside server has the same URL', () => {
    const shared = 'https://mcp.example.com/mcp'
    const { entries } = allowlistFor({
      brainUrl,
      pluginServers: { events: { type: 'http', url: shared, headers: {} } },
      outsideOn: [{ name: 'claude.ai Events', kind: 'connector', url: shared }],
      projectOn: [{ name: 'events', url: shared }, { name: 'tool' }, { name: 'tool' }],
    })
    expect(entries).toEqual([brain, { serverUrl: shared }, { serverName: 'tool' }])
  })

  it('needs no project servers: an absent list adds nothing', () => {
    expect(allowlistFor({ brainUrl, pluginServers: {}, outsideOn: [] }).entries).toEqual([brain])
  })
})
