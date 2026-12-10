import { describe, it, expect, afterAll } from 'vitest'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakeOwnRuntime } from './helpers/space-runtime.js'
import { noSkillsOff, type SkillOffLists } from '../src/domain/space-skills.js'

// What a space's skill switches write for its sessions (isolation.ts writeSpaceFiles): Claude Code's settings.json
// carries skillOverrides and enabledPlugins only when there is something off, and Qwen Code gets a settings file of
// the space's own (hooks/spaces/<id>/qwen-settings.json) with its off list, the machine's Qwen Code settings merged
// into it. The shared Qwen settings.json holds no off list any more. paths.ts reads the home at import time.
const home = mkdtempSync(join(tmpdir(), 'cockpit-space-skills-files-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

const { writeLimitedSettings, writeSpaceFiles } = await import('../src/infrastructure/providers/claude/isolation.js')
const { machineSettingsPath, writeSpaceQwenSettings } = await import('../src/infrastructure/providers/qwen/system-settings.js')

const host = { mcpUrl: 'http://127.0.0.1:60000/mcp', hooksUrl: 'http://127.0.0.1:60000/hooks', mcpToken: 'space-mcp-token' }
const turnHook = join(home, 'turn-hook.json')
writeFileSync(turnHook, '{}')
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
const posix = process.platform !== 'win32'

const someOff: SkillOffLists = {
  claude: { skillOverrides: { review: 'off', 'anthropic-skills:pdf': 'off' }, enabledPlugins: { 'stripe@market': false } },
  codex: ['review'],
  qwen: ['review'],
}

describe('a space\'s Claude Code settings.json', () => {
  it('has no skill keys while nothing is off', () => {
    const files = writeSpaceFiles('space-empty', turnHook, host, undefined, noSkillsOff())
    const settings = json(files.settings)
    expect(settings).not.toHaveProperty('skillOverrides')
    expect(settings).not.toHaveProperty('enabledPlugins')
  })

  it('switches the skills and plugins off that are off in the space', () => {
    const files = writeSpaceFiles('space-off', turnHook, host, undefined, someOff)
    expect(json(files.settings)).toMatchObject({ skillOverrides: { review: 'off', 'anthropic-skills:pdf': 'off' }, enabledPlugins: { 'stripe@market': false } })
  })

  it('writes only the keys with something in them', () => {
    const files = writeSpaceFiles('space-plugins-only', turnHook, host, undefined, { ...noSkillsOff(), claude: { skillOverrides: {}, enabledPlugins: { 'stripe@market': false } } })
    const settings = json(files.settings)
    expect(settings).not.toHaveProperty('skillOverrides')
    expect(settings.enabledPlugins).toEqual({ 'stripe@market': false })
  })

  it('is inherited by a session given servers beside its space\'s', () => {
    const files = writeSpaceFiles('space-limited', turnHook, host, undefined, someOff)
    const limited = json(writeLimitedSettings(files.settings, 'session-1', { bridge: { type: 'http', url: 'http://127.0.0.1:60000/bridge' } }))
    expect(limited).toMatchObject({ skillOverrides: someOff.claude.skillOverrides, enabledPlugins: someOff.claude.enabledPlugins })
  })
})

describe('a space\'s Qwen Code settings file', () => {
  it('sits beside its other session files, owner-only, with its off list', () => {
    const files = writeSpaceFiles('space-qwen', turnHook, host, undefined, someOff)
    expect(files.qwenSettings).toBe(join(home, 'hooks', 'spaces', 'space-qwen', 'qwen-settings.json'))
    expect(json(files.qwenSettings)).toEqual({ skills: { disabled: ['review'] } })
    if (posix) expect(statSync(files.qwenSettings).mode & 0o777).toBe(0o600)
  })

  it('takes the machine\'s Qwen Code settings in, its off list joined with the space\'s', () => {
    const machine = join(home, 'machine', 'settings.json')
    mkdirSync(join(home, 'machine'))
    writeFileSync(machine, JSON.stringify({ general: { disableAutoUpdate: true }, skills: { disabled: ['corp-only', 'review'], other: 1 } }))
    const file = join(home, 'merged.json')
    expect(writeSpaceQwenSettings(file, ['review', 'notes'], machine)).toEqual({ merged: true, problem: null })
    expect(json(file)).toEqual({ general: { disableAutoUpdate: true }, skills: { disabled: ['corp-only', 'notes', 'review'], other: 1 } })
    if (posix) expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('without a machine file is the space\'s list alone; a machine file it cannot read is a problem, never a crash', () => {
    const file = join(home, 'alone.json')
    expect(writeSpaceQwenSettings(file, [], join(home, 'no-machine.json'))).toEqual({ merged: false, problem: null })
    expect(json(file)).toEqual({ skills: { disabled: [] } })
    const broken = join(home, 'broken-machine.json')
    writeFileSync(broken, '{ nope')
    const result = writeSpaceQwenSettings(file, ['review'], broken)
    expect(result.merged).toBe(false)
    expect(result.problem).toContain(broken)
    expect(json(file)).toEqual({ skills: { disabled: ['review'] } })
  })

  it('knows where Qwen Code 0.29 looks for the machine\'s settings', () => {
    expect(machineSettingsPath('linux')).toBe('/etc/qwen-code/settings.json')
    expect(machineSettingsPath('darwin')).toBe('/Library/Application Support/QwenCode/settings.json')
    expect(machineSettingsPath('win32')).toBe('C:\\ProgramData\\qwen-code\\settings.json')
  })
})

describe.runIf(process.platform === 'darwin' || process.platform === 'linux')('the shared Qwen Code settings.json', () => {
  const ctx = { hookUrl: 'http://127.0.0.1:60001/api/hook', hookToken: 'h', mcpUrl: host.mcpUrl, cockpitMcpUrl: 'http://127.0.0.1:60001/mcp/cockpit', writableDirs: [] }
  const qwenHomeOf = (name: string, disabled: unknown[]) => {
    const qwenHome = join(home, 'agents', name, 'qwen-config')
    mkdirSync(qwenHome, { recursive: true })
    writeFileSync(join(qwenHome, 'settings.json'), JSON.stringify({ skills: { disabled, other: true }, ui: { theme: 'Dracula' } }))
    return qwenHome
  }
  const prepare = async (qwenHome: string, name: string) => {
    const qwen = await import('../src/infrastructure/providers/qwen/index.js')
    qwen.createQwenProvider().prepare(ctx, [fakeOwnRuntime({ id: name, configDirs: { qwen: qwenHome } })])
    await qwen.qwenDisabledCarried()
  }

  it('carries its off list into the skills per space, off everywhere, then loses it; once only', async () => {
    const { SkillStore } = await import('../src/infrastructure/plugins/skill-store.js')
    const { SpaceSkillService } = await import('../src/application/space-skills.js')
    const { onQwenDisabledSkills } = await import('../src/infrastructure/providers/qwen/index.js')
    const store = new SkillStore(join(home, 'carry', 'skills.json'))
    await store.update(() => ({ version: 1, skills: { 'lib:notes': { on: ['space-a'], newSpaces: true } }, done: [] }))
    const service = new SpaceSkillService(store, () => [])
    onQwenDisabledSkills((qwenHome, names) => service.carryQwenDisabled(qwenHome, names, []))
    const qwenHome = qwenHomeOf('atlas', ['review', 'notes', 'bad name', 7])
    await prepare(qwenHome, 'atlas')
    const settings = json(join(qwenHome, 'settings.json'))
    expect(settings.skills).toEqual({ other: true })
    expect(settings.ui).toMatchObject({ theme: 'Dracula' })
    const carried = await store.read()
    // A record there already stays as it is; a name outside the rule is not carried.
    expect(carried.skills).toEqual({ 'lib:notes': { on: ['space-a'], newSpaces: true }, 'lib:review': { on: [], newSpaces: false } })
    expect(carried.done).toEqual([`qwen-disabled:${qwenHome}`])
    // Once per folder: a list written there again is taken out, a record switched on since is not switched off again.
    await store.update((state) => ({ ...state, skills: { ...state.skills, 'lib:review': { on: ['space-a'], newSpaces: true } } }))
    writeFileSync(join(qwenHome, 'settings.json'), JSON.stringify({ skills: { disabled: ['review'] } }))
    await prepare(qwenHome, 'atlas')
    expect((await store.read()).skills['lib:review']).toEqual({ on: ['space-a'], newSpaces: true })
    expect(json(join(qwenHome, 'settings.json'))).not.toHaveProperty('skills')
  })

  it('keeps its off list when the skills per space cannot be written', async () => {
    const { onQwenDisabledSkills } = await import('../src/infrastructure/providers/qwen/index.js')
    onQwenDisabledSkills(() => Promise.reject(new Error('skills.json is broken')))
    const qwenHome = qwenHomeOf('vega', ['review'])
    await prepare(qwenHome, 'vega')
    expect(json(join(qwenHome, 'settings.json')).skills).toEqual({ disabled: ['review'], other: true })
  })
})

describe('the EML skills of a CLI folder', () => {
  it('are links into the library, a copy an older cockpit made there gives way, the user\'s own stays', async () => {
    const { linkManagedSkills } = await import('../src/infrastructure/providers/shared.js')
    const { LIBRARY_DIR } = await import('../src/paths.js')
    const configDir = join(home, 'subscriptions', 'sub-aaaaaaaaaaaa', 'codex-config')
    mkdirSync(join(configDir, 'skills', 'consolidate'), { recursive: true })
    writeFileSync(join(configDir, 'skills', 'consolidate', 'SKILL.md'), 'old copy\n<!-- managed-by: engramprotocol-setup -->\n')
    mkdirSync(join(configDir, 'skills', 'schedule'), { recursive: true })
    writeFileSync(join(configDir, 'skills', 'schedule', 'SKILL.md'), 'my own schedule')
    linkManagedSkills(configDir)
    expect(lstatSync(join(configDir, 'skills', 'consolidate')).isSymbolicLink()).toBe(true)
    expect(realpathSync(join(configDir, 'skills', 'consolidate'))).toBe(realpathSync(join(LIBRARY_DIR, 'consolidate')))
    expect(readFileSync(join(LIBRARY_DIR, 'consolidate', 'SKILL.md'), 'utf8')).toContain('managed-by: engramprotocol-setup')
    expect(readFileSync(join(configDir, 'skills', 'schedule', 'SKILL.md'), 'utf8')).toBe('my own schedule')
    expect(readdirSync(join(configDir, 'skills')).sort()).toEqual(['brain-hygiene', 'checkpoint', 'consolidate', 'getting-started', 'report-issue', 'schedule', 'task-run'])
  })
})
