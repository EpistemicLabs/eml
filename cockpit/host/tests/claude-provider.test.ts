import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { AgentCredential, AgentProvider, SessionAgentRuntime, SessionSpace } from '../src/domain/agent-provider.js'
import type { SessionLogin } from '../src/domain/login.js'
import type { AgentPatch } from '../src/infrastructure/providers/claude/login.js'
import { platform } from '../src/infrastructure/platform/index.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-claude-provider-test-'))
process.env.EML_COCKPIT_HOME = home
const configDir = join(home, 'claude-config')
const loginOf = (id: string, claude: string): SessionLogin => ({ id, label: id, configDirs: { claude, codex: join(home, id, 'codex'), qwen: join(home, id, 'qwen') } })
const homeLogin = loginOf('home', configDir)
const workDir = join(home, 'logins', 'work', 'claude-config')
const workLogin = loginOf('work', workDir)

// The space a session runs in; its files are written by brain-space.ts, not the provider.
const space: SessionSpace = {
  id: 'space-1', mcpToken: 'f'.repeat(64), login: homeLogin,
  files: {
    mcpConfig: join(configDir, 'spaces', 'space-1', 'mcp.json'),
    settings: join(configDir, 'spaces', 'space-1', 'settings.json'),
    emlConfig: join(home, 'eml', 'spaces', 'space-1', 'config'),
  },
}

