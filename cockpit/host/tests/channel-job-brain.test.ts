import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-job-brain-test-'))
process.env.EML_COCKPIT_HOME = home

const { writeSpaceFiles, writeLimitedMcpConfig } = await import('../src/infrastructure/providers/claude/isolation.js')
const { channelJobProfile } = await import('../src/domain/tool-profile.js')
const { MCP_SESSION_HEADER, MCP_TOKEN_HEADER } = await import('../src/infrastructure/providers/shared.js')

const SPACE = 'fe2dcdfb-0000-4bb3-a3b4-d5261f93e165'
const host = { mcpUrl: 'http://127.0.0.1:60000/mcp', hooksUrl: 'http://127.0.0.1:60000/hooks', mcpToken: 'space-mcp-token' }
const bridge = { type: 'stdio', command: 'node', args: ['channel-bridge-mcp.cjs'], env: { CHANNEL_BRIDGE_JOB_ID: 'job-1' } }

afterAll(() => rmSync(home, { recursive: true, force: true }))

describe('a limited channel job reaches its brain through the host endpoint', () => {
  it('keeps the space\'s brain entry as it is (endpoint, space token, the session\'s own id) next to the bridge, and nothing else of the space', () => {
    const runtime = { configDir: join(home, 'agents', 'test-agent', 'claude-config'), mcpServers: { gmail: { command: 'gmail-mcp' } } }
    const files = writeSpaceFiles(SPACE, join(home, 'turn-hook.json'), host, { mcpServers: runtime.mcpServers, outsideOn: [] }, runtime.configDir)
    const profile = channelJobProfile(null, [])
    const file = writeLimitedMcpConfig(files.mcpConfig, 'session-1', profile.mcpServers, { channel_bridge: bridge })

    const written = JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: Record<string, Record<string, unknown>> }
    expect(Object.keys(written.mcpServers).sort()).toEqual(['channel_bridge', 'eml_brain'])
    expect(written.mcpServers.eml_brain).toEqual({
      type: 'http',
      url: host.mcpUrl,
      // The endpoint picks the space by this token and checks the session against the ledger (brain-mcp.ts).
      headers: { [MCP_TOKEN_HEADER]: host.mcpToken, [MCP_SESSION_HEADER]: '${COCKPIT_SESSION_ID}' },
    })
    expect(written.mcpServers.channel_bridge).toEqual(bridge)
    // Beside the space's own file, in the agent's folder, owner-only.
    expect(file).toBe(join(runtime.configDir, 'spaces', SPACE, 'mcp-session-1.json'))
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })
})

describe('a space\'s session files follow its plugins', () => {
  it('puts the plugin servers next to the brain, and allows them, the brain and the outside servers on, nothing else', () => {
    const space = '0b6f7e7a-0000-4bb3-a3b4-d5261f93e165'
    const plugins = { mcpServers: { lookup: { type: 'stdio' as const, command: 'lookup-mcp', args: [], env: {} } }, outsideOn: [{ name: 'claude.ai Slack', kind: 'connector' as const, url: 'https://mcp.slack.com/mcp' }] }
    const files = writeSpaceFiles(space, join(home, 'turn-hook.json'), host, plugins)
    const mcp = JSON.parse(readFileSync(files.mcpConfig, 'utf8')) as { mcpServers: Record<string, unknown> }
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(['eml_brain', 'lookup'])
    const settings = JSON.parse(readFileSync(files.settings, 'utf8')) as Record<string, unknown>
    expect(settings.allowedMcpServers).toEqual([{ serverUrl: host.mcpUrl }, { serverName: 'lookup' }, { serverUrl: 'https://mcp.slack.com/mcp' }])
    expect(settings).not.toHaveProperty('deniedMcpServers')
    // Nothing on: the brain alone, never an absent list (which would allow every server).
    const plain = writeSpaceFiles(space, join(home, 'turn-hook.json'), host)
    expect(JSON.parse(readFileSync(plain.settings, 'utf8')).allowedMcpServers).toEqual([{ serverUrl: host.mcpUrl }])
  })

  it('writes the same files into an agent\'s own folder', () => {
    const configDir = join(home, 'agents', 'vega', 'claude-config')
    const files = writeSpaceFiles(SPACE, join(home, 'turn-hook.json'), host, { mcpServers: {}, outsideOn: [] }, configDir)
    expect(files.settings).toBe(join(configDir, 'spaces', SPACE, 'settings.json'))
    expect(JSON.parse(readFileSync(files.settings, 'utf8')).allowedMcpServers).toEqual([{ serverUrl: host.mcpUrl }])
  })
})
