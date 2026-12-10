import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentProvider, SessionAgentRuntime, SessionSpace } from '../src/domain/agent-provider.js'
import type { SessionLogin } from '../src/domain/login.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-qwen-provider-test-'))
process.env.EML_COCKPIT_HOME = home
const qwenHome = join(home, 'qwen-config')
const HOOK_TOKEN = '0123456789abcdef'
const MCP_TOKEN = 'f'.repeat(64)
const MCP_URL = 'http://127.0.0.1:60001/mcp'
const COCKPIT_MCP_URL = 'http://127.0.0.1:60001/mcp/cockpit'
const API_KEY = 'sk-test-0000'
const darwin = process.platform === 'darwin'
// The home login keeps today's folders; another login has its own under logins/ (paths.ts loginConfigDirs).
const HOME: SessionLogin = { id: 'home', label: 'Home', configDirs: { claude: join(home, 'claude-config'), codex: join(home, 'codex-config'), qwen: qwenHome } }
const workDir = (cli: string) => join(home, 'logins', 'work', `${cli}-config`)
const WORK: SessionLogin = { id: 'work', label: 'Work', configDirs: { claude: workDir('claude'), codex: workDir('codex'), qwen: workDir('qwen') } }
const WORK_KEY = 'sk-work-0000'

afterAll(() => rmSync(home, { recursive: true, force: true }))

// The space a session runs in; Qwen Code gets its MCP token through the session env, not a file of its own.
const space: SessionSpace = {
  id: 'space-1', mcpToken: MCP_TOKEN, login: HOME,
  files: {
    mcpConfig: join(home, 'claude-config', 'spaces', 'space-1', 'mcp.json'),
    settings: join(home, 'claude-config', 'spaces', 'space-1', 'settings.json'),
    emlConfig: join(home, 'eml', 'spaces', 'space-1', 'config'),
  },
}

const prepare = (provider: AgentProvider, hookToken = HOOK_TOKEN) => provider.prepare({
  hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken, mcpUrl: MCP_URL, cockpitMcpUrl: COCKPIT_MCP_URL,
  writableDirs: [join(home, 'spawn-inbox'), join(home, 'tasks')],
}, [HOME, WORK])

