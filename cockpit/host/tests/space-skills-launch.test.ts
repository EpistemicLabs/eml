import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LaunchRequest, SessionSpace } from '../src/domain/agent-provider.js'
import type { SessionRuntimeStart } from '../src/domain/session-runtime.js'
import { emptySpaceSkills, noSkillsOff, offListFor, type SkillOffLists } from '../src/domain/space-skills.js'
import { fakeOwnRuntime } from './helpers/space-runtime.js'
import { fakeSpawn } from './helpers/fake-app-server.js'

// How a space's skill off lists reach a session that starts (domain/space-skills.ts offListFor): Codex by config
// overrides on the command line and in the thread's settings, Qwen Code by a system settings file of the space's own
// named in its environment, Claude Code by its settings.json. With nothing off, nothing a session starts with changes
// but Qwen Code's new settings file. paths.ts reads the home at import time.
const home = mkdtempSync(join(tmpdir(), 'cockpit-space-skills-launch-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

const { createCodexProvider } = await import('../src/infrastructure/providers/codex/index.js')
const { codexSkillArgs } = await import('../src/infrastructure/providers/codex/plugin-servers.js')
const { createCodexChatRuntimes } = await import('../src/infrastructure/providers/codex/chat-runtime.js')
const { createQwenProvider } = await import('../src/infrastructure/providers/qwen/index.js')
const { QWEN_ENV } = await import('../src/infrastructure/providers/qwen/env.js')
const { confineEnv } = await import('../src/domain/agent-provider.js')
const { writeSpaceFiles } = await import('../src/infrastructure/providers/claude/isolation.js')

const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)) }

