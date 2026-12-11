import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { sessionMessaging, type AgentProvider, type SessionAgentRuntime, type SessionSpace } from '../src/domain/agent-provider.js'
import { fakeOwnRuntime } from './helpers/space-runtime.js'
import { hasTable, removeTables, setTopLevelKey, tableKey, tomlString, upsertTables } from '../src/infrastructure/providers/codex/toml.js'
import { platform } from '../src/infrastructure/platform/index.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-codex-provider-test-'))
process.env.EML_COCKPIT_HOME = home
// The runtime the test space runs on: an agent's own, with a Codex folder of its own; another agent's runtime has its own folder.
const codexHome = join(home, 'agents', 'atlas', 'codex-config')
const MAIN: SessionAgentRuntime = fakeOwnRuntime({ id: 'atlas', configDirs: { codex: codexHome } })
const workHome = join(home, 'agents', 'vega', 'codex-config')
const WORK: SessionAgentRuntime = fakeOwnRuntime({ id: 'vega', configDirs: { codex: workHome } })
const BRAIN_TOKEN = 'eml_testprefix_testsecret'
const HOOK_TOKEN = '0123456789abcdef'
const MCP_TOKEN = 'f'.repeat(64)
const MCP_URL = 'http://127.0.0.1:60001/mcp'
const COCKPIT_MCP_URL = 'http://127.0.0.1:60001/mcp/cockpit'
// Codex's own memories (features.memories) stay off in every session: the brain is the memory.
const MEMORY_OFF = ['--config', 'features.memories=false']

describe('config.toml tables', () => {
  it('replaces managed tables and leaves everything else as Codex wrote it', () => {
    const before = [
      'model = "some-model"',
      '',
      '[mcp_servers.eml_brain]',
      'command = "old"',
      '',
      '[mcp_servers.eml_brain.env]',
      'EML_API_URL = "http://old"',
      '',
      '[tui]',
      'screen_reader_detection_done = true',
      '',
      '[hooks.state."/x/hooks.json:stop:0:0"]',
      'trusted_hash = "sha256:abc"',
      '',
    ].join('\n')
    const after = upsertTables(before, [
      { header: 'mcp_servers.eml_brain', lines: ['command = "node"'] },
      { header: 'mcp_servers.eml_brain.env', lines: ['EML_API_URL = "http://new"'] },
    ])
    expect(after).not.toContain('old')
    expect(after).toContain('model = "some-model"\n')
    expect(after).toContain('[tui]\nscreen_reader_detection_done = true')
    expect(after).toContain('[hooks.state."/x/hooks.json:stop:0:0"]\ntrusted_hash = "sha256:abc"')
    expect(after).toContain('[mcp_servers.eml_brain]\ncommand = "node"\n\n[mcp_servers.eml_brain.env]\nEML_API_URL = "http://new"\n')
    expect(upsertTables(after, [
      { header: 'mcp_servers.eml_brain', lines: ['command = "node"'] },
      { header: 'mcp_servers.eml_brain.env', lines: ['EML_API_URL = "http://new"'] },
    ])).toBe(after)
  })

  it('sets a top-level key above the first table, once', () => {
    expect(setTopLevelKey('', 'check_for_update_on_startup', 'false')).toBe('check_for_update_on_startup = false\n')
    const withTable = setTopLevelKey('model = "m"\n\n[tui]\nx = 1\n', 'check_for_update_on_startup', 'false')
    expect(withTable).toBe('check_for_update_on_startup = false\nmodel = "m"\n\n[tui]\nx = 1\n')
    expect(setTopLevelKey(withTable, 'check_for_update_on_startup', 'false')).toBe(withTable)
    expect(setTopLevelKey('check_for_update_on_startup = true\n[tui]\n', 'check_for_update_on_startup', 'false'))
      .toBe('check_for_update_on_startup = false\n\n[tui]\n')
  })

  it('finds a table however Codex quoted its key', () => {
    const header = `projects.${tomlString('/work/a "b"\\c')}`
    expect(tableKey(header)).toEqual(['projects', '/work/a "b"\\c'])
    expect(tableKey(`projects . '/work/a "b"\\c'`)).toEqual(['projects', '/work/a "b"\\c'])
    expect(tableKey('mcp_servers.eml_brain.env')).toEqual(['mcp_servers', 'eml_brain', 'env'])
    expect(tableKey('projects."unterminated')).toBeNull()
    const literal = `[projects.'/work/a "b"\\c']\ntrust_level = "trusted"\n`
    expect(hasTable(literal, header)).toBe(true)
    expect(hasTable(literal, `projects.${tomlString('/work/other')}`)).toBe(false)
    // Replacing a table Codex wrote with another quoting leaves one table, not two.
    expect(upsertTables(literal, [{ header, lines: ['trust_level = "trusted"'] }]).split('trust_level').length).toBe(2)
  })

  it('removes a table and leaves the rest', () => {
    const text = 'model = "m"\n\n[a]\nx = 1\n\n[b]\ny = 2\n\n[c]\nz = 3\n'
    expect(removeTables(text, ['b'])).toBe('model = "m"\n\n[a]\nx = 1\n\n[c]\nz = 3\n')
    expect(removeTables(text, ['nope'])).toBe(text)
    expect(removeTables('[b]\ny = 2\n', ['b'])).toBe('')
  })

  it('starts an empty file and finds tables by name', () => {
    const text = upsertTables('', [{ header: `projects.${tomlString('/a "b"\\c')}`, lines: ['trust_level = "trusted"'] }])
    expect(text).toBe('[projects."/a \\"b\\"\\\\c"]\ntrust_level = "trusted"\n')
    expect(hasTable(text, 'projects."/a \\"b\\"\\\\c"')).toBe(true)
    expect(hasTable(text, 'projects."/other"')).toBe(false)
  })
})