describe('Claude Code provider', () => {
  let provider: AgentProvider

  beforeAll(async () => {
    const { createClaudeProvider } = await import('../src/infrastructure/providers/claude/index.js')
    provider = createClaudeProvider()
    provider.prepare({ hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: '0123456789abcdef', mcpUrl: 'http://127.0.0.1:60001/mcp', cockpitMcpUrl: 'http://127.0.0.1:60001/mcp/cockpit', writableDirs: [] }, [homeLogin, workLogin])
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('launches a new session under the cockpit session id, with its space\'s files, in the isolated config', () => {
    const launch = provider.launch({ sessionId: 'abc-1', address: 'eml-abc1', space, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })
    expect(launch.args).toEqual([
      '--mcp-config', space.files.mcpConfig,
      '--chrome',
      '--settings', space.files.settings, '--setting-sources', 'user,project,local',
      '--permission-mode', 'auto',
      '--name', 'eml-abc1',
      '--session-id', 'abc-1',
    ])
    expect(launch.env.COCKPIT_SESSION_ADDRESS).toBe('eml-abc1')
    expect(launch.env.CLAUDE_CONFIG_DIR).toBe(configDir)
    expect(launch.env.DISABLE_AUTOUPDATER).toBe('1')
    // Windows has no file links: sessions run the binary through the current junction (managed-runtime.ts).
    expect(launch.env.PATH.split(delimiter)[0]).toBe(join(home, 'claude', platform.linksFiles ? 'bin' : 'current'))
    expect(launch.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
    expect(launch.env.CLAUDE_CODE_NO_FLICKER).toBe('1')
    // The brain reaches Claude Code through the space's mcp.json, not the session env.
    expect(Object.values(launch.env).join(' ')).not.toContain(space.mcpToken)
  })

  describe('Claude in Chrome on the shared config', () => {
    const file = () => join(configDir, '.claude.json')
    const start = (unattended: boolean) =>
      provider.launch({ sessionId: 'chrome-1', address: 'eml-chrome', space, providerSessionId: null, resume: false, initialPrompt: null, unattended })
    afterEach(() => rmSync(file(), { force: true }))

    it.each([
      ['no file', null, true],
      ['no choice', '{}', true],
      ['an explicit on', '{"claudeInChromeDefaultEnabled":true}', true],
      ['an explicit off', '{"claudeInChromeDefaultEnabled":false}', false],
      ['a file that cannot be read', '{"claudeInChrome', false],
      ['an empty file', '', false],
      ['a file that is no object', '[]', false],
    ])('%s: the same for chat, terminal, the user and an unwatched run', async (_name, content, on) => {
      const { claudeStartOptions } = await import('../src/infrastructure/providers/claude/sdk-runtime.js')
      mkdirSync(configDir, { recursive: true })
      if (content !== null) writeFileSync(file(), content)
      for (const unattended of [false, true]) {
        const launch = start(unattended)
        expect(launch.args.includes('--chrome')).toBe(on)
        expect(claudeStartOptions({ env: launch.env, launch, space }).chrome).toBe(on)
      }
    })

    it('nothing in the cockpit writes it any more: Chrome is switched per agent', async () => {
      const { claudeLoginStatus, writeAgentPatch } = await import('../src/infrastructure/providers/claude/login.js')
      mkdirSync(configDir, { recursive: true })
      writeFileSync(file(), '{"theme":"light","claudeInChromeDefaultEnabled":false}')
      // What a browser from before the change still sends.
      const fromOlderBrowser: AgentPatch = JSON.parse('{"chrome":true}')
      expect(writeAgentPatch(fromOlderBrowser)).toBe('Nothing to change.')
      expect(readFileSync(file(), 'utf8')).toBe('{"theme":"light","claudeInChromeDefaultEnabled":false}')
      expect(await claudeLoginStatus()).not.toHaveProperty('chrome')
    })

    it('neither a host start nor a trusted project writes over a file that cannot be read', async () => {
      const { ensureProjectTrusted, writeIsolationFiles } = await import('../src/infrastructure/providers/claude/isolation.js')
      mkdirSync(configDir, { recursive: true })
      writeFileSync(file(), '{"claudeInChromeDefaultEnabled":false,')
      ensureProjectTrusted('/work')
      writeIsolationFiles('http://127.0.0.1:1/hook', 'token')
      expect(readFileSync(file(), 'utf8')).toBe('{"claudeInChromeDefaultEnabled":false,')
    })
  })

  it('gives a limited session browser control only when it was lent for now', () => {
    mkdirSync(join(configDir, 'spaces', 'space-1'), { recursive: true })
    writeFileSync(space.files.mcpConfig, JSON.stringify({ mcpServers: { eml_brain: { type: 'http', url: 'http://127.0.0.1:60000/mcp' } } }))
    writeFileSync(space.files.settings, JSON.stringify({ allowedMcpServers: [{ serverUrl: 'http://127.0.0.1:60000/mcp' }] }))
    const limited = { sessionId: 'job-1', address: 'eml-job1', space, providerSessionId: null, resume: false, initialPrompt: null, unattended: true,
      toolProfile: { deniedTools: ['Bash'], mcpServers: [] } }
    const without = provider.launch(limited)
    expect(without.args).not.toContain('--chrome')
    expect(without.chrome).toBeUndefined()
    const lent = provider.launch({ ...limited, chrome: true })
    expect(lent.args).toContain('--chrome')
    expect(lent.chrome).toBe(true)
  })

  it('resumes by id and hands an initial prompt over as the last argument', () => {
    const base = { address: 'eml-abc', space, providerSessionId: null, initialPrompt: null, unattended: false }
    expect(provider.launch({ ...base, sessionId: 'abc-1', resume: true }).args.slice(-2)).toEqual(['--resume', 'abc-1'])
    expect(provider.launch({ ...base, sessionId: 'abc-2', resume: false, initialPrompt: '/login', unattended: true }).args.slice(-3))
      .toEqual(['--session-id', 'abc-2', '/login'])
  })

  it('runs unattended sessions in auto whatever the user chose', () => {
    writeFileSync(join(home, 'agents.json'), JSON.stringify({ permissionMode: 'bypassPermissions' }))
    const mode = (unattended: boolean) => {
      const { args } = provider.launch({ sessionId: 'abc-3', address: 'eml-abc3', space, providerSessionId: null, resume: false, initialPrompt: null, unattended })
      return args[args.indexOf('--permission-mode') + 1]
    }
    expect(mode(false)).toBe('bypassPermissions')
    expect(mode(true)).toBe('auto')
  })

  it('has no Remote Control and no renderer setting any more: stored keys change nothing', () => {
    writeFileSync(join(home, 'agents.json'), JSON.stringify({ remoteControl: true, renderer: 'default' }))
    const launch = provider.launch({ sessionId: 'abc-6', address: 'eml-abc6', space, providerSessionId: null, resume: false, initialPrompt: 'hello', unattended: false })
    expect(launch.args).not.toContain('--remote-control')
    expect(launch).not.toHaveProperty('keepRunning')
    expect(launch.env.CLAUDE_CODE_NO_FLICKER).toBe('1')
    writeFileSync(join(home, 'agents.json'), JSON.stringify({}))
  })

  it('in token mode runs workers in chat too, and the chat session\'s CLI gets the setup-token', async () => {
    const { claudeStartOptions } = await import('../src/infrastructure/providers/claude/sdk-runtime.js')
    const fakeToken = `sk-ant-oat01-${'x'.repeat(40)}`
    writeFileSync(join(home, 'claude-login'), `${fakeToken}\n`, { mode: 0o600 })
    writeFileSync(join(home, 'agents.json'), JSON.stringify({ loginMode: 'token' }))
    try {
      const launch = provider.launch({ sessionId: 'tok-1', address: 'eml-tok1', space, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })
      expect(launch.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(fakeToken)
      expect(claudeStartOptions({ env: launch.env, launch, space }).env.CLAUDE_CODE_OAUTH_TOKEN).toBe(fakeToken)
    } finally {
      rmSync(join(home, 'claude-login'), { force: true })
      writeFileSync(join(home, 'agents.json'), JSON.stringify({}))
    }
  })

  it('runs in the chat whatever an old chat view switch says, and has no settings of its own', () => {
    writeFileSync(join(home, 'agents.json'), JSON.stringify({ chatView: false }))
    expect(provider.capabilities.chat).toEqual({ supported: true })
    expect(provider.chatRuntime).toBeDefined()
    expect(provider.settings).toBeUndefined()
    writeFileSync(join(home, 'agents.json'), JSON.stringify({}))
  })

  it('can resume only once Claude Code wrote a transcript', () => {
    const session = { sessionId: 'abc-4', providerSessionId: null, projectPath: null, greeted: null, login: homeLogin }
    expect(provider.canResume(session)).toBe(false)
    mkdirSync(join(configDir, 'projects', '-some-project'), { recursive: true })
    writeFileSync(join(configDir, 'projects', '-some-project', 'abc-4.jsonl'), '')
    expect(provider.canResume(session)).toBe(true)
  })

  it('tells a missing conversation apart from other early exits', () => {
    expect(provider.resumeNotFound('No conversation found with session ID: abc-1')).toBe(true)
    expect(provider.resumeNotFound('error: unknown option')).toBe(false)
  })

  it('maps hooks to turn signals', () => {
    const hook = (extra: Record<string, unknown>) => provider.turnSignal({ session_id: 's1', ...extra })
    expect(hook({ hook_event_name: 'UserPromptSubmit' })).toEqual({ kind: 'turn', providerSessionId: 's1', state: 'working', prompt: true })
    expect(hook({ hook_event_name: 'Stop' })).toEqual({ kind: 'turn', providerSessionId: 's1', state: 'done' })
    expect(hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt' }))
      .toEqual({ kind: 'turn', providerSessionId: 's1', state: 'waiting' })
    expect(hook({ hook_event_name: 'Notification', notification_type: 'idle_prompt' }))
      .toEqual({ kind: 'unclassified', label: 'idle_prompt' })
    expect(hook({ hook_event_name: 'SessionStart' })).toBeNull()
    expect(provider.turnSignal({ hook_event_name: 'Stop' })).toBeNull()
  })

  describe('logins', () => {
    const rtDir = join(home, 'agents', 'motti', 'claude')
    const runtime: SessionAgentRuntime = { id: 'motti', configDirs: { claude: rtDir }, tempDir: join(home, 'agents', 'motti', 'tmp'), chrome: false, problem: () => null, setProblem: () => {} }
    const spaceOn = (login: SessionLogin, own?: SessionAgentRuntime): SessionSpace => ({ ...space, login, runtime: own ?? null })
    const start = (s: SessionSpace) => provider.launch({ sessionId: 'login-1', address: 'eml-login1', space: s, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })
    // The Chrome tests above take the home folder's .claude.json away after each.
    const claudeJson = (dir: string) => existsSync(join(dir, '.claude.json')) ? JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')) as Record<string, unknown> : {}

    it('prepare seeds every login\'s folder, owner-only, and keeps one turn-hook config in the home folder', () => {
      expect(claudeJson(workDir).hasCompletedOnboarding).toBe(true)
      for (const dir of [configDir, workDir]) expect(existsSync(join(dir, 'skills'))).toBe(true)
      if (process.platform !== 'win32') expect(statSync(workDir).mode & 0o777).toBe(0o700)
      expect(existsSync(join(configDir, 'turn-hook.json'))).toBe(true)
      expect(existsSync(join(workDir, 'turn-hook.json'))).toBe(false)
    })

    it('prepareFolderSet seeds a login added later', () => {
      const lateDir = join(home, 'logins', 'late', 'claude-config')
      provider.prepareFolderSet(loginOf('late', lateDir))
      expect(claudeJson(lateDir).hasCompletedOnboarding).toBe(true)
      if (process.platform !== 'win32') expect(statSync(lateDir).mode & 0o777).toBe(0o700)
    })

    it('runs a session in its login\'s folder, and in its agent\'s own folder whatever the login', () => {
      mkdirSync(rtDir, { recursive: true })
      expect(start(spaceOn(homeLogin)).env.CLAUDE_CONFIG_DIR).toBe(configDir)
      expect(start(spaceOn(workLogin)).env.CLAUDE_CONFIG_DIR).toBe(workDir)
      expect(start(spaceOn(workLogin, runtime)).env.CLAUDE_CONFIG_DIR).toBe(rtDir)
    })

    it('refuses a session whose agent has no Claude Code folder', () => {
      expect(() => start(spaceOn(workLogin, { ...runtime, configDirs: {} }))).toThrow(/no config folder/)
      expect(() => start(spaceOn(workLogin, { ...runtime, problem: () => 'its folder is missing' }))).toThrow('its folder is missing')
    })

    it('gives the setup-token to the home login\'s sessions only', () => {
      const fakeToken = `sk-ant-oat01-${'y'.repeat(40)}`
      writeFileSync(join(home, 'claude-login'), `${fakeToken}\n`, { mode: 0o600 })
      writeFileSync(join(home, 'agents.json'), JSON.stringify({ loginMode: 'token' }))
      try {
        mkdirSync(rtDir, { recursive: true })
        expect(start(spaceOn(homeLogin)).env.CLAUDE_CODE_OAUTH_TOKEN).toBe(fakeToken)
        expect(start(spaceOn(workLogin)).env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
        expect(start(spaceOn(homeLogin, runtime)).env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
      } finally {
        rmSync(join(home, 'claude-login'), { force: true })
        writeFileSync(join(home, 'agents.json'), JSON.stringify({}))
      }
    })

    it('gives an agent the token of the subscription its record names, and its "Ask before risky actions"', () => {
      const fakeToken = `sk-ant-oat01-${'s'.repeat(40)}`
      mkdirSync(rtDir, { recursive: true })
      const onSub: SessionAgentRuntime = { ...runtime, ask: false, credential: () => ({ kind: 'token', token: fakeToken }) }
      expect(start(spaceOn(workLogin, onSub)).env.CLAUDE_CODE_OAUTH_TOKEN).toBe(fakeToken)
      const onOwn: SessionAgentRuntime = { ...runtime, ask: true, credential: () => ({ kind: 'own' }) }
      expect(start(spaceOn(workLogin, onOwn)).env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
      const mode = (own: SessionAgentRuntime, unattended = false) => {
        const args = provider.launch({ sessionId: 's-9', address: 'x-s9', space: spaceOn(workLogin, own), providerSessionId: null, resume: false, initialPrompt: null, unattended }).args
        return args[args.indexOf('--permission-mode') + 1]
      }
      expect(mode(onSub)).toBe('bypassPermissions')
      expect(mode(onOwn)).toBe('auto')
      expect(mode(onSub, true)).toBe('auto')
    })

    it('runs an agent on a Claude Code API: Foundry by its endpoint, the Anthropic API by its approved key', () => {
      mkdirSync(rtDir, { recursive: true })
      writeFileSync(join(rtDir, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true }))
      const on = (credential: AgentCredential): SessionAgentRuntime => ({ ...runtime, credential: () => credential })
      const foundry = start(spaceOn(workLogin, on({ kind: 'api', service: 'foundry', baseUrl: 'https://res.services.ai.azure.com/anthropic', model: 'claude-sonnet', apiKey: 'azure-key' }))).env
      expect(foundry).toMatchObject({ CLAUDE_CODE_USE_FOUNDRY: '1', ANTHROPIC_FOUNDRY_BASE_URL: 'https://res.services.ai.azure.com/anthropic', ANTHROPIC_FOUNDRY_API_KEY: 'azure-key', ANTHROPIC_MODEL: 'claude-sonnet' })
      expect(foundry).not.toHaveProperty('ANTHROPIC_API_KEY')
      expect(foundry).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
      // Without a key, Foundry signs in with Azure (az login).
      expect(start(spaceOn(workLogin, on({ kind: 'api', service: 'foundry', baseUrl: 'https://res.services.ai.azure.com/anthropic', model: '', apiKey: null }))).env)
        .not.toHaveProperty('ANTHROPIC_FOUNDRY_API_KEY')
      expect(claudeJson(rtDir).customApiKeyResponses).toBeUndefined()

      const key = `sk-ant-api03-${'k'.repeat(40)}`
      const anthropic = start(spaceOn(workLogin, on({ kind: 'api', service: 'anthropic', baseUrl: 'https://api.anthropic.com', model: '', apiKey: key }))).env
      expect(anthropic.ANTHROPIC_API_KEY).toBe(key)
      expect(anthropic).not.toHaveProperty('ANTHROPIC_BASE_URL')
      expect(anthropic).not.toHaveProperty('ANTHROPIC_MODEL')
      expect(anthropic).not.toHaveProperty('CLAUDE_CODE_USE_FOUNDRY')
      // Approved as Claude Code does it (the key's last 20 characters), once.
      start(spaceOn(workLogin, on({ kind: 'api', service: 'anthropic', baseUrl: 'https://gw.example.com', model: '', apiKey: key })))
      expect(claudeJson(rtDir).customApiKeyResponses).toEqual({ approved: [key.slice(-20)], rejected: [] })
      expect(claudeJson(rtDir).hasCompletedOnboarding).toBe(true)
      expect(JSON.stringify(claudeJson(rtDir))).not.toContain(key)
    })

    it('trusts a project in the folder the space\'s sessions use', () => {
      provider.trustProject('/work/login-project', spaceOn(workLogin))
      expect((claudeJson(workDir).projects as Record<string, { hasTrustDialogAccepted?: boolean }>)['/work/login-project']?.hasTrustDialogAccepted).toBe(true)
      expect((claudeJson(configDir).projects as Record<string, unknown> | undefined)?.['/work/login-project']).toBeUndefined()
    })

    it('a home space follows its login\'s own Chrome value until the migration carries it into the record', () => {
      const before = claudeJson(workDir)
      writeFileSync(join(workDir, '.claude.json'), JSON.stringify({ ...before, claudeInChromeDefaultEnabled: false }))
      try {
        expect(start(spaceOn(workLogin)).args).not.toContain('--chrome')
        expect(start(spaceOn(homeLogin)).args).toContain('--chrome')
      } finally {
        writeFileSync(join(workDir, '.claude.json'), JSON.stringify(before))
      }
    })

    it('reads what Claude Code reports per login folder: signed in, the account, the setup-token only at home', async () => {
      if (process.platform === 'win32') return
      const { CLAUDE_BIN } = await import('../src/infrastructure/providers/claude/runtime.js')
      const { claudeLoginStatus } = await import('../src/infrastructure/providers/claude/login.js')
      mkdirSync(dirname(CLAUDE_BIN), { recursive: true })
      // A stand-in for `claude auth status`: signed in only in the work login, and it tells whether it got a token.
      writeFileSync(CLAUDE_BIN, [
        '#!/bin/sh',
        `if [ "$CLAUDE_CONFIG_DIR" = "${workDir}" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com","subscriptionType":"max"}'; exit 0; fi`,
        'if [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ]; then echo \'{"loggedIn":true,"authMethod":"oauth_token"}\'; exit 0; fi',
        'echo \'{"loggedIn":false}\'',
      ].join('\n'), { mode: 0o755 })
      const fakeToken = `sk-ant-oat01-${'z'.repeat(40)}`
      try {
        provider.auth.invalidate()
        expect(await provider.auth.signedIn(workLogin)).toBe(true)
        expect(await provider.auth.account(workLogin)).toEqual({ email: 'someone@example.com', plan: 'max' })
        expect(await provider.auth.signedIn()).toBe(false)
        expect(await provider.auth.account(homeLogin)).toBeNull()
        expect((await claudeLoginStatus({ login: workLogin })).ownLogin).toBe(true)
        expect((await claudeLoginStatus({ login: homeLogin })).ownLogin).toBe(false)

        writeFileSync(join(home, 'claude-login'), `${fakeToken}\n`, { mode: 0o600 })
        writeFileSync(join(home, 'agents.json'), JSON.stringify({ loginMode: 'token' }))
        // Cached until invalidated, per login.
        provider.auth.invalidate(workLogin)
        expect(await provider.auth.signedIn(homeLogin)).toBe(false)
        provider.auth.invalidate(homeLogin)
        expect(await provider.auth.signedIn(homeLogin)).toBe(true)
        expect(await provider.auth.account(homeLogin)).toEqual({ email: null, plan: null })
      } finally {
        rmSync(CLAUDE_BIN, { force: true })
        rmSync(join(home, 'claude-login'), { force: true })
        writeFileSync(join(home, 'agents.json'), JSON.stringify({}))
        provider.auth.invalidate()
      }
      // No Claude Code to ask: not signed in, no account, no rejection.
      expect(await provider.auth.signedIn(workLogin)).toBe(false)
      expect(await provider.auth.account(workLogin)).toBeNull()
    })

    it('finds, summarises and deletes a conversation in the folder of the login it started on', () => {
      const project = join(workDir, 'projects', '-elsewhere')
      mkdirSync(project, { recursive: true })
      writeFileSync(join(project, 'on-work.jsonl'), '')
      const session = { sessionId: 'on-work', providerSessionId: null, projectPath: null, greeted: null }
      expect(provider.canResume({ ...session, login: workLogin })).toBe(true)
      expect(provider.canResume({ ...session, login: homeLogin })).toBe(false)
      expect(provider.canResume({ ...session, login: workLogin, runtime })).toBe(false)
    })

    it('reads a stored conversation from the folder of the login it started on, and leaves the host\'s environment as it was', async () => {
      const { createClaudeSdkRuntimes } = await import('../src/infrastructure/providers/claude/sdk-runtime.js')
      const { transcriptPathFor } = await import('../src/infrastructure/providers/claude/session-summary.js')
      const sessionId = '0b5e2f6a-1c3d-4e5f-8a9b-0c1d2e3f4a5b'
      const file = transcriptPathFor('/work/history', sessionId, workDir)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify({ type: 'user', uuid: 'u-1', parentUuid: null, sessionId, cwd: '/work/history', timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello from work' } }) + '\n')
      const before = process.env.CLAUDE_CONFIG_DIR
      const runtimes = createClaudeSdkRuntimes()
      const ref = { sessionId, providerSessionId: null, projectPath: '/work/history', greeted: null }
      const onWork = await runtimes.history({ ...ref, login: workLogin })
      expect(onWork.some((e) => e.kind === 'user_message')).toBe(true)
      const atHome = await runtimes.history({ ...ref, login: homeLogin })
      expect(atHome.some((e) => e.kind === 'user_message')).toBe(false)
      expect(process.env.CLAUDE_CONFIG_DIR).toBe(before)
    })
  })

  describe('one launch model for every space', () => {
    const rtRoot = join(home, 'agents', 'vega')
    const rtDir = join(rtRoot, 'claude-config')
    const own: SessionAgentRuntime = { id: 'vega', configDirs: { claude: rtDir }, tempDir: join(rtRoot, 'tmp'), chrome: false, problem: () => null, setProblem: () => {} }
    const ownSpace: SessionSpace = {
      ...space, runtime: own,
      files: { mcpConfig: join(rtDir, 'spaces', 'space-1', 'mcp.json'), settings: join(rtDir, 'spaces', 'space-1', 'settings.json'), emlConfig: space.files.emlConfig },
    }
    const req = (s: SessionSpace, extra: Record<string, unknown> = {}) => ({ sessionId: 'model-1', address: 'eml-model1', space: s, providerSessionId: null, resume: false, initialPrompt: null, unattended: false, ...extra })
    const homeTemp = join(configDir, 'spaces', 'space-1', 'tmp')
    const writeSpace = async (s: SessionSpace) => {
      mkdirSync(dirname(s.files.mcpConfig), { recursive: true })
      writeFileSync(s.files.mcpConfig, JSON.stringify({ mcpServers: { eml_brain: { type: 'http', url: 'http://127.0.0.1:60001/mcp', headers: {} }, lookup: { type: 'stdio', command: 'lookup-mcp', args: [], env: {} } } }))
      writeFileSync(s.files.settings, JSON.stringify({ allowedMcpServers: [{ serverUrl: 'http://127.0.0.1:60001/mcp' }, { serverName: 'lookup' }], hooks: {} }))
    }

    it.each<[string, () => SessionSpace, string]>([
      ['a home space without an agent', () => space, homeTemp],
      ['a home space with an agent', () => ({ ...space, tempDir: join(home, 'agents', 'motti', 'tmp') }), join(home, 'agents', 'motti', 'tmp')],
      ['a space on another login', () => ({ ...space, login: workLogin }), homeTemp],
      ['a space with its agent\'s own runtime', () => ownSpace, join(rtRoot, 'tmp')],
    ])('%s: not strict, connectors not switched off wholesale, the env switches and its own temp folder', async (_name, of, temp) => {
      const { claudeStartOptions } = await import('../src/infrastructure/providers/claude/sdk-runtime.js')
      mkdirSync(rtDir, { recursive: true })
      const s = of()
      await writeSpace(s)
      // A temp folder that is there already, open to others, becomes owner-only.
      mkdirSync(temp, { recursive: true })
      chmodSync(temp, 0o755)
      const launch = provider.launch(req(s))
      expect(launch.args).not.toContain('--strict-mcp-config')
      expect(launch.args.slice(0, 2)).toEqual(['--mcp-config', s.files.mcpConfig])
      expect(launch.args[launch.args.indexOf('--settings') + 1]).toBe(s.files.settings)
      expect(launch.env).not.toHaveProperty('ENABLE_CLAUDEAI_MCP_SERVERS')
      expect(launch.env).toMatchObject({ CLAUDE_CODE_MCP_ALLOWLIST_ENV: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_TMPDIR: temp, TMPDIR: temp })
      expect(existsSync(temp)).toBe(true)
      if (process.platform !== 'win32') expect(statSync(temp).mode & 0o777).toBe(0o700)
      // The chat runs the same: same files, not strict, the launch's env.
      const chat = claudeStartOptions({ env: launch.env, launch, space: s })
      expect(chat).toMatchObject({ strictMcp: false, files: { mcpConfig: s.files.mcpConfig, settings: s.files.settings } })
      expect(chat.env).toMatchObject({ CLAUDE_CODE_MCP_ALLOWLIST_ENV: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_TMPDIR: temp, TMPDIR: temp })
    })

    it('an own runtime takes browser control from its record, a home space from its login\'s default', () => {
      mkdirSync(rtDir, { recursive: true })
      expect(provider.launch(req(ownSpace)).args).not.toContain('--chrome')
      expect(provider.launch(req({ ...ownSpace, runtime: { ...own, chrome: true } })).args).toContain('--chrome')
      expect(provider.launch(req({ ...ownSpace, runtime: { ...own, chrome: true } })).chrome).toBe(true)
      expect(provider.launch(req(space)).args).toContain('--chrome')
    })

    it('browser control only where the session runs on its folder\'s sign-in: a token or an API space starts without it, lent or not', () => {
      mkdirSync(rtDir, { recursive: true })
      const on = (credential: AgentCredential) => ({ ...ownSpace, runtime: { ...own, chrome: true, credential: () => credential } })
      expect(provider.launch(req(on({ kind: 'own' }))).args).toContain('--chrome')
      const token = provider.launch(req(on({ kind: 'token', token: 'sk-ant-oat-test' })))
      expect(token.args).not.toContain('--chrome')
      expect(token.chrome).toBeUndefined()
      expect(provider.launch(req(on({ kind: 'api', baseUrl: 'https://api.example.com', model: 'm', apiKey: 'k' }))).args).not.toContain('--chrome')
      const lent = provider.launch(req(on({ kind: 'token', token: 'sk-ant-oat-test' }), { chrome: true }))
      expect(lent.args).not.toContain('--chrome')
      expect(lent.chrome).toBeUndefined()
    })

    it('a tool-profile session stays strict, connectors off, with the same switches, and its settings allow its extra servers', async () => {
      const { claudeStartOptions } = await import('../src/infrastructure/providers/claude/sdk-runtime.js')
      await writeSpace(space)
      const bridge = { type: 'stdio' as const, command: 'node', args: ['bridge.cjs'], env: {} }
      const launch = provider.launch(req(space, { sessionId: 'job-9', unattended: true, toolProfile: { deniedTools: [], mcpServers: [] }, extraMcpServers: { channel_bridge: bridge } }))
      expect(launch.args).toContain('--strict-mcp-config')
      expect(launch.env).toMatchObject({ ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_MCP_ALLOWLIST_ENV: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', TMPDIR: homeTemp })
      const mcpConfig = launch.args[launch.args.indexOf('--mcp-config') + 1]
      const settings = launch.args[launch.args.indexOf('--settings') + 1]
      expect(Object.keys(JSON.parse(readFileSync(mcpConfig, 'utf8')).mcpServers).sort()).toEqual(['channel_bridge', 'eml_brain'])
      expect(settings).toBe(join(configDir, 'spaces', 'space-1', 'settings-job-9.json'))
      const written = JSON.parse(readFileSync(settings, 'utf8')) as { allowedMcpServers: unknown[]; hooks: unknown }
      expect(written.allowedMcpServers).toEqual([{ serverUrl: 'http://127.0.0.1:60001/mcp' }, { serverName: 'lookup' }, { serverName: 'channel_bridge' }])
      expect(written.hooks).toEqual({})
      if (process.platform !== 'win32') expect(statSync(settings).mode & 0o777).toBe(0o600)
      expect(launch.limits).toEqual({ mcpConfig, deniedTools: [] })
      expect(launch.settings).toBe(settings)
      expect(claudeStartOptions({ env: launch.env, launch, space })).toMatchObject({ strictMcp: true, files: { mcpConfig, settings } })
    })
  })

  it('has the chat, the end_turn tool and messaging; its terminal sessions get no tools from the host', () => {
    expect(provider.capabilities).toEqual({
      chat: { supported: true }, endTurnTool: { supported: true }, messaging: { supported: true },
      terminalTools: { supported: false, reason: 'Claude Code sessions have the cockpit\'s tools built in in the chat; in the terminal fallback they have none.' },
      toolLimits: { supported: true },
    })
  })
})
