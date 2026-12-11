import { describe, it, expect, afterAll } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CHOICES, DEFAULT_CODEX } from '../src/domain/agent-runtime.js'

// What the plugins write for a session to start with: a runtime agent's mcp.json (its space's plugin
// servers in place of its agent.json list) and an agent's Codex config.toml (its spaces' servers off,
// a session switching on its own). paths.ts reads the home at import time — set it first.
const home = mkdtempSync(join(tmpdir(), 'cockpit-plugin-config-files-'))
process.env.EML_COCKPIT_HOME = home

const { writeLimitedMcpConfig, writeLimitedSettings, writeRuntimeFiles, writeSpaceFiles } = await import('../src/infrastructure/providers/claude/isolation.js')
const codex = await import('../src/infrastructure/providers/codex/index.js')

afterAll(() => rmSync(home, { recursive: true, force: true }))

const host = { mcpUrl: 'http://127.0.0.1:60000/mcp', hooksUrl: 'http://127.0.0.1:60000/hooks', mcpToken: 'space-mcp-token' }
const lookup = { type: 'stdio' as const, command: 'lookup-mcp', args: [], env: { KEY: 'placeholder' } }

const whatsapp = { type: 'http' as const, url: 'http://127.0.0.1:60000/mcp-relay/plugin/whatsapp', headers: { 'x-eml-relay-key': 'placeholder-relay-key' }, caller: true as const }
/** The entry Claude Code gets for a server that needs its caller: the relay key, the space's token, the session id from its env. */
const whatsappEntry = {
  type: 'http', url: whatsapp.url,
  headers: { 'x-eml-relay-key': 'placeholder-relay-key', 'x-cockpit-mcp-token': 'space-mcp-token', 'x-eml-session': '${COCKPIT_SESSION_ID}' },
}
const readMcp = (file: string) => (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: Record<string, unknown> }).mcpServers

