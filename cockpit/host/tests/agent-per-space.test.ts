import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentProvider, SessionSpace } from '../src/domain/agent-provider.js'
import type { BrainSpace } from '../src/brain-space.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-agent-test-'))
process.env.EML_COCKPIT_HOME = home

const TOKEN = 'eml_testprefix_testsecret'
const SPACE = 'fe2dcdfb-0000-4bb3-a3b4-d5261f93e165'
const AGENT = 'test-agent'
const agentRoot = join(home, 'agents', AGENT)
// The agent's own folder its record names: an old folder, no session runs there.
const configDir = join(agentRoot, 'claude-config')
// The subscription the test spaces run Claude Code on, and its folder: where their sessions run.
const SUB = 'sub-testsub00001'
const runDir = join(home, 'subscriptions', SUB, 'claude-config')
const USE = { claude: SUB, codex: null, qwen: null }
// A space's session files live outside every Claude Code folder, in hooks/spaces/<id> (isolation.ts writeSpaceFiles).
const mcpFile = join(home, 'hooks', 'spaces', SPACE, 'mcp.json')

function writeAgent(record: Record<string, unknown> = {}, definitions: Record<string, unknown> = { alpha: { command: 'a' }, beta: { command: 'b' } }) {
  mkdirSync(configDir, { recursive: true })
  mkdirSync(runDir, { recursive: true })
  writeFileSync(join(agentRoot, 'mcp-servers.json'), JSON.stringify({ mcpServers: definitions }))
  writeFileSync(join(agentRoot, 'agent.json'), JSON.stringify({
    agentId: AGENT, mcpServers: ['alpha'], skills: [], tempDir: join(agentRoot, 'tmp'),
    harnesses: { claude: { configDir } }, ...record,
  }))
}

/** The subscription the spaces run on, in the store at the test's home. */
async function putSubscription() {
  const { subscriptionStore } = await import('../src/infrastructure/subscription-store.js')
  subscriptionStore.put({ id: SUB, cli: 'claude', kind: 'signin', name: 'Work', label: null, who: null, since: '2026-12-10T00:00:00Z' })
}

