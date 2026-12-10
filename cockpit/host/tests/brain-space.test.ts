import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expectOwnerOnly } from './helpers/owner-only.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-brain-space-test-'))
process.env.EML_COCKPIT_HOME = home

const TOKEN = 'eml_testprefix_testsecret'
const HOOK_TOKEN = 'hooktoken0123456789'
const HOOK_URL = 'http://127.0.0.1:4318/api/hook'
const SPACE_ID = 'fe2dcdfb-0000-4bb3-a3b4-d5261f93e165'
const GONE_ID = 'fe2dcdfb-0001-4bb3-a3b4-d5261f93e165'
const KEPT_ID = 'fe2dcdfb-0002-4bb3-a3b4-d5261f93e165'
const MCP_URL = 'http://127.0.0.1:4318/mcp'
const HOOKS_URL = 'http://127.0.0.1:4318/hooks'



import type { AgentProvider } from '../src/domain/agent-provider.js'

describe('brain spaces', () => {
  let mods: {
    writeIsolationFiles: typeof import('../src/infrastructure/providers/claude/isolation.js')['writeIsolationFiles']
    openBrainSpace: typeof import('../src/brain-space.js')['openBrainSpace']
    BrainSpaces: typeof import('../src/brain-space.js')['BrainSpaces']
    launchProblem: typeof import('../src/brain-space.js')['launchProblem']
    refreshSignIns: typeof import('../src/brain-space.js')['refreshSignIns']
    writeCockpitConfig: typeof import('../src/config.js')['writeCockpitConfig']
    readCockpitConfig: typeof import('../src/config.js')['readCockpitConfig']
    shellLine: typeof import('../src/infrastructure/providers/shared.js')['shellLine']
    CONFIG_DIR: string
    EML_HOOK_DIR: string
  }

  beforeAll(async () => {
    const isolation = await import('../src/infrastructure/providers/claude/isolation.js')
    const space = await import('../src/brain-space.js')
    const paths = await import('../src/paths.js')
    const { shellLine } = await import('../src/infrastructure/providers/shared.js')
    const { writeCockpitConfig, readCockpitConfig } = await import('../src/config.js')
    mods = { ...isolation, ...space, shellLine, writeCockpitConfig, readCockpitConfig, CONFIG_DIR: paths.CONFIG_DIR, EML_HOOK_DIR: paths.EML_HOOK_DIR }
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('removes the pre-spaces files that carried the token, and the host\'s hooks from the user settings.json', () => {
    mkdirSync(mods.CONFIG_DIR, { recursive: true })
    mkdirSync(mods.EML_HOOK_DIR, { recursive: true })
    const settings = join(mods.CONFIG_DIR, 'settings.json')
    const legacy = [join(mods.CONFIG_DIR, 'mcp.json'), join(mods.EML_HOOK_DIR, 'config'), join(mods.CONFIG_DIR, 'hook-curl.conf')]
    for (const file of legacy) writeFileSync(file, 'stale')
    // What the host wrote there before spaces: its EML hooks naming the cli.js of the version
    // installed back then (gone after an update) and the removed eml/config, and the turn-state
    // curl hooks — with the token in the URL (≤ 0.17.1) or via hook-curl.conf (0.17.2, 0.17.3).
    const staleCli = join(mods.CONFIG_DIR, '..', 'app', 'versions', '0.17.3', 'node_modules', '@engramprotocol', 'mcp-server', 'dist', 'cli.js')
    const emlCommand = (hook: string) => ({ type: 'command', command: `'/usr/bin/node' '${staleCli}' hook ${hook} --config '${join(mods.EML_HOOK_DIR, 'config')}'`, timeout: 15 })
    const curlOld = { type: 'command', command: "curl -sS -m 3 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:4317/api/hook?k=0123456789abcdef' >/dev/null 2>&1 || true", timeout: 5, async: true }
    const curlNew = { type: 'command', command: `curl -sS -m 3 -K '${join(mods.CONFIG_DIR, 'hook-curl.conf')}' -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:4317/api/hook' >/dev/null 2>&1 || true`, timeout: 5, async: true }
    // What Claude Code wrote itself since: the model, a permission, a hook of its own — one in its
    // own entry, one appended to the host's matcher group (as /hooks does).
    const ownCommand = { type: 'command', command: 'echo done' }
    writeFileSync(settings, JSON.stringify({
      model: 'opus',
      skipDangerousModePermissionPrompt: true,
      permissions: { allow: ['Bash(git status)'] },
      hooks: {
        SessionStart: [{ hooks: [emlCommand('session-start')] }],
        UserPromptSubmit: [{ hooks: [curlOld] }, { hooks: [emlCommand('user-prompt-submit')] }],
        Stop: [{ hooks: [curlNew, ownCommand] }, { matcher: 'x', hooks: [ownCommand] }],
        Notification: [{ hooks: [curlNew] }],
      },
    }), { mode: 0o600 })

    const isolation = mods.writeIsolationFiles(HOOK_URL, HOOK_TOKEN, [mods.CONFIG_DIR])

    // Outside every Claude Code folder: the old home folder stays free for the migration's undo.
    expect(isolation.turnHookConfig).toBe(join(home, 'hooks', 'claude-turn-hook.json'))
    expect(readFileSync(isolation.turnHookConfig, 'utf8')).toContain(HOOK_TOKEN)
    for (const file of legacy) expect(existsSync(file)).toBe(false)
    // The host's commands are gone, Claude Code's own settings and hooks stay, the mode is kept.
    expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual({
      model: 'opus',
      skipDangerousModePermissionPrompt: true,
      permissions: { allow: ['Bash(git status)'] },
      hooks: { Stop: [{ hooks: [ownCommand] }, { matcher: 'x', hooks: [ownCommand] }] },
    })
    expectOwnerOnly(settings)

    // A file holding nothing but the host's own writes goes entirely.
    writeFileSync(settings, JSON.stringify({ skipDangerousModePermissionPrompt: true, hooks: { SessionStart: [{ hooks: [emlCommand('session-start')] }] } }))
    mods.writeIsolationFiles(HOOK_URL, HOOK_TOKEN, [mods.CONFIG_DIR])
    expect(existsSync(settings)).toBe(false)

    // A settings.json Claude Code wrote itself is left untouched, byte for byte — so is one that is not JSON.
    for (const own of [JSON.stringify({ permissions: { allow: ['Bash(git status)'] }, hooks: { Stop: [{ hooks: [ownCommand] }] } }), 'null', '{ not json']) {
      writeFileSync(settings, own)
      mods.writeIsolationFiles(HOOK_URL, HOOK_TOKEN, [mods.CONFIG_DIR])
      expect(readFileSync(settings, 'utf8')).toBe(own)
    }
  })

  it('gives a space its own session files, owner-only, naming the host with the space\'s MCP token and never the brain token', () => {
    const isolation = mods.writeIsolationFiles(HOOK_URL, HOOK_TOKEN, [])
    const space = mods.openBrainSpace({
      id: SPACE_ID, name: 'Main', agent: 'atlas', main: true, url: 'http://127.0.0.1:60000', token: TOKEN,
      turnHookConfig: isolation.turnHookConfig, mcpUrl: MCP_URL, hooksUrl: HOOKS_URL,
    })
    expect(space.agent).toBe('atlas')

    expect(space.files.mcpConfig).toBe(join(home, 'hooks', 'spaces', SPACE_ID, 'mcp.json'))
    expect(space.files.settings).toBe(join(home, 'hooks', 'spaces', SPACE_ID, 'settings.json'))
    expect(space.files.emlConfig).toBe(join(mods.EML_HOOK_DIR, 'spaces', SPACE_ID, 'config'))
    for (const file of Object.values(space.files)) expectOwnerOnly(file)

    // The brain MCP: the host's endpoint with the space's MCP token; the brain token stays in the host.
    const mcpRaw = readFileSync(space.files.mcpConfig, 'utf8')
    expect(mcpRaw).not.toContain(TOKEN)
    expect(JSON.parse(mcpRaw).mcpServers.eml_brain).toEqual({
      type: 'http',
      url: MCP_URL,
      headers: { 'x-cockpit-mcp-token': space.mcpToken, 'x-eml-session': '${COCKPIT_SESSION_ID}' },
    })
    expect(space.mcpToken).toMatch(/^[0-9a-f]{64}$/)

    const settings = readFileSync(space.files.settings, 'utf8')
    expect(settings).not.toContain(TOKEN)
    expect(settings).not.toContain(HOOK_TOKEN)
    // The EML hooks read this space's config, the turn-state hooks the shared turn-hook config.
    // A path as a hook names it: bare in Claude Code's exec form (Windows), shell-quoted elsewhere.
    const quoted = (file: string) => (process.platform === 'win32' ? file : mods.shellLine({ program: file, args: [] }))
    const line = (hook: { command: string; args?: string[] }) => [hook.command, ...(hook.args ?? [])].join(' ')
    const hooks = JSON.parse(settings).hooks
    expect(line(hooks.SessionStart[0].hooks[0])).toContain(`--config ${quoted(space.files.emlConfig)}`)
    expect(line(hooks.Stop[0].hooks[0])).toContain(quoted(isolation.turnHookConfig))
    // The project block: a second SessionStart command for every source (no matcher);
    // the reminder then drops its working-directory guess.
    expect(hooks.SessionStart).toHaveLength(3)
    expect(hooks.SessionStart[1].matcher).toBeUndefined()
    expect(line(hooks.SessionStart[1].hooks[0])).toContain(`hook mission-block --config ${quoted(space.files.emlConfig)}`)
    // The task system's hook (task-hook.ts): the host decides per space, so every space names it.
    expect(line(hooks.SessionStart[2].hooks[0])).toContain('task-hook.js')
    expect(hooks.UserPromptSubmit).toHaveLength(2)
    // SendMessage asks the host first, and waits for the answer (send-message-hook.ts).
    expect(hooks.PreToolUse).toHaveLength(1)
    expect(hooks.PreToolUse[0].matcher).toBe('SendMessage')
    expect(line(hooks.PreToolUse[0].hooks[0])).toContain('send-message-hook.js')
    expect(hooks.PreToolUse[0].hooks[0].async).toBeUndefined()
    expect(line(hooks.UserPromptSubmit[1].hooks[0])).toMatch(/user-prompt-submit .*--no-cwd-nudge$/)

    // The EML hooks talk to the host's hook routes with the space's MCP token (brain-mcp.ts HOOKS_PATH).
    const emlConfig = readFileSync(space.files.emlConfig, 'utf8')
    expect(emlConfig).toContain(`EML_URL=${HOOKS_URL}\n`)
    expect(emlConfig).toContain(`EML_API_TOKEN=${space.mcpToken}\n`)
    expect(emlConfig).not.toContain(TOKEN)
  })

  it('resolves a space by id and falls back to main', () => {
    const isolation = mods.writeIsolationFiles(HOOK_URL, HOOK_TOKEN, [])
    const open = (id: string, name: string) => mods.openBrainSpace({
      id, name, agent: null, main: true, url: 'http://127.0.0.1:60000', token: TOKEN,
      turnHookConfig: isolation.turnHookConfig, mcpUrl: MCP_URL, hooksUrl: HOOKS_URL,
    })
    const main = open(SPACE_ID, 'Main')
    const spaces = new mods.BrainSpaces(main)

    expect(spaces.list().map((s) => s.name)).toEqual(['Main'])
    expect(spaces.get(SPACE_ID)).toBe(main)
    expect(spaces.resolve(SPACE_ID)).toBe(main)
    expect(spaces.resolve(undefined)).toBe(main)
    expect(spaces.resolve('no-such-space')).toBe(main)
  })

  it('writes nothing into the home\'s old Claude folder: the turn-hook config and an unbound space\'s files live in hooks/', () => {
    rmSync(mods.CONFIG_DIR, { recursive: true, force: true })
    const isolation = mods.writeIsolationFiles(HOOK_URL, HOOK_TOKEN, [])
    mods.openBrainSpace({
      id: KEPT_ID, name: 'Kept', agent: null, main: false, url: 'http://127.0.0.1:60000', token: TOKEN,
      turnHookConfig: isolation.turnHookConfig, mcpUrl: MCP_URL, hooksUrl: HOOKS_URL,
    })
    expect(existsSync(isolation.turnHookConfig)).toBe(true)
    expect(existsSync(join(home, 'hooks', 'spaces', KEPT_ID, 'mcp.json'))).toBe(true)
    // The migration's undo renames an account folder back into it: it must stay free.
    expect(existsSync(mods.CONFIG_DIR)).toBe(false)
  })

  it('an unbound space starts nothing and says why: no folders, no login, no fallback', async () => {
    const { sessionSpaceOf, spaceView } = await import('../src/brain-space.js')
    const isolation = mods.writeIsolationFiles(HOOK_URL, HOOK_TOKEN, [])
    const open = (upgrade: { reason: string; report: string | null } | null) => mods.openBrainSpace({
      id: SPACE_ID, name: 'Main', agent: null, upgrade, main: true, url: 'http://127.0.0.1:60000', token: TOKEN,
      turnHookConfig: isolation.turnHookConfig, mcpUrl: MCP_URL, hooksUrl: HOOKS_URL,
    })
    const unbound = open(null)
    expect(unbound.runtime.kind).toBe('unbound')
    expect(unbound.runtime.configDirs).toEqual({})
    for (const cli of ['claude', 'codex', 'qwen'] as const) {
      expect(mods.launchProblem(unbound, cli)).toBe('Bind an agent with its own runtime in Settings › Spaces.')
    }
    // A session gets no runtime, so no provider finds a folder for it.
    expect(sessionSpaceOf(unbound).runtime).toBeNull()
    expect(sessionSpaceOf(unbound)).not.toHaveProperty('login')
    expect(spaceView(unbound)).toMatchObject({ problem: 'Bind an agent with its own runtime in Settings › Spaces.' })
    expect(spaceView(unbound)).not.toHaveProperty('login')
    expect(spaceView(unbound)).not.toHaveProperty('ownRuntime')
    // The agent upgrade's reason, when it left the space unbound.
    const upgraded = open({ reason: 'The agent upgrade could not bind this space: its brain is locked.', report: null })
    expect(mods.launchProblem(upgraded, 'claude')).toBe('The agent upgrade could not bind this space: its brain is locked.')
    expect(spaceView(upgraded).problem).toBe('The agent upgrade could not bind this space: its brain is locked.')
    // A failed migration's reason, when the boot gives one; the agent upgrade's wins.
    const failed = mods.openBrainSpace({
      id: SPACE_ID, name: 'Main', agent: 'juno', main: true, url: 'http://127.0.0.1:60000', token: TOKEN, unboundReason: 'The move failed.',
      turnHookConfig: isolation.turnHookConfig, mcpUrl: MCP_URL, hooksUrl: HOOKS_URL,
    })
    expect(mods.launchProblem(failed, 'claude')).toBe('The move failed.')
    expect(spaceView(failed).problem).toBe('The move failed.')
  })

  it('lets a pane start a session only in the space the ledger keeps it in, and names where it moved', () => {
    const isolation = mods.writeIsolationFiles(HOOK_URL, HOOK_TOKEN, [])
    const open = (id: string, name: string, main: boolean) => mods.openBrainSpace({
      id, name, agent: null, main, url: 'http://127.0.0.1:60000', token: TOKEN,
      turnHookConfig: isolation.turnHookConfig, mcpUrl: MCP_URL, hooksUrl: HOOKS_URL,
    })
    const main = open(SPACE_ID, 'Main', true)
    const team = open(KEPT_ID, 'Team', false)
    const spaces = new mods.BrainSpaces(main)
    spaces.add(team)

    // a new session, and one in the pane's own space
    expect(spaces.movedAway(undefined, team)).toBeNull()
    expect(spaces.movedAway(KEPT_ID, team)).toBeNull()
    expect(spaces.movedAway(null, main)).toBeNull()
    // moved since the pane's desk was saved: into the team space, and back to main
    expect(spaces.movedAway(KEPT_ID, main)).toBe('This session moved to Team. Open it there.')
    expect(spaces.movedAway(null, team)).toBe('This session moved to Main. Open it there.')
    expect(spaces.movedAway(GONE_ID, team)).toBe('This session belongs to a brain space this cockpit no longer has.')
  })

  it('v0.21: a removed space leaves the registry, the config, and takes its session files and local state with it', async () => {
    const isolation = mods.writeIsolationFiles(HOOK_URL, HOOK_TOKEN, [])
    const open = (id: string, name: string, main: boolean, token: string) => mods.openBrainSpace({
      id, name, agent: 'atlas', main, shared: !main, url: 'http://127.0.0.1:60000', token,
      turnHookConfig: isolation.turnHookConfig, mcpUrl: MCP_URL, hooksUrl: HOOKS_URL,
    })
    const main = open(SPACE_ID, 'Main', true, TOKEN)
    const gone = open(GONE_ID, 'Gone', false, 'eml_gone')
    const kept = open(KEPT_ID, 'Kept', false, 'eml_kept')
    await mods.writeCockpitConfig({ token: TOKEN, agent: 'atlas', spaces: [{ token: 'eml_gone', name: 'Gone', agent: 'atlas' }, { token: 'eml_kept', name: 'Kept', agent: 'atlas' }] })
    const spaces = new mods.BrainSpaces(main)
    spaces.add(gone)
    spaces.add(kept)
    gone.registry.ensureBrain('p1', 'Project')
    const stateDir = join(home, 'spaces', GONE_ID)
    expect(existsSync(stateDir)).toBe(true)

    await spaces.remove(gone)

    expect(spaces.list().map((s) => s.name)).toEqual(['Main', 'Kept'])
    expect((await mods.readCockpitConfig())?.spaces).toEqual([{ token: 'eml_kept', name: 'Kept', agent: 'atlas' }])
    expect(existsSync(join(home, 'hooks', 'spaces', GONE_ID))).toBe(false)
    expect(existsSync(join(mods.EML_HOOK_DIR, 'spaces', GONE_ID))).toBe(false)
    expect(existsSync(stateDir)).toBe(false)
    for (const file of Object.values(kept.files)) expect(existsSync(file)).toBe(true)
    await expect(spaces.remove(main)).rejects.toThrow('the main space is not removed')
  })

  it('runs the space in the subscription\'s folder after a switch, moves no chat, and keeps the selection on disk', async () => {
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { writeAgentRuntime } = await import('../src/infrastructure/agent-records.js')
    const { subscriptionStore } = await import('../src/infrastructure/subscription-store.js')
    const { hostSpaceUse } = await import('../src/space-use-host.js')
    const browser = subscriptionStore.add({ cli: 'claude', kind: 'signin', name: 'Work', who: null, label: null }, {})
    const record = newAgentRecord({ agentId: 'atlas', folder: join(home, 'agents', 'atlas'), skills: 'all' })
    const accountFolder = join(home, 'subscriptions', browser.id, 'claude-config')
    writeAgentRuntime(record)
    const oldFolder = record.harnesses.claude!.configDir
    const chat = join('projects', 'example', 'chat.jsonl')
    mkdirSync(join(oldFolder, 'projects', 'example'), { recursive: true })
    writeFileSync(join(oldFolder, chat), '{}')
    await mods.writeCockpitConfig({ token: TOKEN, agent: 'atlas' })
    const hook = mods.writeIsolationFiles(HOOK_URL, HOOK_TOKEN, [])
    const space = mods.openBrainSpace({
      id: SPACE_ID, name: 'Main', agent: 'atlas', ownRuntime: true, main: true,
      url: 'http://127.0.0.1:60000', token: TOKEN,
      turnHookConfig: hook.turnHookConfig, mcpUrl: MCP_URL, hooksUrl: HOOKS_URL,
    })
    const spaces = new mods.BrainSpaces(space)
    const use = { claude: browser.id, codex: null, qwen: null }

    // What Claude Code says of the agent's folder for Work.
    let signedIn = true
    const claude = { id: 'claude', label: 'Claude Code', auth: { signedIn: async () => signedIn, account: async () => null, invalidate: () => {} } } as unknown as AgentProvider
    const providers = { get: (id: string) => (id === 'claude' ? claude : undefined) }
    const spaceUse = hostSpaceUse({
      spaces: () => spaces,
      store: subscriptionStore,
      providers,
      ledger: { list: () => [{ sessionId: 'chat', provider: 'claude', providerSessionId: null }] },
      running: () => false,
      plugins: async () => ({ mcpServers: {}, outsideOn: [], projectOn: [], projectOff: [], problems: [] }),
      log: () => {},
    })

    // While it switches, nothing starts in it: a pane, a chat, a worker or a task run is told why.
    const during: Array<string | null> = []
    spaces.onRebind((s) => { during.push(mods.launchProblem(s, 'claude')) })

    await spaceUse.choose(space.id, use)
    expect(during).toEqual(['This space is switching subscriptions; try again in a moment.'])
    // No chat moved (the layout run shares the old folders' chats); the subscription's folder is made, with its chat links.
    expect(readFileSync(join(oldFolder, chat), 'utf8')).toBe('{}')
    expect(existsSync(join(accountFolder, 'projects'))).toBe(true)
    expect((await mods.readCockpitConfig())?.mainUse).toEqual(use)
    expect(space.runtime.configDirs.claude).toBe(accountFolder)
    // Done: no intent was written, and the space is not locked.
    expect(existsSync(join(home, 'space-switch.json'))).toBe(false)
    expect(space.switching).toBe(false)
    // The switch asked Claude Code about the folder of Work: signed in, so starts go through.
    expect(mods.launchProblem(space, 'claude')).toBeNull()
    // Signed out there (in a session, say): once the host asks again, every start says where to sign in.
    signedIn = false
    await mods.refreshSignIns([space], providers)
    expect(mods.launchProblem(space, 'claude')).toBe('Sign in to Work for this space in Settings › Subscriptions & APIs.')
  })

})