describe('Qwen Code settings', () => {
  let provider: AgentProvider
  beforeAll(async () => {
    const { createQwenProvider } = await import('../src/infrastructure/providers/qwen/index.js')
    provider = createQwenProvider()
  })

  it('keeps the endpoint in agents.json and the key in its own owner-only file, never back to the UI', () => {
    expect(provider.settings?.read()).toEqual({ permissionMode: 'auto', baseUrl: '', model: '', apiKeySet: false, sandboxed: darwin })
    expect(provider.settings?.write({ baseUrl: ' https://openrouter.ai/api/v1 ', model: 'qwen/qwen3.8-27b', apiKey: API_KEY })).toBeNull()
    expect(provider.settings?.read()).toEqual({ permissionMode: 'auto', baseUrl: 'https://openrouter.ai/api/v1', model: 'qwen/qwen3.8-27b', apiKeySet: true, sandboxed: darwin })
    expect(JSON.stringify(provider.settings?.read())).not.toContain(API_KEY)
    expect(readFileSync(join(home, 'agents.json'), 'utf8')).not.toContain(API_KEY)
    const keyFile = join(home, 'qwen-api-key')
    expect(readFileSync(keyFile, 'utf8').trim()).toBe(API_KEY)
    if (process.platform !== 'win32') expect(statSync(keyFile).mode & 0o777).toBe(0o600)
    // An empty key removes it: a local endpoint needs none.
    expect(provider.settings?.write({ apiKey: '' })).toBeNull()
    expect(existsSync(keyFile)).toBe(false)
    expect(provider.settings?.read()).toMatchObject({ apiKeySet: false })
    expect(provider.settings?.write({ apiKey: API_KEY })).toBeNull()
  })

  it('refuses what is not a setting', () => {
    expect(provider.settings?.write({ baseUrl: 'ftp://x' })).toMatch(/http\(s\) URL/)
    expect(provider.settings?.write({ baseUrl: 'not a url' })).toMatch(/http\(s\) URL/)
    expect(provider.settings?.write({ permissionMode: 'yolo' })).toMatch(/one of auto, ask, off/)
    expect(provider.settings?.write({ apiKey: 'a b' })).toMatch(/without spaces/)
    // The chat view switch is gone: every session runs in the chat.
    expect(provider.settings?.write({ chatView: true })).toMatch(/unknown setting/)
    expect(provider.settings?.write({ somethingElse: true })).toMatch(/unknown setting/)
  })

  it('keeps another login\'s endpoint and key in that login\'s folder, owner-only; the permission mode is the whole cockpit\'s', () => {
    expect(provider.settings?.read(WORK)).toEqual({ permissionMode: 'auto', baseUrl: '', model: '', apiKeySet: false, sandboxed: darwin })
    expect(provider.settings?.write({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3.8:9b', apiKey: WORK_KEY }, WORK)).toBeNull()
    expect(provider.settings?.read(WORK)).toEqual({ permissionMode: 'auto', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3.8:9b', apiKeySet: true, sandboxed: darwin })
    expect(JSON.stringify(provider.settings?.read(WORK))).not.toContain(WORK_KEY)
    const keyFile = join(home, 'logins', 'work', 'qwen-api-key')
    const endpointFile = join(home, 'logins', 'work', 'qwen-endpoint.json')
    expect(readFileSync(keyFile, 'utf8').trim()).toBe(WORK_KEY)
    expect(JSON.parse(readFileSync(endpointFile, 'utf8'))).toEqual({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3.8:9b' })
    if (process.platform !== 'win32') for (const file of [keyFile, endpointFile]) expect(statSync(file).mode & 0o777).toBe(0o600)
    // The home login keeps agents.json and QWEN_API_KEY_FILE, untouched by another login's.
    expect(provider.settings?.read()).toMatchObject({ baseUrl: 'https://openrouter.ai/api/v1', model: 'qwen/qwen3.8-27b', apiKeySet: true })
    expect(provider.settings?.read(HOME)).toEqual(provider.settings?.read())
    expect(readFileSync(join(home, 'qwen-api-key'), 'utf8').trim()).toBe(API_KEY)
    expect(readFileSync(join(home, 'agents.json'), 'utf8')).not.toContain('11434')
    // One field at a time keeps the other.
    expect(provider.settings?.write({ model: 'qwen3.8:14b' }, WORK)).toBeNull()
    expect(provider.settings?.read(WORK)).toMatchObject({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3.8:14b' })
    expect(provider.settings?.write({ permissionMode: 'ask' }, WORK)).toBeNull()
    expect(provider.settings?.read()).toMatchObject({ permissionMode: 'ask' })
    expect(provider.settings?.write({ permissionMode: 'auto', model: 'qwen3.8:9b' }, WORK)).toBeNull()
  })
})

describe('Qwen Code in the registry', () => {
  it('is offered on macOS and Linux', async () => {
    const { defaultProviders } = await import('../src/infrastructure/providers/registry.js')
    expect(defaultProviders('darwin').map((provider) => provider.id)).toEqual(['claude', 'codex', 'qwen'])
    expect(defaultProviders('linux').map((provider) => provider.id)).toEqual(['claude', 'codex', 'qwen'])
    expect(defaultProviders('win32').map((provider) => provider.id)).toEqual(['claude', 'codex'])
  })
})

describe('what Qwen Code can do', () => {
  let provider: AgentProvider
  beforeAll(async () => {
    const { createQwenProvider } = await import('../src/infrastructure/providers/qwen/index.js')
    provider = createQwenProvider()
  })

  it('runs in the chat, with the cockpit\'s tools from the host: workers there, and a chat session can be sent a message', () => {
    expect(provider.capabilities).toEqual({
      chat: { supported: true },
      endTurnTool: { supported: true },
      messaging: { supported: true },
      terminalTools: { supported: true },
      toolLimits: { supported: false, reason: 'Qwen Code sessions cannot be limited to some tools: a worker with tool limits needs Claude Code.' },
    })
    expect(provider.chatRuntime.workerMode).toBe('auto')
    expect(provider.chatRuntime.reportsTurns).toBe(true)
    expect(provider.messagingOf?.({ runtime: 'sdk' })).toEqual({ supported: true })
    expect(provider.messagingOf?.({ runtime: 'terminal' })).toMatchObject({ supported: false })
  })
})

// Where the registry offers Qwen Code (registry.ts): not on Windows, whose paths and hook quoting differ.
describe.runIf(process.platform === 'darwin' || process.platform === 'linux')('Qwen Code provider', () => {
  let provider: AgentProvider
  const settings = () => JSON.parse(readFileSync(join(qwenHome, 'settings.json'), 'utf8'))

  beforeAll(async () => {
    const { createQwenProvider } = await import('../src/infrastructure/providers/qwen/index.js')
    provider = createQwenProvider()
    // Qwen Code's own state, and what an older cockpit wrote: the first stays, the second goes.
    mkdirSync(qwenHome, { recursive: true })
    writeFileSync(join(qwenHome, 'settings.json'), JSON.stringify({
      $version: 4,
      ui: { theme: 'Dracula' },
      mcpServers: { eml_brain: { url: 'http://old' }, other: { command: 'x' } },
      hooks: { Notification: [{ hooks: [{ type: 'command', command: 'old' }] }] },
      tools: { exclude: ['my_tool'] },
    }))
    prepare(provider)
  })

  it('turns telemetry, its own updates, prompt suggestions and its own memory off; keeps its own viewport', () => {
    // Its own memory: the managed auto-memory and dream, the skills it would write itself, and the memory tools
    // (save_memory writes QWEN.md) — next to the tools the user excluded.
    expect(settings()).toMatchObject({
      $version: 4,
      privacy: { usageStatisticsEnabled: false },
      telemetry: { enabled: false },
      general: { disableAutoUpdate: true },
      security: { auth: { selectedType: 'openai' } },
      ui: { theme: 'Dracula', useTerminalBuffer: true, mouseTracking: true, enablePromptSuggestions: false },
      memory: { enableManagedAutoMemory: false, enableManagedAutoDream: false, enableAutoSkill: false },
      tools: { toolSearch: { enabled: false }, exclude: ['my_tool', 'save_memory', 'manage_memory', 'search_memory'] },
    })
    prepare(provider)
    expect(settings().tools.exclude).toEqual(['my_tool', 'save_memory', 'manage_memory', 'search_memory'])
  })

  it('registers the host\'s brain MCP endpoint and the cockpit\'s own session tools, the space and session as headers from the session env — no token in the file', () => {
    const headers = { 'x-cockpit-mcp-token': '${COCKPIT_MCP_TOKEN}', 'x-eml-session': '${COCKPIT_SESSION_ID}' }
    expect(settings().mcpServers).toEqual({
      eml_brain: { httpUrl: MCP_URL, headers, trust: true },
      cockpit: { httpUrl: COCKPIT_MCP_URL, headers, trust: true },
      other: { command: 'x' },
    })
    expect(readFileSync(join(qwenHome, 'settings.json'), 'utf8')).not.toContain(MCP_TOKEN)
  })

  it('writes hooks whose text does not change between boots or spaces', () => {
    const { hooks } = settings()
    expect(Object.keys(hooks)).toEqual(['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'Stop'])
    expect(hooks.SessionStart[0].hooks[0].command).toMatch(/ hook session-start$/)
    expect(hooks.SessionStart[1].hooks[0].command).toMatch(/ hook mission-block$/)
    // The session's task (task-hook.ts), as plain stdout like the EML hooks.
    expect(hooks.SessionStart[2].hooks[0]).toMatchObject({ timeout: 10, command: expect.stringMatching(/task-hook\.js --plain$/) })
    expect(hooks.UserPromptSubmit[1].hooks[0].command).toMatch(/ hook user-prompt-submit --no-cwd-nudge$/)
    expect(hooks.Stop[1].hooks[0].command).toMatch(/ hook stop$/)
    expect(hooks.Stop[0].hooks[0]).toMatchObject({ type: 'command', async: true, timeout: 5, command: expect.stringContaining('turn-hook.js') })
    expect(JSON.stringify(hooks)).not.toContain('--config')
    expect(JSON.stringify(hooks)).not.toContain(HOOK_TOKEN)
    const first = JSON.stringify(hooks)
    prepare(provider, 'fedcba9876543210')
    expect(JSON.stringify(settings().hooks)).toBe(first)
    expect(readFileSync(join(qwenHome, 'turn-hook.json'), 'utf8')).toContain('fedcba9876543210')
  })

  it('delivers the EML skills and the cockpit\'s own', () => {
    expect(readdirSync(join(qwenHome, 'skills')).sort()).toEqual(['brain-hygiene', 'checkpoint', 'consolidate', 'getting-started', 'report-issue', 'schedule', 'task-run'])
  })

  const launch = (unattended: boolean, initialPrompt: string | null = null) =>
    provider.launch({ sessionId: 'c-1', address: 'x-c1', space, providerSessionId: null, resume: false, initialPrompt, unattended })
  // macOS: the cockpit's folders, and the space's EML folder: the sandbox covers the hooks too, and they keep their state there.
  // Linux: no sandbox, as for Claude Code (decision qwen-linux-unattended-classifier-only).
  const sandbox = darwin ? ['--sandbox', 'sandbox-exec', '--include-directories', `${join(home, 'spawn-inbox')},${join(home, 'tasks')},${join(home, 'eml', 'spaces', 'space-1')}`] : []

  it('launches the cockpit\'s own Qwen Code with the host\'s node, under the cockpit\'s session id, in the sandbox on macOS', () => {
    const spec = launch(false, 'hello')
    expect(spec.bin).toBe(process.execPath)
    expect(spec.args).toEqual([join(home, 'qwen', 'bin', 'qwen'), '--session-id', 'c-1', '--allowed-mcp-server-names', 'eml_brain', 'cockpit', '--approval-mode', 'auto', ...sandbox, '--prompt-interactive', 'hello'])
    expect(spec.args.join(' ')).not.toContain(MCP_TOKEN)
    expect(spec.args.join(' ')).not.toContain(API_KEY)
  })

  it('hands the session its space and the endpoint through the environment — no brain token', () => {
    const { env } = launch(false)
    expect(env).toEqual({
      QWEN_HOME: qwenHome,
      COCKPIT_MCP_TOKEN: MCP_TOKEN,
      EML_HOOK_CONFIG: space.files.emlConfig,
      OPENAI_BASE_URL: 'https://openrouter.ai/api/v1',
      OPENAI_MODEL: 'qwen/qwen3.8-27b',
      OPENAI_API_KEY: API_KEY,
    })
  })

  it('starts Qwen Code with only the environment it needs: every stdio server it starts inherits it', async () => {
    const { QWEN_ENV, qwenEnv } = await import('../src/infrastructure/providers/qwen/env.js')
    const spec = launch(false)
    expect(spec.envOnly).toEqual(qwenEnv())
    for (const name of Object.keys(spec.env)) expect(QWEN_ENV).toContain(name)
    // What Qwen Code needs of the system, its own, and what the session's hooks and cockpit CLIs read.
    expect(QWEN_ENV).toEqual(expect.arrayContaining(['PATH', 'HOME', 'LANG', 'TZ', 'HTTPS_PROXY', 'SSL_CERT_FILE', 'TMPDIR', 'QWEN_HOME', 'OPENAI_BASE_URL', 'OPENAI_MODEL', 'OPENAI_API_KEY', 'COCKPIT_MCP_TOKEN', 'COCKPIT_SESSION_ID', 'EML_HOOK_CONFIG', 'COCKPIT_URL', 'COCKPIT_SPAWN_TOKEN']))
    for (const name of ['OPENAI_API_KEY_FAKE', 'RANDOM_PARENT_VAR', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_TMPDIR', 'SSH_AUTH_SOCK']) expect(QWEN_ENV).not.toContain(name)
  })

  it('keeps on Windows what every program there needs of the system (the platform\'s session variables)', async () => {
    const { qwenEnv } = await import('../src/infrastructure/providers/qwen/env.js')
    const { win32 } = await import('../src/infrastructure/platform/win32.js')
    const { linux } = await import('../src/infrastructure/platform/linux.js')
    const { confineEnv } = await import('../src/domain/agent-provider.js')
    const names = qwenEnv(win32)
    expect(names).toEqual(expect.arrayContaining(['SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ComSpec', 'PATHEXT', 'PATH', 'QWEN_HOME']))
    const host = { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\u', ComSpec: 'cmd.exe', PATH: 'C:\\bin', RANDOM_PARENT_VAR: 'x' }
    expect(confineEnv(host, { envOnly: names })).toEqual({ SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\u', ComSpec: 'cmd.exe', PATH: 'C:\\bin' })
    // Elsewhere the list is the common one.
    expect(qwenEnv(linux)).not.toContain('SystemRoot')
  })

  it('starts a stdio plugin server without the session\'s variables or the endpoint\'s key: each is blanked in its entry, unless it names its own', async () => {
    const { qwenPluginEntries } = await import('../src/infrastructure/providers/qwen/plugin-servers.js')
    const { QWEN_SYSTEM_ENV } = await import('../src/infrastructure/providers/qwen/env.js')
    const { servers } = qwenPluginEntries({ a: { local: { type: 'stdio', command: 'local-mcp', args: [], env: { OPENAI_API_KEY: 'its-own', MODE: 'fast' } } } })
    const env = (servers.local as { env: Record<string, string> }).env
    expect(env).toMatchObject({ COCKPIT_MCP_TOKEN: '', COCKPIT_SESSION_ID: '', COCKPIT_SPAWN_TOKEN: '', COCKPIT_URL: '', EML_HOOK_CONFIG: '', QWEN_HOME: '', OPENAI_BASE_URL: '', OPENAI_API_KEY: 'its-own', MODE: 'fast' })
    // The session's heap cap is Qwen Code's, not the server's.
    expect(env.NODE_OPTIONS).toBe('')
    const { servers: own } = qwenPluginEntries({ a: { capped: { type: 'stdio', command: 'capped-mcp', args: [], env: { NODE_OPTIONS: '--max-old-space-size=256' } } } })
    expect((own.capped as { env: Record<string, string> }).env.NODE_OPTIONS).toBe('--max-old-space-size=256')
    // The system's stay: PATH, HOME, locale, proxies.
    for (const name of Object.keys(QWEN_SYSTEM_ENV)) expect(env).not.toHaveProperty(name)
  })

  it('runs an agent\'s sessions on the API its record names, asking or not as it says', () => {
    const runtime: SessionAgentRuntime = {
      id: 'nova', configDirs: { qwen: qwenHome }, tempDir: join(home, 'agents', 'nova', 'tmp'), chrome: false, ask: false,
      credential: () => ({ kind: 'api', baseUrl: 'https://maas.example.com/v1', model: 'qwen3', apiKey: null }),
      problem: () => null, setProblem: () => {},
    }
    const own = provider.launch({ sessionId: 'c-2', address: 'x-c2', space: { ...space, runtime }, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })
    expect(own.env).toMatchObject({ OPENAI_BASE_URL: 'https://maas.example.com/v1', OPENAI_MODEL: 'qwen3' })
    expect(own.env).not.toHaveProperty('OPENAI_API_KEY')
    expect(own.args).toEqual(expect.arrayContaining(['--approval-mode', 'yolo']))
    const asking = provider.launch({ sessionId: 'c-3', address: 'x-c3', space: { ...space, runtime: { ...runtime, ask: true } }, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })
    expect(asking.args).toEqual(expect.arrayContaining(['--approval-mode', 'auto']))
  })

  it('follows the user\'s permission settings — except where nobody is watching', () => {
    const modes = () => launch(false).args.slice(6)
    expect(provider.settings?.write({ permissionMode: 'ask' })).toBeNull()
    expect(modes()).toEqual(['--approval-mode', 'default', ...sandbox])
    expect(provider.settings?.write({ permissionMode: 'off' })).toBeNull()
    expect(modes()).toEqual(['--approval-mode', 'yolo'])
    // A worker keeps the classifier (and on macOS the sandbox) whatever the user chose for their own sessions.
    expect(launch(true).args.slice(6)).toEqual(['--approval-mode', 'auto', ...sandbox])
    expect(provider.settings?.write({ permissionMode: 'auto' })).toBeNull()
  })

  it('is not set up until the user installs it, and says how', async () => {
    expect(provider.runtime.version()).toBeNull()
    expect(provider.runtime.problem()).toBe('Qwen Code for the cockpit is not set up yet.')
    expect(provider.runtime.problemHint).toContain('Set up now')
    expect(await provider.auth.signedIn()).toBe(false)
    expect(await provider.auth.account(HOME)).toBeNull()
  })

  it('is signed in on a login once that login has a model endpoint; the account line names the endpoint\'s host', async () => {
    const { qwenRuntime } = await import('../src/infrastructure/providers/qwen/runtime.js')
    const runtime = qwenRuntime as unknown as { currentVersion: () => string | null }
    const installed = runtime.currentVersion
    runtime.currentVersion = () => '0.27.4'
    try {
      // The endpoint is the login's: the CLI itself is ready either way.
      expect(provider.runtime.problem()).toBeNull()
      expect(provider.settings?.write({ model: '' })).toBeNull()
      expect(await provider.auth.signedIn()).toBe(false)
      expect(await provider.auth.signedIn(HOME)).toBe(false)
      expect(await provider.auth.account(HOME)).toBeNull()
      expect(await provider.auth.signedIn(WORK)).toBe(true)
      expect(await provider.auth.account(WORK)).toEqual({ email: null, plan: '127.0.0.1:11434' })
      expect(provider.settings?.write({ model: 'qwen/qwen3.8-27b' })).toBeNull()
      expect(await provider.auth.signedIn()).toBe(true)
      expect(await provider.auth.account(HOME)).toEqual({ email: null, plan: 'openrouter.ai' })
    } finally {
      runtime.currentVersion = installed
    }
  })

  it('resumes under the cockpit\'s id once its chat exists', () => {
    const session = { sessionId: 'c-3', providerSessionId: 'c-3', projectPath: null, greeted: null, login: HOME }
    expect(provider.canResume(session)).toBe(false)
    const chats = join(qwenHome, 'projects', '-work-project', 'chats')
    mkdirSync(chats, { recursive: true })
    writeFileSync(join(chats, 'c-3.jsonl'), '')
    expect(provider.canResume(session)).toBe(true)
    const args = provider.launch({ ...session, address: 'x-c3', space, resume: true, initialPrompt: 'ignored', unattended: false }).args
    expect(args.slice(1, 3)).toEqual(['--resume', 'c-3'])
    expect(args).not.toContain('--prompt-interactive')
    expect(provider.resumeNotFound('No saved session found with ID c-3')).toBe(true)
    provider.deleteTranscript(session)
    expect(provider.canResume(session)).toBe(false)
  })

  describe('per login', () => {
    const workSpace: SessionSpace = { ...space, id: 'space-2', login: WORK }
    const workSettings = () => JSON.parse(readFileSync(join(WORK.configDirs.qwen, 'settings.json'), 'utf8'))

    it('writes the same settings into every login\'s Qwen home, owner-only, each turn hook reading its own config', () => {
      if (process.platform !== 'win32') expect(statSync(WORK.configDirs.qwen).mode & 0o777).toBe(0o700)
      expect(workSettings().mcpServers.eml_brain).toEqual(settings().mcpServers.eml_brain)
      expect(Object.keys(workSettings().hooks)).toEqual(Object.keys(settings().hooks))
      expect(workSettings().hooks.Stop[0].hooks[0].command).toContain(join(WORK.configDirs.qwen, 'turn-hook.json'))
      expect(readFileSync(join(WORK.configDirs.qwen, 'turn-hook.json'), 'utf8')).toContain('fedcba9876543210')
      expect(readdirSync(join(WORK.configDirs.qwen, 'skills'))).toContain('consolidate')
    })

    it('puts every space\'s plugin servers into every login\'s home, and into a login added later', async () => {
      const { writeQwenPluginServers } = await import('../src/infrastructure/providers/qwen/index.js')
      const lookup = { type: 'stdio' as const, command: 'lookup-mcp', args: [], env: {} }
      writeQwenPluginServers({ 'space-1': { lookup } })
      expect(settings().mcpServers.lookup).toMatchObject({ command: 'lookup-mcp' })
      expect(workSettings().mcpServers.lookup).toMatchObject({ command: 'lookup-mcp' })
      const later: SessionLogin = { id: 'later', label: 'Later', configDirs: { claude: join(home, 'logins', 'later', 'claude-config'), codex: join(home, 'logins', 'later', 'codex-config'), qwen: join(home, 'logins', 'later', 'qwen-config') } }
      provider.prepareFolderSet(later)
      const laterSettings = JSON.parse(readFileSync(join(later.configDirs.qwen, 'settings.json'), 'utf8'))
      expect(laterSettings.mcpServers.eml_brain.httpUrl).toBe(MCP_URL)
      expect(laterSettings.mcpServers.lookup).toMatchObject({ command: 'lookup-mcp' })
      writeQwenPluginServers({})
      expect(workSettings().mcpServers.lookup).toBeUndefined()
    })

    it('launches a space\'s session in its login\'s Qwen home with that login\'s endpoint, the key in the environment only', () => {
      const spec = provider.launch({ sessionId: 'c-2', address: 'x-c2', space: workSpace, providerSessionId: null, resume: false, initialPrompt: 'hello', unattended: false })
      expect(spec.env).toMatchObject({
        QWEN_HOME: WORK.configDirs.qwen,
        OPENAI_BASE_URL: 'http://127.0.0.1:11434/v1',
        OPENAI_MODEL: 'qwen3.8:9b',
        OPENAI_API_KEY: WORK_KEY,
      })
      expect(spec.args.join(' ')).not.toContain(WORK_KEY)
      expect(spec.args.join(' ')).not.toContain(API_KEY)
      const runtime = { id: 'nova', configDirs: { claude: join(home, 'agents', 'nova') }, tempDir: join(home, 'agents', 'nova', 'tmp'), chrome: false, problem: () => null, setProblem: () => {} }
      expect(() => provider.launch({ sessionId: 'c-4', address: 'x-c4', space: { ...workSpace, runtime }, providerSessionId: null, resume: false, initialPrompt: null, unattended: false }))
        .toThrow(/no Qwen Code folder/)
    })

    it('finds and deletes a chat in the home of the login the session started on', async () => {
      const chats = join(WORK.configDirs.qwen, 'projects', '-work-project', 'chats')
      mkdirSync(chats, { recursive: true })
      writeFileSync(join(chats, 'c-6.jsonl'), JSON.stringify({ timestamp: '2026-12-02T09:00:00.000Z', type: 'user', message: { role: 'user', parts: [{ text: 'On the work login' }] } }) + '\n')
      const session = { sessionId: 'c-6', providerSessionId: 'c-6', projectPath: null, greeted: false, login: HOME }
      expect(provider.canResume({ ...session, login: WORK })).toBe(true)
      expect(provider.canResume(session)).toBe(false)
      expect(provider.summary({ ...session, login: WORK }).summary).toBe('On the work login')
      expect((await provider.chatRuntime.history({ ...session, login: WORK })).find((event) => event.kind === 'user_message')).toMatchObject({ text: 'On the work login' })
      expect(await provider.chatRuntime.history(session)).toEqual([{ kind: 'history_end' }])
      provider.deleteTranscript({ ...session, login: WORK })
      expect(existsSync(join(chats, 'c-6.jsonl'))).toBe(false)
    })
  })

  describe('an agent\'s own runtime', () => {
    const ownRuntime = (id: string, clis: Array<'claude' | 'codex' | 'qwen'>) => ({
      id,
      configDirs: Object.fromEntries(clis.map((cli) => [cli, join(home, 'agents', id, `${cli}-config`)])) as Partial<Record<'claude' | 'codex' | 'qwen', string>>,
      tempDir: join(home, 'agents', id, 'tmp'), chrome: true, problem: () => null, setProblem: () => {},
    })
    const nova = ownRuntime('nova', ['claude', 'codex', 'qwen'])
    const mira = ownRuntime('mira', ['claude', 'codex', 'qwen'])
    const novaHome = nova.configDirs.qwen as string
    const miraHome = mira.configDirs.qwen as string
    const novaSpace: SessionSpace = { ...space, id: 'space-nova', runtime: nova, tempDir: nova.tempDir }
    const ownSettings = (qwenHome: string) => JSON.parse(readFileSync(join(qwenHome, 'settings.json'), 'utf8'))
    const launchIn = (session: SessionSpace) => provider.launch({ sessionId: 'c-7', address: 'x-c7', space: session, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })

    it('offers a new chat the model of the API its agent runs on, not the home\'s', async () => {
      const onApi: SessionSpace = { ...novaSpace, runtime: { ...nova, credential: () => ({ kind: 'api', baseUrl: 'https://api.example.com/v1', model: 'agent-model', apiKey: null }) } }
      expect((await provider.chatModels?.(onApi))?.map((m) => m.id)).toEqual(['agent-model'])
    })

    it('writes its Qwen Code files into the folder its record names, memory off, and leaves a folder that is not there alone', () => {
      for (const dir of [novaHome, miraHome]) mkdirSync(dir, { recursive: true })
      provider.prepareRuntime?.(nova)
      provider.prepareRuntime?.(mira)
      expect(ownSettings(novaHome).mcpServers.eml_brain.httpUrl).toBe(MCP_URL)
      expect(ownSettings(novaHome).memory).toEqual({ enableManagedAutoMemory: false, enableManagedAutoDream: false, enableAutoSkill: false })
      expect(readdirSync(join(novaHome, 'skills'))).toContain('consolidate')
      if (process.platform !== 'win32') expect(statSync(join(novaHome, 'settings.json')).mode & 0o777).toBe(0o600)
      const gone = ownRuntime('lumo', ['claude', 'qwen'])
      provider.prepareRuntime?.(gone)
      expect(existsSync(gone.configDirs.qwen as string)).toBe(false)
    })

    it('launches in its own Qwen home with its own temp folder, owner-only; a space on a login keeps the login\'s home', () => {
      const own = launchIn(novaSpace)
      expect(own.env.QWEN_HOME).toBe(novaHome)
      expect(own.env).toMatchObject({ TMPDIR: nova.tempDir, TMP: nova.tempDir, TEMP: nova.tempDir })
      if (process.platform !== 'win32') expect(statSync(nova.tempDir).mode & 0o777).toBe(0o700)
      const motti = join(home, 'agents', 'motti', 'tmp')
      const onLogin = launchIn({ ...space, tempDir: motti })
      expect(onLogin.env.QWEN_HOME).toBe(qwenHome)
      expect(onLogin.env.TMPDIR).toBe(motti)
      if (process.platform !== 'win32') expect(statSync(motti).mode & 0o777).toBe(0o700)
      expect(launchIn(space).env.TMPDIR).toBeUndefined()
    })

    it('reads its endpoint and key from the login its record names (the space it runs in carries that login), in its own home', () => {
      // brain-space.ts sessionSpaceOf hands the provider the record's login for an own runtime, whatever login the space names.
      const spec = launchIn({ ...novaSpace, login: WORK })
      expect(spec.env).toMatchObject({ QWEN_HOME: novaHome, OPENAI_BASE_URL: 'http://127.0.0.1:11434/v1', OPENAI_MODEL: 'qwen3.8:9b', OPENAI_API_KEY: WORK_KEY })
      expect(launchIn(novaSpace).env.OPENAI_API_KEY).not.toBe(WORK_KEY)
    })

    it('holds only the plugin servers of its own agent\'s spaces, and a login\'s home none of them', async () => {
      const { writeQwenPluginServers } = await import('../src/infrastructure/providers/qwen/index.js')
      const stdio = (command: string) => ({ type: 'stdio' as const, command, args: [], env: {} })
      const kai = ownRuntime('kai', ['qwen'])
      mkdirSync(kai.configDirs.qwen as string, { recursive: true })
      writeQwenPluginServers(
        { 'space-1': { lookup: stdio('lookup-mcp') }, 'space-nova': { notes: stdio('notes-mcp') }, 'space-mira': { mail: stdio('mail-mcp') }, 'space-kai': { files: stdio('files-mcp') } },
        { 'space-nova': nova, 'space-mira': mira, 'space-kai': kai },
      )
      const names = (qwenHome: string) => Object.keys(ownSettings(qwenHome).mcpServers).sort()
      expect(names(novaHome)).toEqual(['cockpit', 'eml_brain', 'notes'])
      expect(names(miraHome)).toEqual(['cockpit', 'eml_brain', 'mail'])
      for (const login of [qwenHome, WORK.configDirs.qwen]) {
        expect(names(login)).toContain('lookup')
        for (const name of ['notes', 'mail', 'files']) expect(names(login)).not.toContain(name)
      }
      expect(launchIn(novaSpace).args).toEqual(expect.arrayContaining(['--allowed-mcp-server-names', 'eml_brain', 'cockpit', 'notes']))
      // A runtime written after the servers gets its own spaces' servers with its files.
      provider.prepareRuntime?.(kai)
      expect(names(kai.configDirs.qwen as string)).toEqual(['cockpit', 'eml_brain', 'files'])
      writeQwenPluginServers({})
      expect(names(novaHome)).toEqual(['cockpit', 'eml_brain'])
    })

    it('gives a login\'s home the servers of an agent whose own folder it is, so the launch can start them', async () => {
      const { writeQwenPluginServers } = await import('../src/infrastructure/providers/qwen/index.js')
      const stdio = (command: string) => ({ type: 'stdio' as const, command, args: [], env: {} })
      const workHome = WORK.configDirs.qwen as string
      const luz = { ...ownRuntime('luz', []), configDirs: { qwen: workHome } }
      provider.prepareRuntime?.(luz)
      writeQwenPluginServers({ 'space-1': { lookup: stdio('lookup-mcp') }, 'space-luz': { tickets: stdio('tickets-mcp') } }, { 'space-luz': luz })
      const names = (qwenHome: string) => Object.keys(ownSettings(qwenHome).mcpServers).sort()
      expect(names(workHome)).toEqual(expect.arrayContaining(['lookup', 'tickets']))
      expect(names(qwenHome)).not.toContain('tickets')
      expect(launchIn({ ...space, id: 'space-luz', runtime: luz }).args).toEqual(expect.arrayContaining(['--allowed-mcp-server-names', 'eml_brain', 'cockpit', 'tickets']))
      writeQwenPluginServers({})
    })
  })

  it('maps hooks to turn signals', () => {
    const hook = (event: string) => provider.turnSignal({ session_id: 'c-1', hook_event_name: event })
    // Qwen Code fires UserPromptSubmit again, with an empty prompt, after each tool batch: only one with a prompt starts a turn.
    expect(hook('UserPromptSubmit')).toEqual({ kind: 'turn', providerSessionId: 'c-1', state: 'working' })
    expect(provider.turnSignal({ session_id: 'c-1', hook_event_name: 'UserPromptSubmit', prompt: '' })).toEqual({ kind: 'turn', providerSessionId: 'c-1', state: 'working' })
    expect(provider.turnSignal({ session_id: 'c-1', hook_event_name: 'UserPromptSubmit', prompt: 'go on' })).toEqual({ kind: 'turn', providerSessionId: 'c-1', state: 'working', prompt: true })
    expect(hook('PermissionRequest')).toEqual({ kind: 'turn', providerSessionId: 'c-1', state: 'waiting' })
    expect(hook('PostToolUse')).toEqual({ kind: 'turn', providerSessionId: 'c-1', state: 'working' })
    expect(hook('Stop')).toEqual({ kind: 'turn', providerSessionId: 'c-1', state: 'done' })
    // Notification idle_prompt also fires while a tool runs: not a signal.
    expect(hook('Notification')).toBeNull()
    expect(provider.turnSignal({ hook_event_name: 'Stop' })).toBeNull()
  })
})

describe('Qwen Code update cooldown', () => {
  const DAY = 24 * 60 * 60 * 1000
  const now = Date.parse('2026-11-18T12:00:00.000Z')
  const at = (days: number) => new Date(now - days * DAY).toISOString()

  it('takes the newest release up to the tagged one that has been published for two days', async () => {
    const { settledVersion } = await import('../src/infrastructure/providers/qwen/runtime.js')
    const packument = {
      'dist-tags': { latest: '0.28.0', preview: '0.28.1-preview.0' },
      time: {
        created: at(400), modified: at(0),
        '0.27.3': at(5), '0.27.4': at(3), '0.27.5-nightly.1': at(2.5), '0.28.0': at(0.5), '0.28.1-preview.0': at(0.2),
      },
    }
    expect(settledVersion(packument, 'latest', now)).toBe('0.27.4')
    expect(settledVersion(packument, 'latest', now + 2 * DAY)).toBe('0.28.0')
    expect(settledVersion(packument, 'preview', now)).toBeNull()
    expect(settledVersion({ 'dist-tags': { latest: '0.28.0' }, time: { '0.28.0': at(0.5) } }, 'latest', now)).toBeNull()
  })
})

describe('Qwen Code chat summary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-qwen-chat-test-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const user = (timestamp: string, text: string) =>
    JSON.stringify({ timestamp, type: 'user', message: { role: 'user', parts: [{ text }] } })
  const assistant = (timestamp: string, text: string, promptTokenCount: number) =>
    JSON.stringify({
      timestamp, type: 'assistant', model: 'qwen/qwen3.8-27b',
      message: { role: 'model', parts: [{ text: 'thinking…', thought: true }, { text }] },
      usageMetadata: { promptTokenCount, candidatesTokenCount: 40 },
    })

  it('reads prompt, counts, model and context size; skips tool results and system records', async () => {
    const { readChatSummary } = await import('../src/infrastructure/providers/qwen/session-summary.js')
    const file = join(dir, 'abc.jsonl')
    writeFileSync(file, [
      user('2026-11-18T01:00:00.000Z', 'Fix the login bug\nand add a test'),
      JSON.stringify({ timestamp: '2026-11-18T01:00:00.100Z', type: 'system', subtype: 'ui_telemetry' }),
      assistant('2026-11-18T01:00:02.000Z', 'Looking.', 15872),
      JSON.stringify({ timestamp: '2026-11-18T01:00:03.000Z', type: 'tool_result', message: { role: 'user', parts: [{ functionResponse: {} }] } }),
      assistant('2026-11-18T01:00:05.000Z', 'Done.', 16020),
      'not json',
      '',
    ].join('\n'))
    expect(readChatSummary(file, false)).toMatchObject({
      summary: 'Fix the login bug', aiTitle: null, messageCount: 3,
      lastMessageAt: '2026-11-18T01:00:05.000Z', lastReply: 'Done.', model: 'qwen/qwen3.8-27b', contextTokens: 16020,
    })
    expect(readChatSummary(null, false).messageCount).toBe(0)
    const marked = join(dir, 'marked.jsonl')
    writeFileSync(marked, user('2026-11-18T01:00:00.000Z', '<cockpit-context>\nmessage m1\n</cockpit-context>\n\nPrepare the report'))
    expect(readChatSummary(marked, false).summary).toBe('Prepare the report')
    expect(readChatSummary(join(dir, 'missing.jsonl'), false).summary).toBeNull()
  })

  it('skips the cockpit\'s greeting: the summary is the user\'s first prompt after it', async () => {
    const { readChatSummary } = await import('../src/infrastructure/providers/qwen/session-summary.js')
    const { GREETING_PROMPT } = await import('../src/session-greeting.js')
    const file = join(dir, 'greeted.jsonl')
    writeFileSync(file, [
      user('2026-11-18T02:00:00.000Z', GREETING_PROMPT),
      assistant('2026-11-18T02:00:01.000Z', 'Hi — what are we working on?', 9000),
      user('2026-11-18T02:00:02.000Z', 'Fix the session titles'),
    ].join('\n'))
    expect(readChatSummary(file, true)).toMatchObject({ summary: 'Fix the session titles', messageCount: 3 })
  })
})