describe('a space with its own agent', () => {
  let provider: AgentProvider
  let mods: {
    openBrainSpace: typeof import('../src/brain-space.js')['openBrainSpace']
    space: typeof import('../src/brain-space.js')
    isolation: typeof import('../src/infrastructure/providers/claude/isolation.js')
    turnHookConfig: string
    readSummary: typeof import('../src/infrastructure/providers/claude/session-summary.js')['transcriptPathFor']
    readCockpitConfig: typeof import('../src/config.js')['readCockpitConfig']
    sharedConfigDir: string
  }
  const open = (agent?: string, opts: { id?: string; ownRuntime?: boolean } = {}) => mods.openBrainSpace({
    id: opts.id ?? SPACE, name: 'Test', agent: agent ?? null, upgrade: null, main: false, url: 'http://127.0.0.1:60000', token: TOKEN, turnHookConfig: mods.turnHookConfig,
    mcpUrl: 'http://127.0.0.1:60001/mcp', hooksUrl: 'http://127.0.0.1:60001/hooks', ownRuntime: opts.ownRuntime ?? !!agent, use: USE,
  })
  const sessionSpace = (space: BrainSpace): SessionSpace => mods.space.sessionSpaceOf(space)
  const launchReq = (space: SessionSpace) => ({ sessionId: 'abc-1', address: 'eml-abc1', space, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })

  beforeAll(async () => {
    const { createClaudeProvider } = await import('../src/infrastructure/providers/claude/index.js')
    const isolation = await import('../src/infrastructure/providers/claude/isolation.js')
    const space = await import('../src/brain-space.js')
    const paths = await import('../src/paths.js')
    const summary = await import('../src/infrastructure/providers/claude/session-summary.js')
    const config = await import('../src/config.js')
    await putSubscription()
    provider = createClaudeProvider()
    // As at boot (index.ts): no folder set of its own; an agent's folders get their files when its runtime opens.
    provider.prepare({ hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: '0123456789abcdef', mcpUrl: 'http://127.0.0.1:60001/mcp', cockpitMcpUrl: 'http://127.0.0.1:60001/cockpit-mcp', writableDirs: [] }, [])
    mods = { openBrainSpace: space.openBrainSpace, space, isolation, turnHookConfig: paths.CLAUDE_TURN_HOOK_CONFIG, readSummary: summary.transcriptPathFor, readCockpitConfig: config.readCockpitConfig, sharedConfigDir: paths.CONFIG_DIR }
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('a space without an agent: unbound, no folder to launch in, the brain alone in its files and its allowlist', () => {
    const space = open()
    expect(space.runtime.kind).toBe('unbound')
    expect(space.files.mcpConfig).toBe(join(home, 'hooks', 'spaces', SPACE, 'mcp.json'))
    expect(sessionSpace(space).runtime).toBeNull()
    // No fallback to the shared folder: a launch has no folder to run in.
    expect(() => provider.launch(launchReq(sessionSpace(space)))).toThrow('This space has no agent with its own runtime; bind one in Settings › Spaces.')
    expect(JSON.parse(readFileSync(space.files.settings, 'utf8')).allowedMcpServers).toEqual([{ serverUrl: 'http://127.0.0.1:60001/mcp' }])
    const mcp = JSON.parse(readFileSync(space.files.mcpConfig, 'utf8'))
    expect(Object.keys(mcp.mcpServers)).toEqual(['eml_brain'])
    expect(mcp.mcpServers.eml_brain.url).toBe('http://127.0.0.1:60001/mcp')
    expect(readFileSync(space.files.emlConfig, 'utf8')).not.toContain('EML_AGENT')
  })

  it('runs in its subscription\'s folder, held to its space\'s allowlist, with its agent\'s temp folder', () => {
    writeAgent()
    const space = open(AGENT)
    expect(space.runtime?.problem('claude')).toBeNull()
    const launch = provider.launch(launchReq(sessionSpace(space)))
    expect(launch.args.slice(0, 2)).toEqual(['--mcp-config', mcpFile])
    expect(launch.args).not.toContain('--strict-mcp-config')
    expect(launch.env.CLAUDE_CONFIG_DIR).toBe(runDir)
    expect(launch.env).not.toHaveProperty('ENABLE_CLAUDEAI_MCP_SERVERS')
    // The brain and the allowed servers, nothing else: no connector is on in this space.
    expect(JSON.parse(readFileSync(space.files.settings, 'utf8')).allowedMcpServers).toEqual([{ serverUrl: 'http://127.0.0.1:60001/mcp' }, { serverName: 'alpha' }])
    expect(launch.env.CLAUDE_CODE_TMPDIR).toBe(join(agentRoot, 'tmp'))
    expect(launch.env.TMPDIR).toBe(join(agentRoot, 'tmp'))
    expect(existsSync(join(agentRoot, 'tmp'))).toBe(true)
    // The env switches every session runs with, and nothing else.
    expect(Object.keys(launch.env).sort()).toEqual([
      'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_MCP_ALLOWLIST_ENV', 'CLAUDE_CODE_NO_FLICKER', 'CLAUDE_CODE_TMPDIR', 'CLAUDE_CONFIG_DIR',
      'COCKPIT_SESSION_ADDRESS', 'DISABLE_AUTOUPDATER', 'PATH', 'TMPDIR',
    ])
  })

  it('the MCP file holds exactly the allowed servers plus the brain, owner-only', () => {
    writeAgent()
    open(AGENT)
    const mcp = JSON.parse(readFileSync(mcpFile, 'utf8'))
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(['alpha', 'eml_brain'])
    // Windows has no owner-only mode bits.
    if (process.platform !== 'win32') expect(statSync(mcpFile).mode & 0o777).toBe(0o600)
  })

  it('the session files carry the host\'s per-boot token, no brain token', () => {
    writeAgent()
    const space = open(AGENT)
    expect(readFileSync(space.files.emlConfig, 'utf8')).not.toContain('EML_AGENT')
    const files = readFileSync(mcpFile, 'utf8') + readFileSync(space.files.emlConfig, 'utf8')
    expect(files).toContain(space.mcpToken)
    expect(files).not.toContain(TOKEN)
  })

  it('an agent with no runtime expected leaves the space unbound: its binding names no folder, and a launch is refused', () => {
    const space = open('motti', { ownRuntime: false })
    expect(space.agent).toBe('motti')
    expect(space.runtime.kind).toBe('unbound')
    expect(() => provider.launch(launchReq(sessionSpace(space)))).toThrow('This space has no agent with its own runtime; bind one in Settings › Spaces.')
  })

  it('two spaces of the agent on one subscription share its folder, each with its own session files', () => {
    writeAgent()
    const other = 'aaaaaaaa-0000-4bb3-a3b4-d5261f93e165'
    const first = open(AGENT)
    const second = open(AGENT, { id: other })
    expect(first.runtime?.problem('claude')).toBeNull()
    expect(second.runtime?.problem('claude')).toBeNull()
    expect(provider.launch(launchReq(sessionSpace(second))).env.CLAUDE_CONFIG_DIR).toBe(runDir)
    expect(second.files.mcpConfig).toBe(join(home, 'hooks', 'spaces', other, 'mcp.json'))
    expect(first.files.mcpConfig).not.toBe(second.files.mcpConfig)
  })

  it('a record from before agent brains still opens: its brainId is ignored', () => {
    writeAgent({ brainId: 'some-other-brain' })
    expect(open(AGENT).runtime?.problem('claude')).toBeNull()
  })

  it('a setup-token of the home login left on disk reaches no session: no token fallback, with or without an agent', () => {
    writeFileSync(join(home, 'claude-login'), 'sk-ant-oat01-testtesttesttesttesttest\n')
    writeFileSync(join(home, 'agents.json'), JSON.stringify({ loginMode: 'token' }))
    try {
      writeAgent()
      expect(provider.launch(launchReq(sessionSpace(open(AGENT)))).env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
      expect(() => provider.launch(launchReq(sessionSpace(open())))).toThrow('This space has no agent with its own runtime; bind one in Settings › Spaces.')
    } finally {
      rmSync(join(home, 'claude-login'))
      rmSync(join(home, 'agents.json'))
    }
  })

  it('resume, trust, summary and transcripts use the subscription\'s folder, never the agent\'s own', () => {
    writeAgent()
    const space = open(AGENT)
    const ref = { sessionId: 'sess-a', providerSessionId: null, projectPath: '/work/p', greeted: null, runtime: mods.space.ownRuntimeOf(space) }
    expect(provider.canResume(ref)).toBe(false)
    const transcript = mods.readSummary('/work/p', 'sess-a', runDir)
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, JSON.stringify({ type: 'user', message: { role: 'user', content: 'in the subscription folder' } }) + '\n')
    expect(provider.canResume(ref)).toBe(true)
    expect(provider.canResume({ ...ref, runtime: null })).toBe(false)
    expect(provider.summary(ref).summary).toBe('in the subscription folder')
    // As at boot, when the space opens (host-agents.ts prepareSpaceRuntime): the folder's first-run state.
    provider.prepareRuntime?.(mods.space.ownRuntimeOf(space)!)
    provider.trustProject('/work/p', sessionSpace(space))
    const stored = JSON.parse(readFileSync(join(runDir, '.claude.json'), 'utf8'))
    expect(existsSync(join(configDir, '.claude.json'))).toBe(false)
    expect(stored.projects['/work/p'].hasTrustDialogAccepted).toBe(true)
    expect(stored.hasCompletedOnboarding).toBe(true)
    // The shared folder is never written to: no session runs there.
    expect(existsSync(join(mods.sharedConfigDir, '.claude.json'))).toBe(false)
    provider.deleteTranscript(ref)
    expect(existsSync(transcript)).toBe(false)
  })

  it('no longer holds the skills to the agent\'s list: every skill its folder has stays, a link too (skills are shared per subscription)', () => {
    writeAgent({ skills: ['mine'] })
    const skills = join(configDir, 'skills')
    mkdirSync(join(skills, 'stray'), { recursive: true })
    writeFileSync(join(skills, 'stray', 'SKILL.md'), 'stray')
    const other = join(home, 'agents', 'other-agent', 'claude-config', 'skills', 'borrowed')
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, 'SKILL.md'), 'borrowed')
    symlinkSync(other, join(skills, 'borrowed'))
    const space = open(AGENT)
    expect(space.runtime.problem('claude')).toBeNull()
    expect(readdirSync(skills)).toEqual(expect.arrayContaining(['borrowed', 'stray']))
    expect(lstatSync(join(skills, 'borrowed')).isSymbolicLink()).toBe(true)
    rmSync(join(home, 'agents', 'other-agent'), { recursive: true, force: true })
    rmSync(skills, { recursive: true, force: true })
  })

  it('a v2 record with skills "all" keeps the skills its folder has, links to the user\'s own folders too, and needs no MCP file of its own', () => {
    rmSync(agentRoot, { recursive: true, force: true })
    mkdirSync(join(configDir, 'skills', 'stray'), { recursive: true })
    writeFileSync(join(configDir, 'skills', 'stray', 'SKILL.md'), 'stray')
    const outside = mkdtempSync(join(tmpdir(), 'cockpit-skill-'))
    writeFileSync(join(outside, 'SKILL.md'), 'linked')
    symlinkSync(outside, join(configDir, 'skills', 'linked'))
    writeFileSync(join(agentRoot, 'agent.json'), JSON.stringify({ version: 2, agentId: AGENT, login: 'home', skills: 'all', chrome: false, tempDir: join(agentRoot, 'tmp'), harnesses: { claude: { configDir } } }))
    const space = open(AGENT)
    expect(space.runtime.problem('claude')).toBeNull()
    const left = readdirSync(join(configDir, 'skills'))
    expect(left).toContain('stray')
    // A link the user made to their own skills folder stays; only links into another agent's folder go.
    expect(left).toContain('linked')
    expect(lstatSync(join(configDir, 'skills', 'linked')).isSymbolicLink()).toBe(true)
    expect(Object.keys(JSON.parse(readFileSync(mcpFile, 'utf8')).mcpServers)).toEqual(['eml_brain'])
    rmSync(outside, { recursive: true, force: true })
    rmSync(agentRoot, { recursive: true, force: true })
  })

  it.each([
    ['an allowed server without a definition', { mcpServers: ['gamma'] }, undefined, /gamma/],
    ['an allowed server claiming the brain\'s name', { mcpServers: ['eml_brain'] }, undefined, /eml_brain/],
  ])('refuses to start with %s', (_name, record, definitions, message) => {
    writeAgent(record, definitions)
    const space = open(AGENT)
    expect(space.runtime?.problem('claude')).toMatch(message)
    expect(() => provider.launch(launchReq(sessionSpace(space)))).toThrow(message)
  })

  it('does not start, recreate or fall back when the folder or an MCP file goes', () => {
    writeAgent()
    const space = open(AGENT)
    // A browser sign-in whose folder went: to be signed in again, nothing falls back to the agent's own folder.
    const away = `${runDir}.away`
    renameSync(runDir, away)
    expect(space.runtime?.problem('claude')).toBe('Sign in to Work for this space in Settings › Subscriptions & APIs.')
    expect(() => provider.launch(launchReq(sessionSpace(space)))).toThrow(/Sign in to Work/)
    provider.trustProject('/work/q', sessionSpace(space))
    expect(existsSync(runDir)).toBe(false)
    // Across a boot too: opening the space recreates nothing.
    const reopened = open(AGENT)
    expect(existsSync(runDir)).toBe(false)
    expect(reopened.runtime?.problem('claude')).toMatch(/Sign in to Work/)
    renameSync(away, runDir)

    rmSync(mcpFile)
    expect(space.runtime?.problem('claude')).toMatch(/generated MCP file/)
    open(AGENT)
    expect(space.runtime?.problem('claude')).toBeNull()
    rmSync(join(agentRoot, 'mcp-servers.json'))
    expect(space.runtime?.problem('claude')).toMatch(/MCP file .* is missing/)
  })

  it('a bound agent whose record is gone refuses too: no folder is no reason for the shared config', () => {
    rmSync(agentRoot, { recursive: true, force: true })
    const space = open(AGENT)
    expect(space.runtime?.problem('claude')).toMatch(/agent\.json is missing/)
    expect(() => provider.launch(launchReq(sessionSpace(space)))).toThrow(/agent\.json is missing/)
    expect(existsSync(agentRoot)).toBe(false)
  })

  it('keeps the space\'s session files in hooks/spaces/<id> with an agent too, none in its Claude Code folder', () => {
    open()
    expect(existsSync(mcpFile)).toBe(true)
    writeAgent()
    open(AGENT)
    expect(existsSync(mcpFile)).toBe(true)
    expect(existsSync(join(configDir, 'spaces'))).toBe(false)
  })

  it.runIf(process.platform === 'darwin')('says on macOS that the keychain holds the login, without reading it', () => {
    writeAgent()
    expect(mods.isolation.agentLoginStatus(configDir).state).toBe('unknown here (macOS keeps it in the keychain)')
  })

  it.skipIf(process.platform === 'darwin')('reads the login state from the file, with no value in the answer', () => {
    writeAgent()
    expect(mods.isolation.agentLoginStatus(configDir).state).toMatch(/^none/)
    writeFileSync(join(configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'SECRET-A', refreshToken: 'SECRET-R', expiresAt: 1_800_000_000_000 } }))
    const status = mods.isolation.agentLoginStatus(configDir)
    expect(status.state).toBe('stored')
    expect(status.expiresAt).toBe(new Date(1_800_000_000_000).toISOString())
    expect(JSON.stringify(status)).not.toContain('SECRET')
  })

  it('the cockpit config keeps a space\'s binding', async () => {
    writeFileSync(join(home, 'config'), JSON.stringify({ token: TOKEN, spaces: [{ token: 'eml_other', name: 'Test', agent: AGENT }, { token: 'eml_plain' }] }))
    const config = await mods.readCockpitConfig()
    expect(config?.spaces).toEqual([{ token: 'eml_other', name: 'Test', agent: AGENT }, { token: 'eml_plain' }])
  })
})

