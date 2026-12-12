import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { AgentCredential, AgentProvider, SessionAgentRuntime, SessionRef, SessionSpace } from '../src/domain/agent-provider.js'
import type { FolderSet } from '../src/domain/folder-set.js'
import { platform } from '../src/infrastructure/platform/index.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-claude-provider-test-'))
process.env.EML_COCKPIT_HOME = home
// The folder of the space's agent, here the home's isolated one (paths.ts CONFIG_DIR), which a host start writes too.
const configDir = join(home, 'claude-config')
// An agent's own runtime: Claude Code's folder, no temp folder of its own (the space's then), Chrome on in its record.
const runtimeIn = (id: string, claude: string, fields: Partial<SessionAgentRuntime> = {}): SessionAgentRuntime =>
  ({ id, configDirs: { claude }, tempDir: '', chrome: true, problem: () => null, setProblem: () => {}, ...fields })
const homeRuntime = runtimeIn('nova', configDir)
const workDir = join(home, 'agents', 'kira', 'claude-config')
const workRuntime = runtimeIn('kira', workDir)

// The space a session runs in; its files are written by brain-space.ts, not the provider.
const space: SessionSpace = {
  id: 'space-1', mcpToken: 'f'.repeat(64), runtime: homeRuntime,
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
    provider.prepare({ hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: '0123456789abcdef', mcpUrl: 'http://127.0.0.1:60001/mcp', cockpitMcpUrl: 'http://127.0.0.1:60001/mcp/cockpit', writableDirs: [] }, [homeRuntime, workRuntime])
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

  describe('Claude in Chrome and the folder\'s own key', () => {
    const file = () => join(configDir, '.claude.json')
    const start = (chrome: boolean, unattended: boolean) =>
      provider.launch({ sessionId: 'chrome-1', address: 'eml-chrome', space: { ...space, runtime: { ...homeRuntime, chrome } }, providerSessionId: null, resume: false, initialPrompt: null, unattended })
    afterEach(() => rmSync(file(), { force: true }))

    it.each([
      ['no file', null],
      ['an explicit on', '{"claudeInChromeDefaultEnabled":true}'],
      ['an explicit off', '{"claudeInChromeDefaultEnabled":false}'],
      ['a file that cannot be read', '{"claudeInChrome'],
    ])('%s: the record alone decides, the same for chat, terminal, the user and an unwatched run', async (_name, content) => {
      const { claudeStartOptions } = await import('../src/infrastructure/providers/claude/sdk-runtime.js')
      mkdirSync(configDir, { recursive: true })
      if (content !== null) writeFileSync(file(), content)
      for (const chrome of [true, false]) {
        for (const unattended of [false, true]) {
          const launch = start(chrome, unattended)
          expect(launch.args.includes('--chrome')).toBe(chrome)
          expect(claudeStartOptions({ env: launch.env, launch, space }).chrome).toBe(chrome)
        }
      }
      if (content !== null) expect(readFileSync(file(), 'utf8')).toBe(content)
    })

    it('neither a host start nor a trusted project writes over a file that cannot be read', async () => {
      const { ensureProjectTrusted, writeIsolationFiles } = await import('../src/infrastructure/providers/claude/isolation.js')
      mkdirSync(configDir, { recursive: true })
      writeFileSync(file(), '{"claudeInChromeDefaultEnabled":false,')
      ensureProjectTrusted('/work', configDir)
      writeIsolationFiles('http://127.0.0.1:1/hook', 'token', [configDir])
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

  it('a chat session\'s CLI gets the token of the subscription its space runs on, as a terminal\'s does', async () => {
    const { claudeStartOptions } = await import('../src/infrastructure/providers/claude/sdk-runtime.js')
    const fakeToken = `sk-ant-oat01-${'x'.repeat(40)}`
    const onToken: SessionSpace = { ...space, runtime: { ...homeRuntime, credential: () => ({ kind: 'token', token: fakeToken }) } }
    const launch = provider.launch({ sessionId: 'tok-1', address: 'eml-tok1', space: onToken, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })
    expect(launch.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(fakeToken)
    expect(claudeStartOptions({ env: launch.env, launch, space: onToken }).env.CLAUDE_CODE_OAUTH_TOKEN).toBe(fakeToken)
  })

  it('runs in the chat whatever an old chat view switch says, and has no settings of its own', () => {
    writeFileSync(join(home, 'agents.json'), JSON.stringify({ chatView: false }))
    expect(provider.capabilities.chat).toEqual({ supported: true })
    expect(provider.chatRuntime).toBeDefined()
    expect(provider.settings).toBeUndefined()
    writeFileSync(join(home, 'agents.json'), JSON.stringify({}))
  })

  it('can resume only once Claude Code wrote a transcript', () => {
    const session: SessionRef = { sessionId: 'abc-4', providerSessionId: null, projectPath: null, greeted: null, runtime: homeRuntime }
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

  describe('runtimes', () => {
    const rtDir = join(home, 'agents', 'motti', 'claude')
    const runtime: SessionAgentRuntime = { id: 'motti', configDirs: { claude: rtDir }, tempDir: join(home, 'agents', 'motti', 'tmp'), chrome: false, problem: () => null, setProblem: () => {} }
    const spaceOn = (own: SessionAgentRuntime | null): SessionSpace => ({ ...space, runtime: own })
    const start = (s: SessionSpace) => provider.launch({ sessionId: 'login-1', address: 'eml-login1', space: s, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })
    // The Chrome tests above take the home folder's .claude.json away after each.
    const claudeJson = (dir: string) => existsSync(join(dir, '.claude.json')) ? JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')) as Record<string, unknown> : {}

    it('prepare seeds every folder set\'s folder, owner-only, and keeps one turn-hook config outside every Claude Code folder', () => {
      expect(claudeJson(workDir).hasCompletedOnboarding).toBe(true)
      for (const dir of [configDir, workDir]) expect(existsSync(join(dir, 'skills'))).toBe(true)
      if (process.platform !== 'win32') expect(statSync(workDir).mode & 0o777).toBe(0o700)
      expect(existsSync(join(home, 'hooks', 'claude-turn-hook.json'))).toBe(true)
      for (const dir of [configDir, workDir]) expect(existsSync(join(dir, 'turn-hook.json'))).toBe(false)
    })

    it('runs a session in its runtime\'s folder, and none in a space without one', () => {
      mkdirSync(rtDir, { recursive: true })
      expect(start(spaceOn(homeRuntime)).env.CLAUDE_CONFIG_DIR).toBe(configDir)
      expect(start(spaceOn(workRuntime)).env.CLAUDE_CONFIG_DIR).toBe(workDir)
      expect(start(spaceOn(runtime)).env.CLAUDE_CONFIG_DIR).toBe(rtDir)
      expect(() => start(spaceOn(null))).toThrow('This space has no agent with its own runtime; bind one in Settings › Spaces.')
    })

    it('refuses a session whose agent has no Claude Code folder', () => {
      expect(() => start(spaceOn({ ...runtime, configDirs: {} }))).toThrow(/no config folder/)
      expect(() => start(spaceOn({ ...runtime, problem: () => 'its folder is missing' }))).toThrow('its folder is missing')
    })

    it('gives no session the setup-token a home from before left, nor its token mode', () => {
      const fakeToken = `sk-ant-oat01-${'y'.repeat(40)}`
      writeFileSync(join(home, 'claude-login'), `${fakeToken}\n`, { mode: 0o600 })
      writeFileSync(join(home, 'agents.json'), JSON.stringify({ loginMode: 'token' }))
      try {
        mkdirSync(rtDir, { recursive: true })
        expect(start(spaceOn(homeRuntime)).env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
        expect(start(spaceOn(runtime)).env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
      } finally {
        rmSync(join(home, 'claude-login'), { force: true })
        writeFileSync(join(home, 'agents.json'), JSON.stringify({}))
      }
    })

    it('gives an agent the token of the subscription its record names, and its "Ask before risky actions"', () => {
      const fakeToken = `sk-ant-oat01-${'s'.repeat(40)}`
      mkdirSync(rtDir, { recursive: true })
      const onSub: SessionAgentRuntime = { ...runtime, ask: false, credential: () => ({ kind: 'token', token: fakeToken }) }
      expect(start(spaceOn(onSub)).env.CLAUDE_CODE_OAUTH_TOKEN).toBe(fakeToken)
      const onOwn: SessionAgentRuntime = { ...runtime, ask: true, credential: () => ({ kind: 'own' }) }
      expect(start(spaceOn(onOwn)).env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
      const mode = (own: SessionAgentRuntime, unattended = false) => {
        const args = provider.launch({ sessionId: 's-9', address: 'x-s9', space: spaceOn(own), providerSessionId: null, resume: false, initialPrompt: null, unattended }).args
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
      const foundry = start(spaceOn(on({ kind: 'api', service: 'foundry', baseUrl: 'https://res.services.ai.azure.com/anthropic', model: 'claude-sonnet', apiKey: 'azure-key' }))).env
      expect(foundry).toMatchObject({ CLAUDE_CODE_USE_FOUNDRY: '1', ANTHROPIC_FOUNDRY_BASE_URL: 'https://res.services.ai.azure.com/anthropic', ANTHROPIC_FOUNDRY_API_KEY: 'azure-key', ANTHROPIC_MODEL: 'claude-sonnet' })
      expect(foundry).not.toHaveProperty('ANTHROPIC_API_KEY')
      expect(foundry).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
      // Without a key, Foundry signs in with Azure (az login).
      expect(start(spaceOn(on({ kind: 'api', service: 'foundry', baseUrl: 'https://res.services.ai.azure.com/anthropic', model: '', apiKey: null }))).env)
        .not.toHaveProperty('ANTHROPIC_FOUNDRY_API_KEY')
      expect(claudeJson(rtDir).customApiKeyResponses).toBeUndefined()

      const key = `sk-ant-api03-${'k'.repeat(40)}`
      const anthropic = start(spaceOn(on({ kind: 'api', service: 'anthropic', baseUrl: 'https://api.anthropic.com', model: '', apiKey: key }))).env
      expect(anthropic.ANTHROPIC_API_KEY).toBe(key)
      expect(anthropic).not.toHaveProperty('ANTHROPIC_BASE_URL')
      expect(anthropic).not.toHaveProperty('ANTHROPIC_MODEL')
      expect(anthropic).not.toHaveProperty('CLAUDE_CODE_USE_FOUNDRY')
      // Approved as Claude Code does it (the key's last 20 characters), once.
      start(spaceOn(on({ kind: 'api', service: 'anthropic', baseUrl: 'https://gw.example.com', model: '', apiKey: key })))
      expect(claudeJson(rtDir).customApiKeyResponses).toEqual({ approved: [key.slice(-20)], rejected: [] })
      expect(claudeJson(rtDir).hasCompletedOnboarding).toBe(true)
      expect(JSON.stringify(claudeJson(rtDir))).not.toContain(key)
    })

    it('trusts a project in the folder the space\'s sessions use', () => {
      provider.trustProject('/work/login-project', spaceOn(workRuntime))
      expect((claudeJson(workDir).projects as Record<string, { hasTrustDialogAccepted?: boolean }>)['/work/login-project']?.hasTrustDialogAccepted).toBe(true)
      expect((claudeJson(configDir).projects as Record<string, unknown> | undefined)?.['/work/login-project']).toBeUndefined()
    })

    it('reads what Claude Code reports per folder set: signed in and the account, cached per folder until invalidated', async () => {
      if (process.platform === 'win32') return
      const { CLAUDE_BIN } = await import('../src/infrastructure/providers/claude/runtime.js')
      mkdirSync(dirname(CLAUDE_BIN), { recursive: true })
      // A stand-in for `claude auth status`, signed in in the folders named.
      const signedInIn = (dirs: string[]) => writeFileSync(CLAUDE_BIN, [
        '#!/bin/sh',
        ...dirs.map((dir) => `if [ "$CLAUDE_CONFIG_DIR" = "${dir}" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com","subscriptionType":"max"}'; exit 0; fi`),
        'echo \'{"loggedIn":false}\'',
      ].join('\n'), { mode: 0o755 })
      const noClaude: FolderSet = { configDirs: { codex: join(home, 'agents', 'kira', 'codex-config') } }
      try {
        signedInIn([workDir])
        provider.auth.invalidate()
        expect(await provider.auth.signedIn(workRuntime)).toBe(true)
        expect(await provider.auth.account(workRuntime)).toEqual({ email: 'someone@example.com', plan: 'max' })
        expect(await provider.auth.signedIn(homeRuntime)).toBe(false)
        expect(await provider.auth.account(homeRuntime)).toBeNull()
        // A set without a Claude Code folder is not signed in, whatever is signed in elsewhere.
        expect(await provider.auth.signedIn(noClaude)).toBe(false)
        expect(await provider.auth.account(noClaude)).toBeNull()

        // Cached until invalidated, per folder.
        signedInIn([workDir, configDir])
        provider.auth.invalidate(workRuntime)
        expect(await provider.auth.signedIn(homeRuntime)).toBe(false)
        provider.auth.invalidate(homeRuntime)
        expect(await provider.auth.signedIn(homeRuntime)).toBe(true)
      } finally {
        rmSync(CLAUDE_BIN, { force: true })
        provider.auth.invalidate()
      }
      // No Claude Code to ask: not signed in, no account, no rejection.
      expect(await provider.auth.signedIn(workRuntime)).toBe(false)
      expect(await provider.auth.account(workRuntime)).toBeNull()
    })

    it('answers a launch check definitely only when Claude Code said so: signed in, not signed in, or null when it could not say', async () => {
      if (process.platform === 'win32') return
      const { CLAUDE_BIN } = await import('../src/infrastructure/providers/claude/runtime.js')
      mkdirSync(dirname(CLAUDE_BIN), { recursive: true })
      const answer = (out: string) => writeFileSync(CLAUDE_BIN, `#!/bin/sh\necho '${out}'\n`, { mode: 0o755 })
      try {
        answer('{"loggedIn":true}')
        provider.auth.invalidate()
        expect(await provider.auth.signInState?.(workRuntime)).toBe(true)
        answer('{"loggedIn":false}')
        provider.auth.invalidate()
        expect(await provider.auth.signInState?.(workRuntime)).toBe(false)
        answer('updating, try again')
        provider.auth.invalidate()
        expect(await provider.auth.signInState?.(workRuntime)).toBeNull()
      } finally {
        rmSync(CLAUDE_BIN, { force: true })
        provider.auth.invalidate()
      }
      // Claude Code missing: it could not say.
      expect(await provider.auth.signInState?.(workRuntime)).toBeNull()
    })

    it('asks once more when Claude Code could not say, and never keeps "could not say" as the answer', async () => {
      if (process.platform === 'win32') return
      const { CLAUDE_BIN } = await import('../src/infrastructure/providers/claude/runtime.js')
      mkdirSync(dirname(CLAUDE_BIN), { recursive: true })
      // Claude Code rewrites its .claude.json while sessions run: a status read in the middle prints nothing and fails.
      const runs = join(home, 'auth-status-runs')
      writeFileSync(CLAUDE_BIN, [
        '#!/bin/sh',
        `n=$(cat '${runs}' 2>/dev/null || echo 0)`,
        `echo $((n + 1)) > '${runs}'`,
        'if [ "$n" = 0 ]; then exit 1; fi',
        'echo \'{"loggedIn":true}\'',
      ].join('\n'), { mode: 0o755 })
      try {
        provider.auth.invalidate()
        expect(await provider.auth.signInState?.(workRuntime)).toBe(true)
        expect(readFileSync(runs, 'utf8').trim()).toBe('2')

        // Still nothing it understands on the second ask: it could not say, and the next ask asks Claude Code again.
        writeFileSync(CLAUDE_BIN, '#!/bin/sh\necho \'updating, try again\'\n', { mode: 0o755 })
        provider.auth.invalidate()
        expect(await provider.auth.signInState?.(workRuntime)).toBeNull()
        writeFileSync(CLAUDE_BIN, '#!/bin/sh\necho \'{"loggedIn":true}\'\n', { mode: 0o755 })
        expect(await provider.auth.signInState?.(workRuntime)).toBe(true)
      } finally {
        rmSync(CLAUDE_BIN, { force: true })
        rmSync(runs, { force: true })
        provider.auth.invalidate()
      }
      // Claude Code missing: asking again would not help, so it says so at once.
      const started = Date.now()
      expect(await provider.auth.signInState?.(workRuntime)).toBeNull()
      expect(Date.now() - started).toBeLessThan(250)
    })

    it('no session reads a transcript from a folder its record does not name', async () => {
      const { transcriptPathFor } = await import('../src/infrastructure/providers/claude/session-summary.js')
      // One conversation in the work agent's folder; the same id nowhere else.
      const projectPath = '/work/elsewhere'
      const write = (dir: string) => {
        const file = transcriptAt(dir)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, JSON.stringify({ type: 'user', uuid: 'u-1', parentUuid: null, sessionId: 'on-work', cwd: projectPath, timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello from work' } }) + '\n')
        return file
      }
      const transcriptAt = (dir: string) => transcriptPathFor(projectPath, 'on-work', dir)
      const inWork = write(workDir)
      const of = (own: SessionAgentRuntime | null): SessionRef => ({ sessionId: 'on-work', providerSessionId: null, projectPath, greeted: null, runtime: own })

      // Its own runtime's folder: found and read.
      expect(provider.canResume(of(workRuntime))).toBe(true)
      expect(provider.summary(of(workRuntime)).summary).toBe('hello from work')
      // Without a runtime: nothing is read, nothing deleted.
      expect(provider.canResume(of(null))).toBe(false)
      expect(provider.summary(of(null))).toMatchObject({ summary: null, messageCount: 0, lastMessageAt: null })
      provider.deleteTranscript(of(null))
      expect(existsSync(inWork)).toBe(true)
      // Another runtime (another agent's, or the home's isolated folder): not found there, and not deleted from here.
      for (const other of [runtime, homeRuntime]) {
        expect(provider.canResume(of(other))).toBe(false)
        expect(provider.summary(of(other))).toMatchObject({ summary: null, messageCount: 0, lastMessageAt: null })
        provider.deleteTranscript(of(other))
        expect(existsSync(inWork)).toBe(true)
      }
      // A runtime without a Claude Code folder reads none either.
      expect(provider.canResume(of({ ...workRuntime, configDirs: {} }))).toBe(false)
      expect(provider.summary(of({ ...workRuntime, configDirs: {} })).summary).toBeNull()
      // Its own runtime deletes it from its own folder.
      provider.deleteTranscript(of(workRuntime))
      expect(existsSync(inWork)).toBe(false)
    })

    it('reads a stored conversation from its runtime\'s folder only, and leaves the host\'s environment as it was', async () => {
      const { createClaudeSdkRuntimes } = await import('../src/infrastructure/providers/claude/sdk-runtime.js')
      const { transcriptPathFor } = await import('../src/infrastructure/providers/claude/session-summary.js')
      const sessionId = '0b5e2f6a-1c3d-4e5f-8a9b-0c1d2e3f4a5b'
      const file = transcriptPathFor('/work/history', sessionId, workDir)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify({ type: 'user', uuid: 'u-1', parentUuid: null, sessionId, cwd: '/work/history', timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello from work' } }) + '\n')
      const before = process.env.CLAUDE_CONFIG_DIR
      const runtimes = createClaudeSdkRuntimes()
      const ref = { sessionId, providerSessionId: null, projectPath: '/work/history', greeted: null }
      const onWork = await runtimes.history({ ...ref, runtime: workRuntime })
      expect(onWork.some((e) => e.kind === 'user_message')).toBe(true)
      const atHome = await runtimes.history({ ...ref, runtime: homeRuntime })
      expect(atHome.some((e) => e.kind === 'user_message')).toBe(false)
      await expect(runtimes.history({ ...ref, runtime: null })).rejects.toThrow('This space has no agent with its own runtime; bind one in Settings › Spaces.')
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
      ['a runtime without a temp folder of its own', () => space, homeTemp],
      ['a runtime without one, the space naming its agent\'s', () => ({ ...space, tempDir: join(home, 'agents', 'motti', 'tmp') }), join(home, 'agents', 'motti', 'tmp')],
      ['a runtime with its own temp folder', () => ownSpace, join(rtRoot, 'tmp')],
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

    it('takes browser control from the runtime\'s record only', () => {
      mkdirSync(rtDir, { recursive: true })
      expect(provider.launch(req(ownSpace)).args).not.toContain('--chrome')
      expect(provider.launch(req(ownSpace)).chrome).toBeUndefined()
      expect(provider.launch(req({ ...ownSpace, runtime: { ...own, chrome: true } })).args).toContain('--chrome')
      expect(provider.launch(req({ ...ownSpace, runtime: { ...own, chrome: true } })).chrome).toBe(true)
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

// One folder per subscription (infrastructure/subscription-folders.ts): a space's session files live outside every
// Claude Code folder, the subscription's folder gets only what every agent on it shares, and a chat started on one
// subscription resumes on another through the shared chat folder.
describe('Claude Code on a subscription folder', () => {
  const host = { mcpUrl: 'http://127.0.0.1:60001/mcp', hooksUrl: 'http://127.0.0.1:60001/hooks', mcpToken: 'e'.repeat(64) }
  const record = (id: string) => ({
    version: 2 as const, agentId: id, login: 'home', use: { claude: 'own', codex: null, qwen: null }, start: 'claude' as const, ask: true,
    codex: { sandboxNetwork: false, reasoningEffort: 'default' }, skills: ['mine'], chrome: true, tempDir: join(home, 'agents', id, 'tmp'), harnesses: {},
  })

  it('writes the space files into hooks/spaces/<id>; the subscription folder holds the managed skills, .claude.json and its chat links only', async () => {
    const { createClaudeProvider } = await import('../src/infrastructure/providers/claude/index.js')
    const { writeRuntimeFiles } = await import('../src/infrastructure/providers/claude/isolation.js')
    const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
    const dir = subscriptionFolders(home).ensureSubscriptionFolder('sub-aaaaaaaaaaaa', 'claude')
    createClaudeProvider().prepare({ hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: '0123456789abcdef', mcpUrl: host.mcpUrl, cockpitMcpUrl: `${host.mcpUrl}/cockpit`, writableDirs: [] }, [{ configDirs: { claude: dir } }])
    const problems: string[] = []
    const files = writeRuntimeFiles({
      kind: 'own', id: 'ada', configDirs: { claude: dir }, tempDir: join(home, 'agents', 'ada', 'tmp'), chrome: true, record: record('ada'),
      problem: () => null, setProblem: (why) => { problems.push(why) },
    }, 'space-9', join(home, 'hooks', 'claude-turn-hook.json'), host)
    expect(problems).toEqual([])
    expect(files).toEqual({ mcpConfig: join(home, 'hooks', 'spaces', 'space-9', 'mcp.json'), settings: join(home, 'hooks', 'spaces', 'space-9', 'settings.json'), emlConfig: join(home, 'eml', 'spaces', 'space-9', 'config'), qwenSettings: join(home, 'hooks', 'spaces', 'space-9', 'qwen-settings.json') })
    expect(existsSync(files.mcpConfig)).toBe(true)
    expect(readdirSync(dir).sort()).toEqual(['.claude.json', 'file-history', 'projects', 'skills'])
    expect(readdirSync(join(dir, 'skills'))).toEqual(expect.arrayContaining(['consolidate', 'checkpoint', 'getting-started', 'schedule', 'task-run']))
    // The agent's own skill list is not enforced there: its skills are shared by every agent on the subscription.
    expect(existsSync(join(dir, 'skills', 'mine'))).toBe(false)
  })

  it('prepareRuntime gives a folder made after the boot the managed skills and the first-run state; a missing one stays missing', async () => {
    const { createClaudeProvider } = await import('../src/infrastructure/providers/claude/index.js')
    const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
    const provider = createClaudeProvider()
    provider.prepare({ hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: '0123456789abcdef', mcpUrl: host.mcpUrl, cockpitMcpUrl: `${host.mcpUrl}/cockpit`, writableDirs: [] }, [])
    const dir = subscriptionFolders(home).ensureSubscriptionFolder('sub-later0000001', 'claude')
    provider.prepareRuntime?.(runtimeIn('ada', dir))
    expect(readdirSync(join(dir, 'skills'))).toContain('consolidate')
    expect(JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')).hasCompletedOnboarding).toBe(true)
    const missing = join(home, 'subscriptions', 'sub-missing00001', 'claude-config')
    provider.prepareRuntime?.(runtimeIn('ada', missing))
    expect(existsSync(missing)).toBe(false)
  })

  it('prepareRuntime seeds a folder once per boot: a session\'s changes in its .claude.json since are never written over', async () => {
    const { createClaudeProvider } = await import('../src/infrastructure/providers/claude/index.js')
    const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
    const provider = createClaudeProvider()
    provider.prepare({ hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: '0123456789abcdef', mcpUrl: host.mcpUrl, cockpitMcpUrl: `${host.mcpUrl}/cockpit`, writableDirs: [] }, [])
    const dir = subscriptionFolders(home).ensureSubscriptionFolder('sub-onceperboot1', 'claude')
    provider.prepareRuntime?.(runtimeIn('ada', dir))
    // A session in the folder changed its file since; another space opens on the folder.
    const changed = JSON.stringify({ ...JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')), diffSidebarOpen: true, mine: 1 })
    writeFileSync(join(dir, '.claude.json'), changed)
    provider.prepareRuntime?.(runtimeIn('juno', dir))
    expect(readFileSync(join(dir, '.claude.json'), 'utf8')).toBe(changed)
  })

  it('prepareRuntime counts a folder prepared only once its .claude.json could be read and seeded', async () => {
    const { createClaudeProvider } = await import('../src/infrastructure/providers/claude/index.js')
    const provider = createClaudeProvider()
    provider.prepare({ hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: '0123456789abcdef', mcpUrl: host.mcpUrl, cockpitMcpUrl: `${host.mcpUrl}/cockpit`, writableDirs: [] }, [])
    const dir = join(home, 'unreadable-first', 'claude-config')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.claude.json'), '{"half":')
    provider.prepareRuntime?.(runtimeIn('ada', dir))
    expect(readFileSync(join(dir, '.claude.json'), 'utf8')).toBe('{"half":')
    // Claude Code wrote it whole since: the next space that opens on the folder seeds it.
    writeFileSync(join(dir, '.claude.json'), '{}')
    provider.prepareRuntime?.(runtimeIn('juno', dir))
    expect(JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')).hasCompletedOnboarding).toBe(true)
  })

  it('seeds .claude.json only when something is missing, and replaces it in one step', async () => {
    const { writeIsolationFiles } = await import('../src/infrastructure/providers/claude/isolation.js')
    const dir = join(home, 'seed-once', 'claude-config')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ projects: {} }))
    const before = statSync(join(dir, '.claude.json')).ino
    writeIsolationFiles('http://127.0.0.1:1/hook', 'token', [dir])
    // Written by a rename over the file: a new inode, no temp file left.
    const seeded = statSync(join(dir, '.claude.json')).ino
    expect(seeded).not.toBe(before)
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([])
    // Nothing is missing now: the next start writes nothing.
    writeIsolationFiles('http://127.0.0.1:1/hook', 'token', [dir])
    expect(statSync(join(dir, '.claude.json')).ino).toBe(seeded)
  })

  it('resumes a chat after its space moved from subscription A to B', async () => {
    const { createClaudeProvider } = await import('../src/infrastructure/providers/claude/index.js')
    const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
    const folders = subscriptionFolders(home)
    const a = folders.ensureSubscriptionFolder('sub-aaaaaaaaaaab', 'claude')
    const b = folders.ensureSubscriptionFolder('sub-bbbbbbbbbbbb', 'claude')
    mkdirSync(join(a, 'projects', '-work'), { recursive: true })
    writeFileSync(join(a, 'projects', '-work', 'moved-1.jsonl'), '{}\n')
    const session: SessionRef = { sessionId: 'moved-1', providerSessionId: null, projectPath: null, greeted: null, runtime: runtimeIn('ada', b) }
    expect(createClaudeProvider().canResume(session)).toBe(true)
  })
})