const off = (codex: string[], qwen: string[] = codex): SkillOffLists => ({ ...noSkillsOff(), codex, qwen })
const runtime = fakeOwnRuntime({
  id: 'atlas', configDirs: { codex: join(home, 'codex-config'), qwen: join(home, 'qwen-config') },
  credential: (cli) => (cli === 'qwen' ? { kind: 'api', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3.8:9b', apiKey: 'sk-test' } : { kind: 'own' }),
})
const space: SessionSpace = {
  id: 'space-1', mcpToken: 'f'.repeat(64), runtime,
  files: { mcpConfig: join(home, 'mcp.json'), settings: join(home, 'settings.json'), emlConfig: join(home, 'eml', 'config') },
}
const request = (over: Partial<SessionSpace> = {}): LaunchRequest => ({
  sessionId: 'c-1', address: 'x-c1', space: { ...space, ...over }, providerSessionId: null, resume: false, initialPrompt: null, unattended: false,
})

describe('Codex, a session of a space with skills off', () => {
  it('names each one off on the command line, TOML-escaped, and nothing when none is', () => {
    expect(codexSkillArgs([])).toEqual([])
    expect(codexSkillArgs(['review', 'code "x"\\y'])).toEqual(['--config', 'skills.config=[{name="review",enabled=false},{name="code \\"x\\"\\\\y",enabled=false}]'])
  })

  it('gets them in a terminal, beside its plugin servers', () => {
    const args = createCodexProvider().launch(request({ skillsOff: off(['review', 'notes']) })).args
    expect(args).toEqual(expect.arrayContaining(['--config', 'skills.config=[{name="review",enabled=false},{name="notes",enabled=false}]']))
  })

  it('gets them in the chat, in the thread\'s config', async () => {
    const { spawn, servers } = fakeSpawn()
    const start: SessionRuntimeStart = {
      sessionId: 's1', resume: false, conversationId: null, mode: 'ask', model: null, cwd: '/work', env: {}, address: 'a', attachmentsDir: '/chat-files/s',
      launch: { bin: 'codex', args: [], env: {} }, space: { ...space, skillsOff: off(['review']) }, onEvent: () => {}, onSpawn: () => {},
    }
    const chat = createCodexChatRuntimes(spawn).start(start)
    await flush()
    expect(servers[0].requestsOf('thread/start')[0]).toMatchObject({ config: { 'skills.config': [{ name: 'review', enabled: false }] } })
    await chat.close()
  })
})

describe('Qwen Code, a session of a space', () => {
  it('names the space\'s settings file in its environment, which the environment it is confined to keeps', () => {
    const qwenSettings = join(home, 'hooks', 'spaces', 'space-1', 'qwen-settings.json')
    const launch = createQwenProvider().launch(request({ files: { ...space.files, qwenSettings } }))
    expect(launch.env.QWEN_CODE_SYSTEM_SETTINGS_PATH).toBe(qwenSettings)
    expect(QWEN_ENV).toContain('QWEN_CODE_SYSTEM_SETTINGS_PATH')
    expect(confineEnv({ ...launch.env, RANDOM_PARENT_VAR: 'x' }, launch).QWEN_CODE_SYSTEM_SETTINGS_PATH).toBe(qwenSettings)
  })
})

describe('with nothing off, a session starts as before', () => {
  const nothingOff = offListFor(emptySpaceSkills(), [], 'space-1')

  it('Claude Code: the same settings.json', () => {
    const turnHook = join(home, 'turn-hook.json')
    writeFileSync(turnHook, '{}')
    const host = { mcpUrl: 'http://127.0.0.1:60000/mcp', hooksUrl: 'http://127.0.0.1:60000/hooks', mcpToken: 'space-mcp-token' }
    const before = readFileSync(writeSpaceFiles('space-neutral', turnHook, host).settings, 'utf8')
    const after = readFileSync(writeSpaceFiles('space-neutral', turnHook, host, undefined, nothingOff).settings, 'utf8')
    expect(after).toBe(before)
    expect(JSON.parse(after)).not.toHaveProperty('skillOverrides')
    expect(JSON.parse(after)).not.toHaveProperty('enabledPlugins')
  })

  it('Codex: the same arguments in a terminal, the same thread settings in the chat', async () => {
    const provider = createCodexProvider()
    expect(provider.launch(request({ skillsOff: nothingOff }))).toEqual(provider.launch(request()))
    const thread = async (over: Partial<SessionSpace>) => {
      const { spawn, servers } = fakeSpawn()
      const chat = createCodexChatRuntimes(spawn).start({
        sessionId: 's1', resume: false, conversationId: null, mode: 'ask', model: null, cwd: '/work', env: {}, address: 'a', attachmentsDir: '/chat-files/s',
        launch: { bin: 'codex', args: [], env: {} }, space: { ...space, ...over }, onEvent: () => {}, onSpawn: () => {},
      })
      await flush()
      const started = servers[0].requestsOf('thread/start')
      await chat.close()
      return started
    }
    expect(await thread({ skillsOff: nothingOff })).toEqual(await thread({}))
  })

  it('Qwen Code: the same arguments and environment, but for its settings file, whose off list is empty', () => {
    const files = writeSpaceFiles('space-neutral-qwen', join(home, 'turn-hook.json'), { mcpUrl: 'http://127.0.0.1:60000/mcp', hooksUrl: 'http://127.0.0.1:60000/hooks', mcpToken: 't' }, undefined, nothingOff)
    expect(JSON.parse(readFileSync(files.qwenSettings, 'utf8'))).toEqual({ skills: { disabled: [] } })
    const provider = createQwenProvider()
    const before = provider.launch(request())
    const after = provider.launch(request({ files: { ...space.files, qwenSettings: files.qwenSettings }, skillsOff: nothingOff }))
    expect(after.args).toEqual(before.args)
    expect(after.envOnly).toEqual(before.envOnly)
    const { QWEN_CODE_SYSTEM_SETTINGS_PATH: added, ...rest } = after.env
    expect(added).toBe(files.qwenSettings)
    expect(rest).toEqual(before.env)
  })
})
