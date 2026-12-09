import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentProvider, SessionAgentRuntime, SessionSpace } from '../src/domain/agent-provider.js'
import type { SessionLogin } from '../src/domain/login.js'
import type { BrainSpace } from '../src/brain-space.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-agent-test-'))
process.env.EML_COCKPIT_HOME = home

const TOKEN = 'eml_testprefix_testsecret'
const SPACE = 'fe2dcdfb-0000-4bb3-a3b4-d5261f93e165'
const AGENT = 'test-agent'
const agentRoot = join(home, 'agents', AGENT)
const configDir = join(agentRoot, 'claude-config')
const mcpFile = join(configDir, 'spaces', SPACE, 'mcp.json')

function writeAgent(record: Record<string, unknown> = {}, definitions: Record<string, unknown> = { alpha: { command: 'a' }, beta: { command: 'b' } }) {
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(agentRoot, 'mcp-servers.json'), JSON.stringify({ mcpServers: definitions }))
  writeFileSync(join(agentRoot, 'agent.json'), JSON.stringify({
    agentId: AGENT, mcpServers: ['alpha'], skills: [], tempDir: join(agentRoot, 'tmp'),
    harnesses: { claude: { configDir } }, ...record,
  }))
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
    homeLogin: SessionLogin
  }
  const open = (agent?: string, opts: { id?: string; ownRuntime?: boolean; login?: Pick<BrainSpace, 'login' | 'loginProblem'> } = {}) => mods.openBrainSpace({
    id: opts.id ?? SPACE, name: 'Test', agent: agent ?? null, upgrade: null, main: false, url: 'http://127.0.0.1:60000', token: TOKEN, turnHookConfig: mods.turnHookConfig,
    mcpUrl: 'http://127.0.0.1:60001/mcp', hooksUrl: 'http://127.0.0.1:60001/hooks', ownRuntime: opts.ownRuntime ?? !!agent, ...(opts.login ? { login: opts.login } : {}),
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
    const homeLogin: SessionLogin = { id: 'home', label: 'Home', configDirs: paths.loginConfigDirs('home') }
    provider = createClaudeProvider()
    provider.prepare({ hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: '0123456789abcdef', mcpUrl: 'http://127.0.0.1:60001/mcp', cockpitMcpUrl: 'http://127.0.0.1:60001/cockpit-mcp', writableDirs: [] }, [homeLogin])
    mods = { openBrainSpace: space.openBrainSpace, space, isolation, turnHookConfig: paths.CLAUDE_TURN_HOOK_CONFIG, readSummary: summary.transcriptPathFor, readCockpitConfig: config.readCockpitConfig, sharedConfigDir: paths.CONFIG_DIR, homeLogin }
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('a space without an agent: the shared folder, the brain alone in its files and its allowlist, the env switches', () => {
    const space = open()
    expect(space.runtime.kind).toBe('home')
    expect(space.files.mcpConfig).toBe(join(mods.sharedConfigDir, 'spaces', SPACE, 'mcp.json'))
    const launch = provider.launch(launchReq(sessionSpace(space)))
    expect(launch.args).toEqual([
      '--mcp-config', space.files.mcpConfig,
      '--chrome',
      '--settings', space.files.settings, '--setting-sources', 'user,project,local',
      '--permission-mode', 'auto',
      '--name', 'eml-abc1',
      '--session-id', 'abc-1',
    ])
    expect(Object.keys(launch.env).sort()).toEqual([
      'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_MCP_ALLOWLIST_ENV', 'CLAUDE_CODE_NO_FLICKER', 'CLAUDE_CODE_TMPDIR', 'CLAUDE_CONFIG_DIR',
      'COCKPIT_SESSION_ADDRESS', 'DISABLE_AUTOUPDATER', 'PATH', 'TMPDIR',
    ])
    expect(JSON.parse(readFileSync(space.files.settings, 'utf8')).allowedMcpServers).toEqual([{ serverUrl: 'http://127.0.0.1:60001/mcp' }])
    expect(launch.env.CLAUDE_CONFIG_DIR).toBe(mods.sharedConfigDir)
    const mcp = JSON.parse(readFileSync(space.files.mcpConfig, 'utf8'))
    expect(Object.keys(mcp.mcpServers)).toEqual(['eml_brain'])
    expect(mcp.mcpServers.eml_brain.url).toBe('http://127.0.0.1:60001/mcp')
    expect(readFileSync(space.files.emlConfig, 'utf8')).not.toContain('EML_AGENT')
  })

  it('runs in the agent\'s folder, held to its space\'s allowlist, with its own temp folder', () => {
    writeAgent()
    const space = open(AGENT)
    expect(space.runtime?.problem('claude')).toBeNull()
    const launch = provider.launch(launchReq(sessionSpace(space)))
    expect(launch.args.slice(0, 2)).toEqual(['--mcp-config', mcpFile])
    expect(launch.args).not.toContain('--strict-mcp-config')
    expect(launch.env.CLAUDE_CONFIG_DIR).toBe(configDir)
    expect(launch.env).not.toHaveProperty('ENABLE_CLAUDEAI_MCP_SERVERS')
    // The brain and the allowed servers, nothing else: no connector is on in this space.
    expect(JSON.parse(readFileSync(space.files.settings, 'utf8')).allowedMcpServers).toEqual([{ serverUrl: 'http://127.0.0.1:60001/mcp' }, { serverName: 'alpha' }])
    expect(launch.env.CLAUDE_CODE_TMPDIR).toBe(join(agentRoot, 'tmp'))
    expect(launch.env.TMPDIR).toBe(join(agentRoot, 'tmp'))
    expect(existsSync(join(agentRoot, 'tmp'))).toBe(true)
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

  it('an agent with no runtime expected runs on the home\'s: its binding says nothing about folders', () => {
    const space = open('motti', { ownRuntime: false })
    expect(space.agent).toBe('motti')
    expect(space.runtime.kind).toBe('home')
    expect(provider.launch(launchReq(sessionSpace(space))).env.CLAUDE_CONFIG_DIR).toBe(mods.sharedConfigDir)
  })

  it('the runtime follows the agent: two spaces share its folder, each with its own session files', () => {
    writeAgent()
    const other = 'aaaaaaaa-0000-4bb3-a3b4-d5261f93e165'
    const first = open(AGENT)
    const second = open(AGENT, { id: other })
    expect(first.runtime?.problem('claude')).toBeNull()
    expect(second.runtime?.problem('claude')).toBeNull()
    expect(provider.launch(launchReq(sessionSpace(second))).env.CLAUDE_CONFIG_DIR).toBe(configDir)
    expect(second.files.mcpConfig).toBe(join(configDir, 'spaces', other, 'mcp.json'))
    expect(first.files.mcpConfig).not.toBe(second.files.mcpConfig)
  })

  it('a record from before agent brains still opens: its brainId is ignored', () => {
    writeAgent({ brainId: 'some-other-brain' })
    expect(open(AGENT).runtime?.problem('claude')).toBeNull()
  })

  it('the token mode does not override the agent\'s login', () => {
    writeFileSync(join(home, 'claude-login'), 'sk-ant-oat01-testtesttesttesttesttest\n')
    writeFileSync(join(home, 'agents.json'), JSON.stringify({ loginMode: 'token' }))
    try {
      writeAgent()
      expect(provider.launch(launchReq(sessionSpace(open(AGENT)))).env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
      expect(provider.launch(launchReq(sessionSpace(open())))).toHaveProperty('env.CLAUDE_CODE_OAUTH_TOKEN')
    } finally {
      rmSync(join(home, 'claude-login'))
      rmSync(join(home, 'agents.json'))
    }
  })

  it('resume, trust, summary and transcripts use the agent\'s folder', () => {
    writeAgent()
    const space = open(AGENT)
    const ref = { sessionId: 'sess-a', providerSessionId: null, projectPath: '/work/p', greeted: null, login: mods.homeLogin, runtime: mods.space.ownRuntimeOf(space) }
    expect(provider.canResume(ref)).toBe(false)
    const transcript = mods.readSummary('/work/p', 'sess-a', configDir)
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, JSON.stringify({ type: 'user', message: { role: 'user', content: 'in the agent folder' } }) + '\n')
    expect(provider.canResume(ref)).toBe(true)
    expect(provider.canResume({ ...ref, runtime: null })).toBe(false)
    expect(provider.summary(ref).summary).toBe('in the agent folder')
    provider.trustProject('/work/p', sessionSpace(space))
    const stored = JSON.parse(readFileSync(join(configDir, '.claude.json'), 'utf8'))
    expect(stored.projects['/work/p'].hasTrustDialogAccepted).toBe(true)
    expect(stored.hasCompletedOnboarding).toBe(true)
    expect(JSON.parse(readFileSync(join(mods.sharedConfigDir, '.claude.json'), 'utf8')).projects['/work/p']).toBeUndefined()
    provider.deleteTranscript(ref)
    expect(existsSync(transcript)).toBe(false)
  })

  it('holds the skills to the list plus the managed ones; a listed link to the user\'s own folder stays, a link into another agent goes', () => {
    writeAgent({ skills: ['mine', 'linked', 'borrowed'] })
    const skills = join(configDir, 'skills')
    mkdirSync(join(skills, 'mine'), { recursive: true })
    writeFileSync(join(skills, 'mine', 'SKILL.md'), 'mine')
    mkdirSync(join(skills, 'stray'), { recursive: true })
    writeFileSync(join(skills, 'stray', 'SKILL.md'), 'stray')
    const outside = mkdtempSync(join(tmpdir(), 'cockpit-skill-'))
    writeFileSync(join(outside, 'SKILL.md'), 'linked')
    symlinkSync(outside, join(skills, 'linked'))
    const other = join(home, 'agents', 'other-agent', 'claude-config', 'skills', 'borrowed')
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, 'SKILL.md'), 'borrowed')
    symlinkSync(other, join(skills, 'borrowed'))
    open(AGENT)
    const left = readdirSync(skills)
    expect(left).toContain('mine')
    expect(left).toContain('consolidate')
    expect(left).not.toContain('stray')
    expect(left).toContain('linked')
    expect(lstatSync(join(skills, 'linked')).isSymbolicLink()).toBe(true)
    expect(left).not.toContain('borrowed')
    rmSync(outside, { recursive: true, force: true })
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
    expect(left).toContain('consolidate')
    // A link the user made to their own skills folder stays; only links into another agent's folder go.
    expect(left).toContain('linked')
    expect(lstatSync(join(configDir, 'skills', 'linked')).isSymbolicLink()).toBe(true)
    expect(Object.keys(JSON.parse(readFileSync(mcpFile, 'utf8')).mcpServers)).toEqual(['eml_brain'])
    rmSync(outside, { recursive: true, force: true })
    rmSync(agentRoot, { recursive: true, force: true })
  })

  it('copyAgentSkills copies a link\'s target, not the link', () => {
    const from = mkdtempSync(join(tmpdir(), 'cockpit-skill-src-'))
    const real = mkdtempSync(join(tmpdir(), 'cockpit-skill-real-'))
    writeFileSync(join(real, 'SKILL.md'), 'real')
    symlinkSync(real, join(from, 'one'))
    const target = mkdtempSync(join(tmpdir(), 'cockpit-skill-target-'))
    mods.isolation.copyAgentSkills(['one'], from, target)
    expect(lstatSync(join(target, 'skills', 'one')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(target, 'skills', 'one', 'SKILL.md'), 'utf8')).toBe('real')
    for (const dir of [from, real, target]) rmSync(dir, { recursive: true, force: true })
  })

  it.each([
    ['a listed skill that is not there', { skills: ['absent'] }, undefined, /absent/],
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
    const away = `${configDir}.away`
    renameSync(configDir, away)
    expect(space.runtime?.problem('claude')).toMatch(/config folder .* is missing/)
    expect(() => provider.launch(launchReq(sessionSpace(space)))).toThrow(/never falls back/)
    provider.trustProject('/work/q', sessionSpace(space))
    expect(existsSync(configDir)).toBe(false)
    // Across a boot too: nothing recreates the folder.
    const reopened = open(AGENT)
    expect(existsSync(configDir)).toBe(false)
    expect(reopened.runtime?.problem('claude')).toMatch(/is missing/)
    renameSync(away, configDir)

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

  it('removes the shared copy of the space\'s token files once the space has an agent', () => {
    open()
    expect(existsSync(join(mods.sharedConfigDir, 'spaces', SPACE))).toBe(true)
    writeAgent()
    open(AGENT)
    expect(existsSync(join(mods.sharedConfigDir, 'spaces', SPACE))).toBe(false)
  })

  it('reads the login state from the file, with no value in the answer', () => {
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
  let homeLogin: SessionLogin
  let workLogin: SessionLogin
  const WORK_SPACE = 'bbbbbbbb-0000-4bb3-a3b4-d5261f93e165'
  const open = (agent: string | null, login?: Pick<BrainSpace, 'login' | 'loginProblem'>, ownRuntime = false, upgrade: BrainSpace['upgrade'] = null) => space.openBrainSpace({
    id: login ? WORK_SPACE : SPACE, name: 'Test', agent, upgrade, main: false, url: 'http://127.0.0.1:60000', token: TOKEN, turnHookConfig,
    mcpUrl: 'http://127.0.0.1:60001/mcp', hooksUrl: 'http://127.0.0.1:60001/hooks', ownRuntime, ...(login ? { login } : {}),
  })
  const launchReq = (session: SessionSpace) => ({ sessionId: 'abc-1', address: 'eml-abc1', space: session, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })
  // The space as sessions got it before runtimes, and the temp folder of its agent: its own runtime's, else one under the home.
  const before = (s: BrainSpace, ownRuntime: SessionAgentRuntime | null = null): SessionSpace => ({
    id: s.id, mcpToken: s.mcpToken, login: s.login, files: s.files, ...(ownRuntime ? { runtime: ownRuntime } : {}),
    ...(ownRuntime ? { tempDir: ownRuntime.tempDir } : s.agent ? { tempDir: join(home, 'agents', s.agent, 'tmp') } : {}),
  })

  beforeAll(async () => {
    const { createClaudeProvider } = await import('../src/infrastructure/providers/claude/index.js')
    space = await import('../src/brain-space.js')
    const paths = await import('../src/paths.js')
    homeLogin = paths.loginById('home', 'Home')
    workLogin = paths.loginById('work', 'Work')
    for (const dir of Object.values(workLogin.configDirs)) mkdirSync(dir, { recursive: true })
    turnHookConfig = paths.CLAUDE_TURN_HOOK_CONFIG
    provider = createClaudeProvider()
    provider.prepare({ hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: '0123456789abcdef', mcpUrl: 'http://127.0.0.1:60001/mcp', cockpitMcpUrl: 'http://127.0.0.1:60001/cockpit-mcp', writableDirs: [] }, [homeLogin, workLogin])
  })

  // Decided (subscription per space, question 10): a space without an agent of its own no longer runs on the home login.
  const UNBOUND = 'Bind an agent with its own runtime in Settings › Spaces.'

  it.each<[string, string | null]>([['without an agent', null], ['with an agent that has no runtime', 'motti']])('on the home login, %s: the home login\'s folders, and every CLI refused with what to do', (_name, agent) => {
    const s = open(agent)
    expect(s.runtime.kind).toBe('home')
    expect(s.runtime.configDirs).toEqual(homeLogin.configDirs)
    expect(space.ownRuntimeOf(s)).toBeNull()
    for (const cli of ['claude', 'codex', 'qwen'] as const) {
      expect(space.launchProblem(s, cli)).toBe(UNBOUND)
      expect(s.runtime.problem(cli)).toBeNull()
    }
    expect(space.sessionSpaceOf(s)).toEqual(before(s))
    expect(space.sessionSpaceOf(s)).not.toHaveProperty('runtime')
    expect(provider.launch(launchReq(space.sessionSpaceOf(s)))).toEqual(provider.launch(launchReq(before(s))))
    expect(space.spaceView(s)).toMatchObject({ ownRuntime: false, login: { id: 'home', label: s.login.label } })
    // Its settings show why it starts nothing, in place of the pickers; no Chrome without an agent's runtime.
    expect(space.spaceView(s)).toMatchObject({ problem: UNBOUND, chrome: { claude: false, codex: false, qwen: false } })
  })

  it('on an added login: that login\'s folders, refused all the same', () => {
    const s = open(null, space.spaceLoginOf('work', [homeLogin, workLogin], 'home'))
    expect(s.runtime).toMatchObject({ kind: 'home', configDirs: workLogin.configDirs })
    expect(space.launchProblem(s, 'claude')).toBe(UNBOUND)
    const launch = provider.launch(launchReq(space.sessionSpaceOf(s)))
    expect(launch).toEqual(provider.launch(launchReq(before(s))))
    expect(launch.env.CLAUDE_CONFIG_DIR).toBe(workLogin.configDirs.claude)
    expect(launch.args).not.toContain('--strict-mcp-config')
    expect(launch.env).not.toHaveProperty('ENABLE_CLAUDEAI_MCP_SERVERS')
    expect(space.spaceView(s).login).toEqual({ id: 'work', label: 'Work' })
  })

  it('follows the login the space is given: its folders are the login\'s of now', () => {
    const s = open(null)
    s.login = workLogin
    expect(s.runtime.configDirs).toEqual(workLogin.configDirs)
  })

  it('on a login that is gone: refused with what to do, whether or not the login comes back', () => {
    const s = open(null, space.spaceLoginOf('gone', [homeLogin], 'home'))
    const problem = 'This space\'s login "gone" is gone; pick one in Settings › Spaces.'
    expect(s.loginProblem).toBe(problem)
    for (const cli of ['claude', 'codex', 'qwen'] as const) {
      expect(space.launchProblem(s, cli)).toBe(UNBOUND)
      expect(s.runtime.problem(cli)).toBe(problem)
    }
    s.loginProblem = null
    expect(space.launchProblem(s, 'claude')).toBe(UNBOUND)
  })

  it('the agent upgrade could not bind it: refused with the upgrade\'s reason', () => {
    const reason = 'Its brain could not be read.'
    const s = open(null, undefined, false, { reason, report: null })
    for (const cli of ['claude', 'codex', 'qwen'] as const) expect(space.launchProblem(s, cli)).toBe(reason)
  })

  it('resumes only on the login a session started on, as before', () => {
    const s = open(null)
    expect(space.resumeRefusal(s, undefined)).toBeNull()
    expect(space.resumeRefusal(s, {})).toBeNull()
    expect(space.resumeRefusal(s, { loginId: 'home' })).toBeNull()
    expect(space.resumeRefusal(s, { loginId: 'work' })).toMatch(/another login/)
  })

  it('a space with a v1 runtime keeps it: its own folders, its problems, the same launch as every space, any login resumes', () => {
    const agentRoot = join(home, 'agents', AGENT)
    const configDir = join(agentRoot, 'claude-config')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(agentRoot, 'mcp-servers.json'), JSON.stringify({ mcpServers: { alpha: { command: 'a' } } }))
    writeFileSync(join(agentRoot, 'agent.json'), JSON.stringify({ agentId: AGENT, mcpServers: ['alpha'], skills: [], tempDir: join(agentRoot, 'tmp'), harnesses: { claude: { configDir } } }))
    const s = open(AGENT, space.spaceLoginOf('work', [homeLogin, workLogin], 'home'), true)
    const own = space.ownRuntimeOf(s)
    expect(s.runtime.kind).toBe('own')
    expect(own).toBe(s.runtime)
    expect(s.runtime.configDirs).toEqual({ claude: configDir })
    expect(space.launchProblem(s, 'claude')).toBeNull()
    expect(space.launchProblem(s, 'codex')).toMatch(/no config folder for codex/)
    expect(space.sessionSpaceOf(s)).toEqual(before(s, own))
    const launch = provider.launch(launchReq(space.sessionSpaceOf(s)))
    expect(launch).toEqual(provider.launch(launchReq(before(s, own))))
    expect(launch.args).not.toContain('--strict-mcp-config')
    expect(launch.env.CLAUDE_CONFIG_DIR).toBe(configDir)
    expect(space.resumeRefusal(s, { loginId: 'home' })).toBeNull()
    expect(space.spaceView(s)).toMatchObject({ ownRuntime: true, login: null, problem: null })
    // Chrome and the claude.ai connectors work for Claude Code on its folder's sign-in, whatever the agent's switch; a
    // token takes them away.
    expect(space.spaceView(s).chrome).toEqual({ claude: true, codex: false, qwen: false })
    expect(space.spaceView({ ...s, runtime: { ...own!, chrome: false } }).chrome.claude).toBe(true)
    expect(space.spaceView({ ...s, runtime: { ...own!, chrome: true, credential: () => ({ kind: 'token', token: 'sk-ant-oat-x' }) } }).chrome.claude).toBe(false)
    expect(space.spaceView({ ...s, runtime: { ...own!, chrome: true, credential: () => ({ kind: 'own' }) } }).chrome.claude).toBe(true)
  })
})

describe('a space moved to another agent, and an agent\'s own login', () => {
  const MOVED = 'cccccccc-0000-4bb3-a3b4-d5261f93e165'
  const NEW_AGENT = 'nova'
  const novaRoot = join(home, 'agents', NEW_AGENT)

  it('rebinds the space in the config and opens it on the agent\'s runtime, its files there; back on the login, they go', async () => {
    const space = await import('../src/brain-space.js')
    const paths = await import('../src/paths.js')
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { diskAgentRecords } = await import('../src/infrastructure/agent-records.js')
    const config = await import('../src/config.js')
    diskAgentRecords.create(newAgentRecord({ agentId: NEW_AGENT, login: 'work', folder: novaRoot, skills: 'all' }))
    mkdirSync(join(home, 'logins', 'work'), { recursive: true })
    await config.writeCockpitConfig({ token: 'eml_main', spaces: [{ token: 'eml_moved', name: 'Moved', agent: 'motti' }] })
    const s = space.openBrainSpace({
      id: MOVED, name: 'Moved', agent: 'motti', upgrade: null, main: false, url: 'http://127.0.0.1:60000', token: 'eml_moved', turnHookConfig: paths.CLAUDE_TURN_HOOK_CONFIG,
      mcpUrl: 'http://127.0.0.1:60001/mcp', hooksUrl: 'http://127.0.0.1:60001/hooks', ownRuntime: false,
    })
    const spaces = new space.BrainSpaces(s)
    const rebound: string[] = []
    spaces.onRebind((x) => rebound.push(x.id))
    expect(existsSync(join(paths.spaceConfigDir(MOVED), 'mcp.json'))).toBe(true)

    await spaces.bindAgent(s, NEW_AGENT, true)
    expect((await config.readCockpitConfig())?.spaces?.[0].agent).toBe(NEW_AGENT)
    expect(s.agent).toBe(NEW_AGENT)
    expect(s.runtime.kind).toBe('own')
    expect(s.files.mcpConfig).toBe(join(novaRoot, 'claude-config', 'spaces', MOVED, 'mcp.json'))
    expect(existsSync(s.files.mcpConfig)).toBe(true)
    expect(existsSync(paths.spaceConfigDir(MOVED))).toBe(false)
    expect(rebound).toEqual([MOVED])
    // One subscription per agent: its sessions run on the login its record names, not the space's.
    expect(space.sessionSpaceOf(s).login.id).toBe('work')
    expect(space.signInLoginOf(s)).toMatchObject({ id: 'work', configDirs: { claude: join(novaRoot, 'claude-config'), codex: join(novaRoot, 'codex-config'), qwen: join(novaRoot, 'qwen-config') } })

    await spaces.bindAgent(s, 'motti', false)
    expect(s.runtime.kind).toBe('home')
    expect(space.sessionSpaceOf(s).login.id).toBe('home')
    expect(existsSync(join(novaRoot, 'claude-config', 'spaces', MOVED))).toBe(false)
    expect(existsSync(join(paths.spaceConfigDir(MOVED), 'mcp.json'))).toBe(true)
  })
})