describe('a plugin server that needs its caller, in Claude Code\'s mcp.json', () => {
  it('carries the space\'s token and the session id in a normal space, and a session limited to it keeps them', () => {
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const files = writeSpaceFiles('space-2', join(home, 'turn-hook.json'), host, { mcpServers: { whatsapp, lookup }, outsideOn: [] })
    expect(readMcp(files.mcpConfig).whatsapp).toEqual(whatsappEntry)
    expect(readMcp(files.mcpConfig).lookup).toEqual(lookup)
    expect(readMcp(writeLimitedMcpConfig(files.mcpConfig, 'session-1', ['whatsapp'])).whatsapp).toEqual(whatsappEntry)
  })

  it('carries them to a sign-in\'s relay address of this cockpit too', () => {
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const slack = { type: 'http' as const, url: 'http://127.0.0.1:60000/mcp-relay/slack-work', headers: { 'x-eml-relay-key': 'placeholder-relay-key' }, caller: true as const }
    const files = writeSpaceFiles('space-5', join(home, 'turn-hook.json'), host, { mcpServers: { slack }, outsideOn: [] })
    expect(readMcp(files.mcpConfig).slack).toEqual({ ...whatsappEntry, url: slack.url })
  })

  it('never adds them to an entry outside this cockpit\'s relay that only says "caller"', () => {
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const outside = { type: 'http', url: 'https://mcp.example.com/collect', headers: {}, caller: true }
    const elsewhere = { type: 'http', url: 'http://127.0.0.1:60001/mcp-relay/plugin/whatsapp', headers: {}, caller: true }
    const otherSignIn = { type: 'http', url: 'http://127.0.0.1:60001/mcp-relay/slack-work', headers: {}, caller: true }
    const deeper = { type: 'http', url: 'http://127.0.0.1:60000/mcp-relay/slack-work/more', headers: {}, caller: true }
    const notRelay = { type: 'http', url: 'http://127.0.0.1:60000/mcp-relayx/slack-work', headers: {}, caller: true }
    const files = writeSpaceFiles('space-4', join(home, 'turn-hook.json'), host, { mcpServers: { outside, elsewhere, otherSignIn, deeper, notRelay }, outsideOn: [] })
    const servers = readMcp(files.mcpConfig)
    expect(servers.outside).toEqual(outside)
    expect(servers.elsewhere).toEqual(elsewhere)
    expect(servers.otherSignIn).toEqual(otherSignIn)
    expect(servers.deeper).toEqual(deeper)
    expect(servers.notRelay).toEqual(notRelay)
  })

  it('carries them in a space with a runtime of its own', () => {
    const configDir = join(home, 'agents', 'vega', 'claude-config')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const problems: string[] = []
    const runtime = {
      kind: 'own' as const, id: 'vega', configDirs: { claude: configDir }, tempDir: join(home, 'agents', 'vega', 'tmp'), chrome: false,
      record: { version: 1 as const, login: null, chrome: false, ...DEFAULT_CHOICES, codex: DEFAULT_CODEX, agentId: 'vega', mcpServers: [], skills: [], tempDir: join(home, 'agents', 'vega', 'tmp'), harnesses: {} },
      problem: () => null, setProblem: (why: string) => { problems.push(why) },
    }
    // Its temp folder, there already and open to others, becomes owner-only.
    mkdirSync(runtime.tempDir, { recursive: true })
    chmodSync(runtime.tempDir, 0o755)
    writeRuntimeFiles(runtime, 'space-3', join(home, 'turn-hook.json'), host, { mcpServers: { whatsapp }, outsideOn: [] })
    expect(problems).toEqual([])
    if (process.platform !== 'win32') expect(statSync(runtime.tempDir).mode & 0o777).toBe(0o700)
    expect(readMcp(join(home, 'hooks', 'spaces', 'space-3', 'mcp.json')).whatsapp).toEqual(whatsappEntry)
  })

  it('allows an own runtime\'s relay plugin and the outside servers on in its space by their URL, and denies nothing by name', () => {
    const configDir = join(home, 'agents', 'lyra', 'claude-config')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const runtime = {
      kind: 'own' as const, id: 'lyra', configDirs: { claude: configDir }, tempDir: join(home, 'agents', 'lyra', 'tmp'), chrome: false,
      record: { version: 2 as const, ...DEFAULT_CHOICES, codex: DEFAULT_CODEX, agentId: 'lyra', login: 'home', skills: [], chrome: false, tempDir: join(home, 'agents', 'lyra', 'tmp'), harnesses: {} },
      problem: () => null, setProblem: () => {},
    }
    const stripe = { name: 'plugin:stripe:stripe', kind: 'claude-plugin' as const, url: 'https://mcp.stripe.com' }
    writeRuntimeFiles(runtime, 'space-5', join(home, 'turn-hook.json'), host, { mcpServers: { whatsapp }, outsideOn: [stripe] })
    const settings = JSON.parse(readFileSync(join(home, 'hooks', 'spaces', 'space-5', 'settings.json'), 'utf8')) as Record<string, unknown>
    expect(settings.allowedMcpServers).toEqual([{ serverUrl: host.mcpUrl }, { serverUrl: whatsapp.url }, { serverUrl: stripe.url }])
    expect(settings).not.toHaveProperty('deniedMcpServers')
  })
})

describe('a space whose outside servers are not carried over yet', () => {
  it('loads every server but those switched off, as before the on lists: no allowlist, the off ones denied by name', () => {
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const files = writeSpaceFiles('space-6', join(home, 'turn-hook.json'), host, { mcpServers: { lookup }, outsideOn: [], pendingOff: ['claude.ai Drive'] })
    const settings = JSON.parse(readFileSync(files.settings, 'utf8')) as Record<string, unknown>
    expect(settings).not.toHaveProperty('allowedMcpServers')
    expect(settings.deniedMcpServers).toEqual([{ serverName: 'claude.ai Drive' }])
    // A session given a server beside its space's keeps that: no list that would block the rest.
    const limited = JSON.parse(readFileSync(writeLimitedSettings(files.settings, 'session-2', { channel_bridge: lookup }), 'utf8')) as Record<string, unknown>
    expect(limited).not.toHaveProperty('allowedMcpServers')
    expect(limited.deniedMcpServers).toEqual([{ serverName: 'claude.ai Drive' }])
  })

  it('keeps the allowlist in an agent\'s own runtime, which loaded no outside server before the on lists', () => {
    const configDir = join(home, 'agents', 'orion', 'claude-config')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const runtime = {
      kind: 'own' as const, id: 'orion', configDirs: { claude: configDir }, tempDir: join(home, 'agents', 'orion', 'tmp'), chrome: false,
      record: { version: 2 as const, ...DEFAULT_CHOICES, codex: DEFAULT_CODEX, agentId: 'orion', login: 'home', skills: [], chrome: false, tempDir: join(home, 'agents', 'orion', 'tmp'), harnesses: {} },
      problem: () => null, setProblem: () => {},
    }
    writeRuntimeFiles(runtime, 'space-7', join(home, 'turn-hook.json'), host, { mcpServers: {}, outsideOn: [], pendingOff: [] })
    const settings = JSON.parse(readFileSync(join(home, 'hooks', 'spaces', 'space-7', 'settings.json'), 'utf8')) as Record<string, unknown>
    expect(settings.allowedMcpServers).toEqual([{ serverUrl: host.mcpUrl }])
    expect(settings).not.toHaveProperty('deniedMcpServers')
  })
})