describe('a space whose agent has no record of its own (not migrated) starts no session', () => {
  let provider: AgentProvider
  let space: typeof import('../src/brain-space.js')
  let turnHookConfig: string
  const WORK_SPACE = 'bbbbbbbb-0000-4bb3-a3b4-d5261f93e165'
  const open = (agent: string | null, ownRuntime = false, upgrade: BrainSpace['upgrade'] = null, id = SPACE) => space.openBrainSpace({
    id, name: 'Test', agent, upgrade, main: false, url: 'http://127.0.0.1:60000', token: TOKEN, turnHookConfig,
    mcpUrl: 'http://127.0.0.1:60001/mcp', hooksUrl: 'http://127.0.0.1:60001/hooks', ownRuntime, use: USE,
  })
  const launchReq = (session: SessionSpace) => ({ sessionId: 'abc-1', address: 'eml-abc1', space: session, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })

  beforeAll(async () => {
    const { createClaudeProvider } = await import('../src/infrastructure/providers/claude/index.js')
    space = await import('../src/brain-space.js')
    const paths = await import('../src/paths.js')
    turnHookConfig = paths.CLAUDE_TURN_HOOK_CONFIG
    await putSubscription()
    provider = createClaudeProvider()
    provider.prepare({ hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: '0123456789abcdef', mcpUrl: 'http://127.0.0.1:60001/mcp', cockpitMcpUrl: 'http://127.0.0.1:60001/cockpit-mcp', writableDirs: [] }, [])
  })

  // Decided (subscription per space, question 10): a space without an agent of its own runs on no folder at all.
  const UNBOUND = 'Bind an agent with its own runtime in Settings › Spaces.'

  it.each<[string, string | null]>([['without an agent', null], ['with an agent that has no runtime', 'motti']])('%s: unbound, no folders, and every CLI refused with what to do', (_name, agent) => {
    const s = open(agent)
    expect(s.runtime.kind).toBe('unbound')
    expect(s.runtime.configDirs).toEqual({})
    expect(space.ownRuntimeOf(s)).toBeNull()
    for (const cli of ['claude', 'codex', 'qwen'] as const) {
      expect(space.launchProblem(s, cli)).toBe(UNBOUND)
      expect(s.runtime.problem(cli)).toBe(UNBOUND)
    }
    // A session gets no runtime, only its agent's temp folder under the home.
    expect(space.sessionSpaceOf(s)).toEqual({ id: s.id, mcpToken: s.mcpToken, runtime: null, files: s.files, ...(agent ? { tempDir: join(home, 'agents', agent, 'tmp') } : {}) })
    expect(() => provider.launch(launchReq(space.sessionSpaceOf(s)))).toThrow('This space has no agent with its own runtime; bind one in Settings › Spaces.')
    // Its settings show why it starts nothing, in place of the pickers; no Chrome without an agent's runtime.
    expect(space.spaceView(s)).toMatchObject({ problem: UNBOUND, chrome: { claude: false, codex: false, qwen: false } })
    expect(space.spaceView(s)).not.toHaveProperty('login')
    expect(space.spaceView(s)).not.toHaveProperty('ownRuntime')
  })

  it('the agent upgrade could not bind it: refused with the upgrade\'s reason', () => {
    const reason = 'Its brain could not be read.'
    const s = open(null, false, { reason, report: null })
    for (const cli of ['claude', 'codex', 'qwen'] as const) expect(space.launchProblem(s, cli)).toBe(reason)
  })

  it('a space of a v1 record runs on its subscriptions as every space: never in the agent\'s own folder', () => {
    const agentRoot = join(home, 'agents', AGENT)
    const configDir = join(agentRoot, 'claude-config')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(runDir, { recursive: true })
    writeFileSync(join(agentRoot, 'mcp-servers.json'), JSON.stringify({ mcpServers: { alpha: { command: 'a' } } }))
    writeFileSync(join(agentRoot, 'agent.json'), JSON.stringify({ agentId: AGENT, mcpServers: ['alpha'], skills: [], tempDir: join(agentRoot, 'tmp'), harnesses: { claude: { configDir } } }))
    const s = open(AGENT, true, null, WORK_SPACE)
    const own = space.ownRuntimeOf(s)
    expect(s.runtime.kind).toBe('own')
    expect(own).toBe(s.runtime)
    expect(s.runtime.configDirs).toEqual({ claude: runDir })
    expect(space.launchProblem(s, 'claude')).toBeNull()
    expect(space.launchProblem(s, 'codex')).toMatch(/it has no Codex subscription in this space/)
    expect(space.sessionSpaceOf(s)).toEqual({ id: s.id, mcpToken: s.mcpToken, runtime: own, files: s.files, tempDir: own!.tempDir })
    const launch = provider.launch(launchReq(space.sessionSpaceOf(s)))
    expect(launch.args).not.toContain('--strict-mcp-config')
    expect(launch.env.CLAUDE_CONFIG_DIR).toBe(runDir)
    expect(space.spaceView(s)).toMatchObject({ problem: null })
    // Chrome and the claude.ai connectors work for Claude Code on its folder's sign-in, whatever the agent's switch; a
    // token takes them away.
    expect(space.spaceView(s).chrome).toEqual({ claude: true, codex: false, qwen: false })
    expect(space.spaceView({ ...s, runtime: { ...own!, chrome: false } }).chrome.claude).toBe(true)
    expect(space.spaceView({ ...s, runtime: { ...own!, chrome: true, credential: () => ({ kind: 'token', token: 'sk-ant-oat-x' }) } }).chrome.claude).toBe(false)
    expect(space.spaceView({ ...s, runtime: { ...own!, chrome: true, credential: () => ({ kind: 'own' }) } }).chrome.claude).toBe(true)
  })

  it('opens on its own session settings and says them, and what it runs on only from its own choice', () => {
    const agentRoot = join(home, 'agents', AGENT)
    mkdirSync(join(agentRoot, 'claude-config'), { recursive: true })
    writeFileSync(join(agentRoot, 'agent.json'), JSON.stringify({ version: 2, agentId: AGENT, login: 'home', use: { claude: 'sub-recordonly1', codex: 'own', qwen: null }, start: 'qwen', ask: false, codex: { sandboxNetwork: true, reasoningEffort: 'high' }, skills: 'all', chrome: true, tempDir: join(agentRoot, 'tmp'), harnesses: { claude: { configDir: join(agentRoot, 'claude-config') } } }))
    const run = { start: 'codex' as const, ask: true, chrome: false, codex: { sandboxNetwork: false, reasoningEffort: 'low' } }
    const s = space.openBrainSpace({
      id: SPACE, name: 'Test', agent: AGENT, upgrade: null, main: false, url: 'http://127.0.0.1:60000', token: TOKEN, turnHookConfig,
      mcpUrl: 'http://127.0.0.1:60001/mcp', hooksUrl: 'http://127.0.0.1:60001/hooks', ownRuntime: true, run,
    })
    expect(space.ownRuntimeOf(s)).toMatchObject({ start: 'codex', ask: true, chrome: false, codex: run.codex })
    expect(space.spaceView(s)).toMatchObject({ run })
    // No choice of its own: none, whatever its agent's record of 0.27 names.
    expect(space.spaceView(s).use).toBeUndefined()
  })
})