// The space a session runs in; Codex gets its MCP token through the session env, not a file of its own.
const space: SessionSpace = {
  id: 'space-1', mcpToken: MCP_TOKEN, runtime: MAIN,
  files: {
    mcpConfig: join(home, 'claude-config', 'spaces', 'space-1', 'mcp.json'),
    settings: join(home, 'claude-config', 'spaces', 'space-1', 'settings.json'),
    emlConfig: join(home, 'eml', 'spaces', 'space-1', 'config'),
  },
}

describe('Codex provider', () => {
  let provider: AgentProvider
  const config = () => readFileSync(join(codexHome, 'config.toml'), 'utf8')

  beforeAll(async () => {
    const { createCodexProvider } = await import('../src/infrastructure/providers/codex/index.js')
    provider = createCodexProvider()
    // A config.toml from before brain spaces: the brain token in an env table.
    mkdirSync(codexHome, { recursive: true })
    writeFileSync(join(codexHome, 'config.toml'), `[mcp_servers.eml_brain.env]\nEML_API_URL = "http://old"\nEML_API_TOKEN = "${BRAIN_TOKEN}"\n`)
    provider.prepare({
      hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: HOOK_TOKEN, mcpUrl: MCP_URL, cockpitMcpUrl: COCKPIT_MCP_URL,
      writableDirs: [join(home, 'spawn-inbox'), join(home, 'tasks')],
    }, [MAIN, WORK])
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('turns Codex\'s own update check off, the cockpit updates its copy', () => {
    expect(config().startsWith('check_for_update_on_startup = false\n')).toBe(true)
  })

  it('registers the host\'s brain MCP endpoint over HTTP with pre-approved tools, the space and session as headers from the session env — no token in the file', () => {
    expect(config()).toContain(`[mcp_servers.eml_brain]\nurl = "${MCP_URL}"`)
    expect(config()).toContain('env_http_headers = { "x-cockpit-mcp-token" = "COCKPIT_MCP_TOKEN", "x-eml-session" = "COCKPIT_SESSION_ID" }')
    expect(config()).toContain('default_tools_approval_mode = "approve"')
    expect(config()).not.toContain('[mcp_servers.eml_brain.env]')
    expect(config()).not.toContain('env_vars')
    expect(config()).not.toContain(BRAIN_TOKEN)
  })

  it('registers the cockpit\'s own session tools the same way: the host\'s endpoint for terminal sessions, no token in the file', () => {
    expect(config()).toContain([
      '[mcp_servers.cockpit]',
      `url = "${COCKPIT_MCP_URL}"`,
      'env_http_headers = { "x-cockpit-mcp-token" = "COCKPIT_MCP_TOKEN", "x-eml-session" = "COCKPIT_SESSION_ID" }',
      'default_tools_approval_mode = "approve"',
      '',
    ].join('\n'))
    expect(config()).not.toContain(MCP_TOKEN)
  })

  it('writes hooks whose text does not change between boots or spaces', () => {
    const read = () => readFileSync(join(codexHome, 'hooks.json'), 'utf8')
    const first = read()
    expect(first).not.toContain(HOOK_TOKEN)
    expect(Object.keys(JSON.parse(first).hooks)).toEqual(['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'Stop'])
    // Codex reads plain output starting with "[" as JSON and cuts long context off — both handled in the hook entry.
    expect(JSON.parse(first).hooks.SessionStart[0].hooks[0]).toMatchObject({ additionalContextLimit: 20000 })
    // The mission block, as for Claude: a second SessionStart command; the reminder then drops its cwd guess.
    expect(JSON.parse(first).hooks.SessionStart[1].hooks[0]).toMatchObject({ additionalContextLimit: 20000 })
    expect(JSON.parse(first).hooks.SessionStart[1].hooks[0].command).toMatch(/ '?hook'? '?mission-block'? '?--json'?$/)
    // The EML hooks name no config: they read the space's from the session env (EML_HOOK_CONFIG).
    // (Quoted words: the PowerShell line on Windows.)
    expect(JSON.parse(first).hooks.UserPromptSubmit[1].hooks[0].command).toMatch(/ '?hook'? '?user-prompt-submit'? '?--json'? '?--no-cwd-nudge'?$/)
    // Stop: turn state, then the EML stop hook, which prints JSON itself (no --json).
    expect(JSON.parse(first).hooks.Stop[1].hooks[0].command).toMatch(/ '?hook'? '?stop'?$/)
    expect(first).not.toContain('--config')
    expect(JSON.parse(first).hooks.Stop[0].hooks[0]).toMatchObject({ async: true, command: expect.stringContaining('turn-hook.js') })
    provider.prepare({
      hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: 'fedcba9876543210', mcpUrl: MCP_URL, cockpitMcpUrl: COCKPIT_MCP_URL,
      writableDirs: [join(home, 'spawn-inbox'), join(home, 'tasks')],
    }, [MAIN, WORK])
    expect(read()).toBe(first)
    expect(readFileSync(join(codexHome, 'turn-hook.json'), 'utf8')).toContain('fedcba9876543210')
  })

  it('trusts each of its own hooks with Codex\'s hash, so Codex runs them without asking, and only those', async () => {
    const { codexHookHash, hookEventKey, hooksSourcePath } = await import('../src/infrastructure/providers/codex/hook-trust.js')
    const hooksPath = hooksSourcePath(codexHome)
    const hooks = JSON.parse(readFileSync(join(codexHome, 'hooks.json'), 'utf8')).hooks as Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>
    let count = 0
    for (const [event, groups] of Object.entries(hooks)) {
      groups.forEach((group, i) => group.hooks.forEach((handler, j) => {
        count++
        const hash = codexHookHash(event, undefined, handler)
        expect(hash).toMatch(/^sha256:[0-9a-f]{64}$/)
        expect(config()).toContain(`[hooks.state.${tomlString(`${hooksPath}:${hookEventKey(event)}:${i}:${j}`)}]\ntrusted_hash = "${hash}"\n`)
      }))
    }
    expect(count).toBe(9)
    expect(config().split('[hooks.state.').length - 1).toBe(9)
    // A second boot writes the same file.
    const before = config()
    provider.prepare({
      hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: HOOK_TOKEN, mcpUrl: MCP_URL, cockpitMcpUrl: COCKPIT_MCP_URL,
      writableDirs: [join(home, 'spawn-inbox'), join(home, 'tasks')],
    }, [MAIN, WORK])
    expect(config()).toBe(before)
  })

  it('delivers the EML skills and the cockpit\'s own, and lets the sandbox write where those need to', () => {
    const skills = readdirSync(join(codexHome, 'skills')).sort()
    expect(skills).toEqual(['brain-hygiene', 'checkpoint', 'consolidate', 'getting-started', 'report-issue', 'schedule', 'task-run'])
    expect(config()).toContain(`[sandbox_workspace_write]\nwritable_roots = [${JSON.stringify(join(home, 'spawn-inbox'))}, ${JSON.stringify(join(home, 'tasks'))}]`)
  })

  it('trusts a folder once and keeps a decision that is already there', () => {
    provider.trustProject('/work/project one')
    provider.trustProject('/work/project one')
    expect(config().split('[projects."/work/project one"]').length).toBe(2)
    writeFileSync(join(codexHome, 'config.toml'), `${config()}\n[projects."/work/untrusted"]\ntrust_level = "untrusted"\n`)
    provider.trustProject('/work/untrusted')
    expect(config()).toContain('[projects."/work/untrusted"]\ntrust_level = "untrusted"')
  })

  const launchArgs = (unattended: boolean, initialPrompt: string | null = null) =>
    provider.launch({ sessionId: 'c-1', address: 'x-c1', space, providerSessionId: null, resume: false, initialPrompt, unattended }).args

  it('launches the cockpit\'s own binary in the isolated home, without a daemon, inline, sandboxed with the reviewer', () => {
    const launch = provider.launch({ sessionId: 'c-1', address: 'x-c1', space, providerSessionId: null, resume: false, initialPrompt: 'hello', unattended: false })
    expect(launch.bin).toBe(platform.linksFiles ? join(home, 'codex', 'bin', 'codex') : join(home, 'codex', 'current', 'bin', 'codex.exe'))
    expect(launch.args).toEqual([
      '--no-daemon', '--no-alt-screen', ...MEMORY_OFF, '--ask-for-approval', 'on-request', '--sandbox', 'workspace-write',
      '--config', 'approvals_reviewer="auto_review"', 'hello',
    ])
    expect(launch.env.CODEX_HOME).toBe(codexHome)
    expect(launch.env.PATH.split(delimiter)[0]).toBe(join(home, 'codex', ...(platform.linksFiles ? [] : ['current']), 'bin'))
    expect(launch.args.join(' ')).not.toContain('c-1')
    expect(launch.args.join(' ')).not.toContain(MCP_TOKEN)
  })

  it('hands the session its space through the environment: the MCP token for the host\'s endpoint, the hook config — no brain token', () => {
    const { env } = provider.launch({ sessionId: 'c-1', address: 'x-c1', space, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })
    expect(env.COCKPIT_MCP_TOKEN).toBe(MCP_TOKEN)
    expect(env.EML_HOOK_CONFIG).toBe(space.files.emlConfig)
    expect(env.EML_API_URL).toBeUndefined()
    expect(env.EML_API_TOKEN).toBeUndefined()
  })

  const unattended = ['--no-daemon', '--no-alt-screen', ...MEMORY_OFF, '--ask-for-approval', 'on-request', '--sandbox', 'workspace-write', '--config', 'approvals_reviewer="auto_review"']

  it('runs an agent on an API (Azure OpenAI) with its provider and deployment as overrides, its key only in the environment', () => {
    const runtime: SessionAgentRuntime = { id: 'agent', configDirs: { codex: codexHome }, tempDir: '', chrome: false, problem: () => null, setProblem: () => {}, credential: () => ({ kind: 'api', service: 'azure', baseUrl: 'https://res.openai.azure.com/openai/v1', model: 'my-deploy', apiKey: 'az-key-123' }) }
    const launch = provider.launch({ sessionId: 'c-1', address: 'x-c1', space: { ...space, runtime }, providerSessionId: null, resume: false, initialPrompt: null, unattended: true })
    expect(launch.args.slice(unattended.length)).toEqual([
      '--config', 'model_provider="eml_api"',
      '--config', 'model_providers.eml_api.name="Azure OpenAI"',
      '--config', 'model_providers.eml_api.base_url="https://res.openai.azure.com/openai/v1"',
      '--config', 'model_providers.eml_api.env_key="EML_CODEX_API_KEY"',
      '--config', 'model_providers.eml_api.wire_api="responses"',
      '--config', 'model="my-deploy"',
    ])
    expect(launch.env.EML_CODEX_API_KEY).toBe('az-key-123')
    expect(launch.args.join(' ')).not.toContain('az-key-123')
    // On its sign-in, none of it.
    const own = provider.launch({ sessionId: 'c-1', address: 'x-c1', space: { ...space, runtime: { ...runtime, credential: () => ({ kind: 'own' }) } }, providerSessionId: null, resume: false, initialPrompt: null, unattended: true })
    expect(own.args).toEqual(unattended)
    expect(own.env).not.toHaveProperty('EML_CODEX_API_KEY')
  })

  it('runs an unattended session in the sandbox with the reviewer', () => {
    expect(launchArgs(true)).toEqual(unattended)
  })

  it('follows the user\'s permission settings — except where nobody is watching', () => {
    const sandboxed = ['--no-daemon', '--no-alt-screen', ...MEMORY_OFF, '--ask-for-approval', 'on-request', '--sandbox', 'workspace-write']
    const network = ['--config', 'sandbox_workspace_write.network_access=true']
    expect(provider.settings?.read()).toEqual({ permissionMode: 'auto', sandboxNetwork: false, reasoningEffort: 'default' })

    expect(provider.settings?.write({ permissionMode: 'ask' })).toBeNull()
    expect(launchArgs(false)).toEqual([...sandboxed, '--config', 'approvals_reviewer="user"'])

    expect(provider.settings?.write({ permissionMode: 'auto', sandboxNetwork: true })).toBeNull()
    expect(launchArgs(false)).toEqual([...sandboxed, '--config', 'approvals_reviewer="auto_review"', ...network])

    expect(provider.settings?.write({ permissionMode: 'off' })).toBeNull()
    expect(launchArgs(false)).toEqual(['--no-daemon', '--no-alt-screen', ...MEMORY_OFF, '--dangerously-bypass-approvals-and-sandbox'])
    // A worker keeps the sandbox and the reviewer whatever the user chose for their own sessions.
    expect(launchArgs(true)).toEqual([...unattended, ...network])

    expect(provider.settings?.write({ permissionMode: 'yolo' })).toMatch(/one of auto, ask, off/)
    expect(provider.settings?.write({ sandboxNetwork: 'yes' })).toMatch(/true or false/)
    expect(provider.settings?.write({ somethingElse: true })).toMatch(/unknown setting/)
    expect(provider.settings?.write({ permissionMode: 'auto', sandboxNetwork: false })).toBeNull()
  })

  it('is not set up until the user installs it, and says how', () => {
    expect(provider.runtime.version()).toBeNull()
    expect(provider.runtime.problem()).toBe('Codex for the cockpit is not set up yet.')
    expect(provider.runtime.problemHint).toContain('Set up now')
    expect(provider.runtime.state()).toMatchObject({ channel: 'latest', current: null, autoUpdate: true })
  })

  it('resumes by the id Codex assigned, once its rollout exists', () => {
    const session = { sessionId: 'c-3', providerSessionId: '01a1-codex-id', projectPath: null, greeted: null, runtime: MAIN }
    expect(provider.canResume({ ...session, providerSessionId: null })).toBe(false)
    expect(provider.canResume(session)).toBe(false)
    mkdirSync(join(codexHome, 'sessions', '2026', '10', '12'), { recursive: true })
    writeFileSync(join(codexHome, 'sessions', '2026', '10', '12', 'rollout-2026-10-12T12-00-00-01a1-codex-id.jsonl'), '')
    expect(provider.canResume(session)).toBe(true)
    expect(provider.launch({ ...session, address: 'x-c1', space, resume: true, initialPrompt: null, unattended: false }).args.slice(0, 2)).toEqual(['resume', '01a1-codex-id'])
    provider.deleteTranscript(session)
    expect(provider.canResume(session)).toBe(false)
  })

  it('maps hooks to turn signals under the id Codex reports', () => {
    const hook = (event: string) => provider.turnSignal({ session_id: 'their-id', hook_event_name: event })
    // The user's prompt starts a new turn; a tool that ran does not.
    expect(hook('UserPromptSubmit')).toEqual({ kind: 'turn', providerSessionId: 'their-id', state: 'working', prompt: true })
    // The reviewer answers first — waiting only once it had its time. Not in ask mode.
    expect(hook('PermissionRequest')).toEqual({ kind: 'turn', providerSessionId: 'their-id', state: 'waiting', settleMs: 12000 })
    provider.settings?.write({ permissionMode: 'ask' })
    expect(hook('PermissionRequest')).toEqual({ kind: 'turn', providerSessionId: 'their-id', state: 'waiting' })
    provider.settings?.write({ permissionMode: 'auto' })
    expect(hook('PostToolUse')).toEqual({ kind: 'turn', providerSessionId: 'their-id', state: 'working' })
    expect(hook('Stop')).toEqual({ kind: 'turn', providerSessionId: 'their-id', state: 'done' })
    expect(hook('SessionStart')).toBeNull()
  })

  it('runs in the chat, with the cockpit\'s tools from the host, a chat runtime and messages; no tool limits', () => {
    expect(provider.capabilities).toEqual({
      chat: { supported: true },
      endTurnTool: { supported: true },
      messaging: { supported: true },
      terminalTools: { supported: true },
      toolLimits: { supported: false, reason: 'Codex sessions cannot be limited to some tools: a worker with tool limits needs Claude Code.' },
    })
    expect(provider.chatRuntime.workerMode).toBe('auto')
  })

  it('ignores an old chat view switch: the setting is gone, a stored key changes nothing', () => {
    writeFileSync(join(home, 'agents.json'), JSON.stringify({ codexChatView: false }))
    try {
      expect(provider.capabilities.chat).toEqual({ supported: true })
      expect(provider.settings?.read()).not.toHaveProperty('chatView')
      expect(provider.settings?.write({ chatView: true })).toMatch(/unknown setting/)
    } finally {
      writeFileSync(join(home, 'agents.json'), JSON.stringify({}))
    }
  })

  it('takes a message per session: one in the chat or not started yet, never one that ran in a terminal', () => {
    const off = { supported: false, reason: 'Codex sessions can send to and list other sessions, but cannot receive a message while they run in a terminal.' }
    expect(sessionMessaging(provider, { runtime: 'sdk' })).toEqual({ supported: true })
    expect(sessionMessaging(provider, undefined)).toEqual({ supported: true })
    // An old terminal session in a mixed ledger keeps the terminal's refusal.
    expect(sessionMessaging(provider, { runtime: 'terminal' })).toEqual(off)
  })

  describe('per runtime', () => {
    const workConfig = () => readFileSync(join(workHome, 'config.toml'), 'utf8')
    const workSpace: SessionSpace = { ...space, id: 'space-2', runtime: WORK }

    it('writes the same config into every Codex home it prepares, owner-only, each trusting its own hooks.json', async () => {
      const { hooksSourcePath } = await import('../src/infrastructure/providers/codex/hook-trust.js')
      for (const dir of [codexHome, workHome]) {
        if (process.platform !== 'win32') expect(statSync(dir).mode & 0o777).toBe(0o700)
        expect(Object.keys(JSON.parse(readFileSync(join(dir, 'hooks.json'), 'utf8')).hooks)).toEqual(['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'Stop'])
        expect(readFileSync(join(dir, 'turn-hook.json'), 'utf8')).toContain(HOOK_TOKEN)
        expect(readdirSync(join(dir, 'skills'))).toContain('consolidate')
      }
      expect(workConfig()).toContain(`[mcp_servers.eml_brain]\nurl = "${MCP_URL}"`)
      expect(workConfig()).toContain(`[hooks.state.${tomlString(`${hooksSourcePath(workHome)}:stop:0:0`)}]`)
      expect(workConfig()).not.toContain(hooksSourcePath(codexHome))
      // The turn hook of each home reads that home's config file.
      expect(readFileSync(join(workHome, 'hooks.json'), 'utf8')).toContain(JSON.stringify(join(workHome, 'turn-hook.json')).slice(1, -1))
    })

    it('launches a space\'s session in its runtime\'s Codex home, and refuses a space without a Codex folder of its own', () => {
      expect(provider.launch({ sessionId: 'c-2', address: 'x-c2', space: workSpace, providerSessionId: null, resume: false, initialPrompt: null, unattended: false }).env.CODEX_HOME).toBe(workHome)
      expect(provider.launch({ sessionId: 'c-1', address: 'x-c1', space, providerSessionId: null, resume: false, initialPrompt: null, unattended: false }).env.CODEX_HOME).toBe(codexHome)
      const runtime = { id: 'nova', configDirs: { claude: join(home, 'agents', 'nova') }, tempDir: join(home, 'agents', 'nova', 'tmp'), chrome: false, problem: () => null, setProblem: () => {} }
      expect(() => provider.launch({ sessionId: 'c-4', address: 'x-c4', space: { ...workSpace, runtime }, providerSessionId: null, resume: false, initialPrompt: null, unattended: false }))
        .toThrow(/no Codex folder/)
      // A space without a runtime has no folder at all: nothing falls back to another one.
      expect(() => provider.launch({ sessionId: 'c-4', address: 'x-c4', space: { ...workSpace, runtime: null }, providerSessionId: null, resume: false, initialPrompt: null, unattended: false }))
        .toThrow(/no Codex folder/)
    })

    it('trusts a folder in the space\'s runtime only; without a space in every home it prepared', () => {
      provider.trustProject('/work/only-work', workSpace)
      expect(workConfig()).toContain('[projects."/work/only-work"]')
      expect(config()).not.toContain('[projects."/work/only-work"]')
      provider.trustProject('/work/everywhere')
      expect(workConfig()).toContain('[projects."/work/everywhere"]')
      expect(config()).toContain('[projects."/work/everywhere"]')
    })

    it('no session reads a transcript from a folder its record does not name', () => {
      const day = join(workHome, 'sessions', '2026', '12', '02')
      mkdirSync(day, { recursive: true })
      const file = join(day, 'rollout-2026-12-02T09-00-00-work-thread.jsonl')
      writeFileSync(file, JSON.stringify({ timestamp: '2026-12-02T09:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'In the work folder' }] } }) + '\n')
      const session = { sessionId: 'c-5', providerSessionId: 'work-thread', projectPath: null, greeted: false, runtime: WORK }
      expect(provider.canResume(session)).toBe(true)
      expect(provider.summary(session).summary).toBe('In the work folder')
      // Without a runtime nothing is read, and another runtime's folder is not where it is.
      for (const runtime of [null, MAIN]) {
        expect(provider.canResume({ ...session, runtime })).toBe(false)
        expect(provider.summary({ ...session, runtime })).toMatchObject({ summary: null, messageCount: 0, lastMessageAt: null })
        provider.deleteTranscript({ ...session, runtime })
        expect(existsSync(file)).toBe(true)
      }
      provider.deleteTranscript(session)
      expect(existsSync(file)).toBe(false)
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
    const novaHome = nova.configDirs.codex as string
    const miraHome = mira.configDirs.codex as string
    const novaSpace: SessionSpace = { ...space, id: 'space-nova', runtime: nova, tempDir: nova.tempDir }
    const ownConfig = (codexHome: string) => readFileSync(join(codexHome, 'config.toml'), 'utf8')
    const launch = (session: SessionSpace) => provider.launch({ sessionId: 'c-7', address: 'x-c7', space: session, providerSessionId: null, resume: false, initialPrompt: null, unattended: false })

    it('follows its agent\'s "Ask before risky actions": auto when on, no sandbox when off; a worker always auto', () => {
      const args = (ask: boolean, unattended = false) => provider.launch({ sessionId: 'c-8', address: 'x-c8', space: { ...novaSpace, runtime: { ...nova, ask } }, providerSessionId: null, resume: false, initialPrompt: null, unattended }).args
      expect(args(true)).toEqual(expect.arrayContaining(['--sandbox', 'workspace-write', '--config', 'approvals_reviewer="auto_review"']))
      expect(args(false)).toContain('--dangerously-bypass-approvals-and-sandbox')
      expect(args(false, true)).not.toContain('--dangerously-bypass-approvals-and-sandbox')
    })

    it('opens the sandbox\'s network by its agent\'s Codex setting, not the cockpit-wide one', () => {
      const network = ['--config', 'sandbox_workspace_write.network_access=true']
      const args = (sandboxNetwork: boolean) => provider.launch({ sessionId: 'c-9', address: 'x-c9', space: { ...novaSpace, runtime: { ...nova, ask: true, codex: { sandboxNetwork, reasoningEffort: 'default' } } }, providerSessionId: null, resume: false, initialPrompt: null, unattended: false }).args.join(' ')
      expect(provider.settings?.write({ sandboxNetwork: true })).toBeNull()
      try {
        expect(args(false)).not.toContain(network.join(' '))
      } finally {
        provider.settings?.write({ sandboxNetwork: false })
      }
      expect(args(true)).toContain(network.join(' '))
    })

    it('writes its Codex files into the folder its record names, and leaves a folder that is not there alone', () => {
      for (const dir of [novaHome, miraHome]) mkdirSync(dir, { recursive: true })
      provider.prepareRuntime?.(nova)
      provider.prepareRuntime?.(mira)
      expect(ownConfig(novaHome)).toContain(`[mcp_servers.eml_brain]\nurl = "${MCP_URL}"`)
      expect(readFileSync(join(novaHome, 'turn-hook.json'), 'utf8')).toContain(HOOK_TOKEN)
      expect(readdirSync(join(novaHome, 'skills'))).toContain('consolidate')
      if (process.platform !== 'win32') expect(statSync(join(novaHome, 'config.toml')).mode & 0o777).toBe(0o600)
      // Another runtime's Codex home names none of its folders.
      expect(config()).not.toContain(novaHome)

      const gone = ownRuntime('lumo', ['claude', 'codex'])
      provider.prepareRuntime?.(gone)
      provider.trustProject('/work/lumo', { ...space, runtime: { ...gone, problem: () => 'its config folder is missing' } })
      expect(existsSync(gone.configDirs.codex as string)).toBe(false)
    })

    it('launches in its own Codex home with its own temp folder, owner-only; the temp folder is the one the space names', () => {
      const own = launch(novaSpace)
      expect(own.env.CODEX_HOME).toBe(novaHome)
      expect(own.env).toMatchObject({ TMPDIR: nova.tempDir, TMP: nova.tempDir, TEMP: nova.tempDir })
      if (process.platform !== 'win32') expect(statSync(nova.tempDir).mode & 0o777).toBe(0o700)
      // Another space's runtime with the temp folder the space names: its Codex home, that temp folder.
      const motti = join(home, 'agents', 'motti', 'tmp')
      // There already and open to others: it becomes owner-only.
      mkdirSync(motti, { recursive: true })
      chmodSync(motti, 0o755)
      const withTemp = launch({ ...space, tempDir: motti })
      expect(withTemp.env.CODEX_HOME).toBe(codexHome)
      expect(withTemp.env.TMPDIR).toBe(motti)
      if (process.platform !== 'win32') expect(statSync(motti).mode & 0o777).toBe(0o700)
      // A space that names no temp folder keeps the temp its session is given.
      expect(launch(space).env.TMPDIR).toBeUndefined()
    })

    it('holds only the plugin servers of its own agent\'s spaces, and a home no space runs in none of them', async () => {
      const { writeCodexPluginServers } = await import('../src/infrastructure/providers/codex/index.js')
      const { tableLines } = await import('../src/infrastructure/providers/codex/toml.js')
      const stdio = (command: string) => ({ type: 'stdio' as const, command, args: [], env: { API_URL: 'https://example.test' } })
      const kai = ownRuntime('kai', ['codex'])
      mkdirSync(kai.configDirs.codex as string, { recursive: true })
      writeCodexPluginServers(
        { 'space-1': { lookup: stdio('lookup-mcp') }, 'space-nova': { notes: stdio('notes-mcp') }, 'space-mira': { mail: stdio('mail-mcp') }, 'space-kai': { files: stdio('files-mcp') } },
        { 'space-1': MAIN, 'space-nova': nova, 'space-mira': mira, 'space-kai': kai },
      )
      expect(ownConfig(novaHome)).toContain('[mcp_servers.notes]\ncommand = "notes-mcp"')
      expect(ownConfig(miraHome)).toContain('[mcp_servers.mail]\ncommand = "mail-mcp"')
      for (const [text, others] of [[ownConfig(novaHome), ['lookup', 'mail', 'files']], [ownConfig(miraHome), ['lookup', 'notes', 'files']], [config(), ['notes', 'mail', 'files']], [readFileSync(join(workHome, 'config.toml'), 'utf8'), ['notes', 'mail', 'files']]] as const) {
        for (const name of others) expect(text).not.toContain(`[mcp_servers.${name}]`)
      }
      expect(config()).toContain('[mcp_servers.lookup]')
      expect(launch(novaSpace).args).toEqual(expect.arrayContaining(['--config', 'mcp_servers.notes.enabled=true']))
      // Codex hands a stdio server a small env of its own (HOME, LANG, PATH) and its entry's: nothing of the session.
      expect(tableLines(ownConfig(novaHome), 'mcp_servers.notes')?.filter(Boolean)).toEqual(['command = "notes-mcp"', 'args = []', 'env = { "API_URL" = "https://example.test" }', 'enabled = false'])
      // A runtime written after the servers gets its own spaces' servers with its files.
      expect(existsSync(join(kai.configDirs.codex as string, 'config.toml'))).toBe(false)
      provider.prepareRuntime?.(kai)
      expect(ownConfig(kai.configDirs.codex as string)).toContain('[mcp_servers.files]')
      expect(ownConfig(kai.configDirs.codex as string)).not.toContain('[mcp_servers.notes]')
      writeCodexPluginServers({})
      expect(ownConfig(novaHome)).not.toContain('[mcp_servers.notes]')
    })

    it('on one subscription: its folder holds the servers of every space on it, switched off; a session switches on its own only', async () => {
      const { writeCodexPluginServers } = await import('../src/infrastructure/providers/codex/index.js')
      const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
      const stdio = (command: string) => ({ type: 'stdio' as const, command, args: [], env: {} })
      const folder = subscriptionFolders(home).ensureSubscriptionFolder('sub-codex0000001', 'codex')
      const onIt = (id: string) => ({ ...ownRuntime(id, ['codex']), configDirs: { codex: folder } })
      const ada = onIt('ada')
      const bo = onIt('bo')
      provider.prepareRuntime?.(ada)
      writeCodexPluginServers(
        { 'space-ada': { alpha: stdio('alpha-mcp') }, 'space-bo': { beta: stdio('beta-mcp') }, 'space-1': { lookup: stdio('lookup-mcp') } },
        { 'space-ada': ada, 'space-bo': bo, 'space-1': MAIN },
      )
      const text = ownConfig(folder)
      expect(text).toContain('[mcp_servers.alpha]\ncommand = "alpha-mcp"')
      expect(text).toContain('[mcp_servers.beta]\ncommand = "beta-mcp"')
      expect(text).not.toContain('[mcp_servers.lookup]')
      expect(text.split('enabled = false').length - 1).toBe(2)
      const args = launch({ ...space, id: 'space-ada', runtime: ada, tempDir: ada.tempDir }).args.join(' ')
      expect(args).toContain('--config mcp_servers.alpha.enabled=true')
      expect(args).not.toContain('mcp_servers.beta.enabled=true')
      writeCodexPluginServers({})
    })

    it('resumes a chat after its space moved from subscription A to B: the rollout is in the shared sessions folder', async () => {
      const { subscriptionFolders } = await import('../src/infrastructure/subscription-folders.js')
      const folders = subscriptionFolders(home)
      const a = folders.ensureSubscriptionFolder('sub-codexaaaaaaa', 'codex')
      const b = folders.ensureSubscriptionFolder('sub-codexbbbbbbb', 'codex')
      mkdirSync(join(a, 'sessions', '2026', '12', '09'), { recursive: true })
      writeFileSync(join(a, 'sessions', '2026', '12', '09', 'rollout-2026-12-09T10-00-00-thread-moved.jsonl'), '{}\n')
      const session = { sessionId: 'c-moved', providerSessionId: 'thread-moved', projectPath: null, greeted: null, runtime: { ...ownRuntime('ada', ['codex']), configDirs: { codex: b } } }
      expect(provider.canResume(session)).toBe(true)
    })
  })
})

describe('Codex rollout summary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-codex-rollout-test-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const message = (timestamp: string, role: string, text: string) =>
    JSON.stringify({ timestamp, type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] } })

  it('reads prompt, counts, model and context size; skips Codex\'s own context messages', async () => {
    const { readRolloutSummary } = await import('../src/infrastructure/providers/codex/session-summary.js')
    const file = join(dir, 'rollout-2026-10-12T12-00-00-abc.jsonl')
    writeFileSync(file, [
      JSON.stringify({ timestamp: '2026-10-12T04:00:00.000Z', type: 'session_meta', payload: { id: 'abc' } }),
      message('2026-10-12T04:00:01.000Z', 'developer', '<permissions instructions>…'),
      message('2026-10-12T04:00:01.000Z', 'user', '<environment_context>\n  <cwd>/x</cwd>'),
      JSON.stringify({ timestamp: '2026-10-12T04:00:02.000Z', type: 'turn_context', payload: { model: 'some-model' } }),
      message('2026-10-12T04:00:02.000Z', 'user', 'Fix the login bug\nand add a test'),
      JSON.stringify({ timestamp: '2026-10-12T04:00:03.000Z', type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 16557, cached_input_tokens: 11008 } } } }),
      message('2026-10-12T04:00:05.000Z', 'assistant', 'Done.'),
      'not json',
      '',
    ].join('\n'))
    expect(readRolloutSummary(file, false)).toMatchObject({
      summary: 'Fix the login bug', aiTitle: null, messageCount: 2,
      lastMessageAt: '2026-10-12T04:00:05.000Z', lastReply: 'Done.', model: 'some-model', contextTokens: 16557,
    })
    expect(readRolloutSummary(null, false).messageCount).toBe(0)
    expect(readRolloutSummary(join(dir, 'missing.jsonl'), false).summary).toBeNull()
  })

  it('skips the cockpit\'s greeting: the summary is the user\'s first prompt after it', async () => {
    const { readRolloutSummary } = await import('../src/infrastructure/providers/codex/session-summary.js')
    const { GREETING_PROMPT } = await import('../src/session-greeting.js')
    const file = join(dir, 'rollout-2026-10-22T12-00-00-greeted.jsonl')
    writeFileSync(file, [
      message('2026-10-22T04:00:01.000Z', 'user', '<environment_context>\n  <cwd>/x</cwd>'),
      message('2026-10-22T04:00:02.000Z', 'user', GREETING_PROMPT),
      message('2026-10-22T04:00:03.000Z', 'assistant', 'Hi — what are we working on?'),
      message('2026-10-22T04:00:04.000Z', 'user', 'Fix the session titles'),
    ].join('\n'))
    expect(readRolloutSummary(file, true)).toMatchObject({ summary: 'Fix the session titles', messageCount: 3 })
    // A session from before the ledger recorded the greeting: recognised by its text.
    expect(readRolloutSummary(file, null).summary).toBe('Fix the session titles')
  })
})