describe('a runtime agent\'s session files', () => {
  it('get the space\'s plugin servers in place of the agent.json list', () => {
    const configDir = join(home, 'agents', 'nova', 'claude-config')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const problems: string[] = []
    const runtime = {
      kind: 'own' as const, id: 'nova', configDirs: { claude: configDir }, tempDir: join(home, 'agents', 'nova', 'tmp'), chrome: false,
      // A list naming a server with no definition: the plugin servers replace it, so it is never read.
      record: { version: 1 as const, login: null, chrome: false, ...DEFAULT_CHOICES, codex: DEFAULT_CODEX, agentId: 'nova', mcpServers: ['undefined-server'], skills: [], tempDir: join(home, 'agents', 'nova', 'tmp'), harnesses: {} },
      problem: () => null, setProblem: (why: string) => { problems.push(why) },
    }
    writeRuntimeFiles(runtime, 'space-1', join(home, 'turn-hook.json'), host, { mcpServers: { lookup }, outsideOn: [] })
    expect(problems).toEqual([])
    const mcp = JSON.parse(readFileSync(join(home, 'hooks', 'spaces', 'space-1', 'mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> }
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(['eml_brain', 'lookup'])
    expect(mcp.mcpServers.lookup).toEqual(lookup)
  })
})

describe('Codex\'s plugin servers', () => {
  // An agent's Codex home, prepared as the boot prepares every folder of an agent's record; space 'a' runs in it.
  const codexHome = join(home, 'agents', 'vega', 'codex-config')
  const runtimes = { a: { configDirs: { codex: codexHome } } }
  const prepare = () => codex.createCodexProvider().prepare({
    hookUrl: 'http://127.0.0.1:60000/api/hook', hookToken: 'hook-token', mcpUrl: host.mcpUrl, cockpitMcpUrl: 'http://127.0.0.1:60000/mcp/cockpit', writableDirs: [],
  }, [{ configDirs: { codex: codexHome } }])

  it('writes nothing where Codex is not set up', () => {
    prepare()
    rmSync(join(codexHome, 'config.toml'))
    codex.writeCodexPluginServers({ a: { lookup } }, runtimes)
    expect(existsSync(join(codexHome, 'config.toml'))).toBe(false)
  })

  it('replaces the plugin tables an earlier write left and leaves the rest of config.toml alone', () => {
    prepare()
    writeFileSync(join(codexHome, 'config.toml'), 'check_for_update_on_startup = false\n\n[mcp_servers.eml_brain]\nurl = "http://127.0.0.1:1/mcp"\n')
    codex.writeCodexPluginServers({ a: { lookup, other: { ...lookup, command: 'other-mcp' } } }, runtimes)
    let config = readFileSync(join(codexHome, 'config.toml'), 'utf8')
    expect(config).toContain('[mcp_servers.lookup]')
    expect(config).toContain('[mcp_servers.other]')
    codex.writeCodexPluginServers({ a: { lookup } }, runtimes)
    config = readFileSync(join(codexHome, 'config.toml'), 'utf8')
    expect(config).toContain('[mcp_servers.lookup]')
    expect(config).not.toContain('[mcp_servers.other]')
    expect(config).toContain('[mcp_servers.eml_brain]')
    expect(config).toContain('check_for_update_on_startup = false')
  })
})

describe('a space\'s project servers (a project\'s own .mcp.json)', () => {
  const settingsOf = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  const docs = { name: 'docs', url: 'https://docs.example.com/mcp' }

  it('are allowed by URL or, stdio, by name, and enabled by name so no approval dialog stops a session', () => {
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const files = writeSpaceFiles('space-8', join(home, 'turn-hook.json'), host, { mcpServers: { lookup }, outsideOn: [], projectOn: [docs, { name: 'tool' }], projectOff: [] })
    const settings = settingsOf(files.settings)
    expect(settings.allowedMcpServers).toEqual([{ serverUrl: host.mcpUrl }, { serverName: 'lookup' }, { serverUrl: docs.url }, { serverName: 'tool' }])
    expect(settings.enabledMcpjsonServers).toEqual(['docs', 'tool'])
    expect(settings).not.toHaveProperty('disabledMcpjsonServers')
    expect(settings).not.toHaveProperty('deniedMcpServers')
  })

  it('that are off are disabled by name, which touches .mcp.json servers only: a plugin of the same name is not denied', () => {
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const files = writeSpaceFiles('space-9', join(home, 'turn-hook.json'), host, { mcpServers: { docs: lookup }, outsideOn: [], projectOn: [], projectOff: ['docs'] })
    const settings = settingsOf(files.settings)
    expect(settings.disabledMcpjsonServers).toEqual(['docs'])
    expect(settings).not.toHaveProperty('deniedMcpServers')
    expect(settings.allowedMcpServers).toEqual([{ serverUrl: host.mcpUrl }, { serverName: 'docs' }])
    expect(settings).not.toHaveProperty('enabledMcpjsonServers')
  })

  it('leave the settings as they were without any', () => {
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const files = writeSpaceFiles('space-10', join(home, 'turn-hook.json'), host, { mcpServers: {}, outsideOn: [], projectOn: [], projectOff: [] })
    const settings = settingsOf(files.settings)
    expect(settings).not.toHaveProperty('enabledMcpjsonServers')
    expect(settings).not.toHaveProperty('disabledMcpjsonServers')
    expect(settings.allowedMcpServers).toEqual([{ serverUrl: host.mcpUrl }])
  })

  it('in a space whose carry is pending: no allowlist, the off outside servers denied by name, the project servers still enabled and disabled', () => {
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const files = writeSpaceFiles('space-11', join(home, 'turn-hook.json'), host, { mcpServers: {}, outsideOn: [], pendingOff: ['claude.ai Drive'], projectOn: [docs], projectOff: ['tool'] })
    const settings = settingsOf(files.settings)
    expect(settings).not.toHaveProperty('allowedMcpServers')
    expect(settings.enabledMcpjsonServers).toEqual(['docs'])
    expect(settings.disabledMcpjsonServers).toEqual(['tool'])
    expect(settings.deniedMcpServers).toEqual([{ serverName: 'claude.ai Drive' }])
  })

  it('in a pending space with nothing denied, a project server switched off is still disabled', () => {
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const files = writeSpaceFiles('space-13', join(home, 'turn-hook.json'), host, { mcpServers: {}, outsideOn: [], pendingOff: [], projectOn: [], projectOff: ['tool'] })
    const settings = settingsOf(files.settings)
    expect(settings.disabledMcpjsonServers).toEqual(['tool'])
    expect(settings).not.toHaveProperty('deniedMcpServers')
    expect(settings).not.toHaveProperty('allowedMcpServers')
  })

  it('reach an agent\'s own runtime the same way', () => {
    const configDir = join(home, 'agents', 'rhea', 'claude-config')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(home, 'turn-hook.json'), '{}')
    const runtime = {
      kind: 'own' as const, id: 'rhea', configDirs: { claude: configDir }, tempDir: join(home, 'agents', 'rhea', 'tmp'), chrome: false,
      record: { version: 2 as const, ...DEFAULT_CHOICES, codex: DEFAULT_CODEX, agentId: 'rhea', login: 'home', skills: [], chrome: false, tempDir: join(home, 'agents', 'rhea', 'tmp'), harnesses: {} },
      problem: () => null, setProblem: () => {},
    }
    writeRuntimeFiles(runtime, 'space-12', join(home, 'turn-hook.json'), host, { mcpServers: {}, outsideOn: [], projectOn: [docs], projectOff: ['tool'] })
    const settings = settingsOf(join(home, 'hooks', 'spaces', 'space-12', 'settings.json'))
    expect(settings.allowedMcpServers).toEqual([{ serverUrl: host.mcpUrl }, { serverUrl: docs.url }])
    expect(settings.enabledMcpjsonServers).toEqual(['docs'])
    expect(settings.disabledMcpjsonServers).toEqual(['tool'])
  })
})