describe('a space moved to another agent', () => {
  const MOVED = 'cccccccc-0000-4bb3-a3b4-d5261f93e165'
  const NEW_AGENT = 'nova'
  const novaRoot = join(home, 'agents', NEW_AGENT)

  it('rebinds the space in the config and opens it on the agent\'s runtime; its session files stay in hooks/spaces/<id>', async () => {
    const space = await import('../src/brain-space.js')
    const paths = await import('../src/paths.js')
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { diskAgentRecords } = await import('../src/infrastructure/agent-records.js')
    const config = await import('../src/config.js')
    await putSubscription()
    diskAgentRecords.create(newAgentRecord({ agentId: NEW_AGENT, folder: novaRoot, skills: 'all' }))
    await config.writeCockpitConfig({ token: 'eml_main', spaces: [{ token: 'eml_moved', name: 'Moved', agent: 'motti' }] })
    const s = space.openBrainSpace({
      id: MOVED, name: 'Moved', agent: 'motti', upgrade: null, main: false, url: 'http://127.0.0.1:60000', token: 'eml_moved', turnHookConfig: paths.CLAUDE_TURN_HOOK_CONFIG,
      mcpUrl: 'http://127.0.0.1:60001/mcp', hooksUrl: 'http://127.0.0.1:60001/hooks', ownRuntime: false, use: USE,
    })
    const spaces = new space.BrainSpaces(s)
    const rebound: string[] = []
    spaces.onRebind((x) => rebound.push(x.id))
    expect(existsSync(join(paths.spaceConfigDir(MOVED), 'mcp.json'))).toBe(true)

    await spaces.bindAgent(s, NEW_AGENT, true)
    expect((await config.readCockpitConfig())?.spaces?.[0].agent).toBe(NEW_AGENT)
    expect(s.agent).toBe(NEW_AGENT)
    expect(s.runtime.kind).toBe('own')
    expect(s.files.mcpConfig).toBe(join(paths.spaceConfigDir(MOVED), 'mcp.json'))
    expect(existsSync(s.files.mcpConfig)).toBe(true)
    expect(rebound).toEqual([MOVED])
    // Its sessions run in its subscriptions' folders, never in the agent's own.
    expect(space.sessionSpaceOf(s).runtime?.configDirs).toEqual({ claude: runDir })

    await spaces.bindAgent(s, 'motti', false)
    expect(s.runtime.kind).toBe('unbound')
    expect(space.sessionSpaceOf(s).runtime).toBeNull()
    expect(existsSync(join(novaRoot, 'claude-config', 'spaces'))).toBe(false)
    expect(existsSync(join(paths.spaceConfigDir(MOVED), 'mcp.json'))).toBe(true)
  })
})
