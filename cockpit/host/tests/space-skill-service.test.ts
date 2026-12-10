import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { noSkillsOff, type SkillOffLists } from '../src/domain/space-skills.js'

// The skills per space as the host keeps them (application/space-skills.ts): each space's off lists from the store
// and what the library holds, and a change written into that space's session files at once, so its next session
// starts with it. A space carries its lists to its sessions (brain-space.ts sessionSpaceOf). paths.ts reads the home
// at import time.
const home = mkdtempSync(join(tmpdir(), 'cockpit-space-skill-service-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

const { SpaceSkillService } = await import('../src/application/space-skills.js')
const { SkillStore } = await import('../src/infrastructure/plugins/skill-store.js')
const { openBrainSpace, sessionSpaceOf } = await import('../src/brain-space.js')

const SPACES = ['space-a', 'space-b']

describe('the skill service', () => {
  it('gives a space its off lists from the store and what is found', async () => {
    const store = new SkillStore(join(home, 'lists', 'skills.json'))
    await store.update(() => ({ version: 1, skills: { 'lib:review': { on: ['space-b'], newSpaces: true } }, done: [] }))
    const service = new SpaceSkillService(store, () => [{ id: 'lib:review', name: 'code-review' }])
    expect(await service.filesFor('space-a')).toEqual({
      claude: { skillOverrides: { 'code-review': 'off', review: 'off' }, enabledPlugins: {} }, codex: ['code-review', 'review'], qwen: ['code-review', 'review'],
    })
    expect(await service.filesFor('space-b')).toEqual(noSkillsOff())
  })

  it('writes a switch into the store and rewrites that space\'s files', async () => {
    const service = new SpaceSkillService(new SkillStore(join(home, 'switch', 'skills.json')), () => [])
    const rewritten: Array<[string, SkillOffLists]> = []
    service.onRewrite((spaceId, off) => { rewritten.push([spaceId, off]); return true })
    await service.setSkill('lib:review', 'space-a', false, SPACES)
    expect(rewritten).toEqual([['space-a', { claude: { skillOverrides: { review: 'off' }, enabledPlugins: {} }, codex: ['review'], qwen: ['review'] }]])
    expect(await service.filesFor('space-b')).toEqual(noSkillsOff())
  })
})

describe('a space\'s skills', () => {
  const turnHook = join(home, 'turn-hook.json')
  writeFileSync(turnHook, '{}')
  const open = (skills?: SkillOffLists) => openBrainSpace({
    id: 'space-a', name: 'A', agent: null, main: false, url: 'http://127.0.0.1:60000', token: 'eml_testprefix_testsecret',
    turnHookConfig: turnHook, mcpUrl: 'http://127.0.0.1:60000/mcp', hooksUrl: 'http://127.0.0.1:60000/hooks', ...(skills ? { skills } : {}),
  })
  const off: SkillOffLists = { claude: { skillOverrides: { review: 'off' }, enabledPlugins: {} }, codex: ['review'], qwen: ['review'] }
  const settings = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>

  it('are in its files as it opens, and go to its sessions', () => {
    const space = open(off)
    expect(settings(space.files.settings).skillOverrides).toEqual({ review: 'off' })
    expect(settings(space.files.qwenSettings)).toEqual({ skills: { disabled: ['review'] } })
    expect(sessionSpaceOf(space).skillsOff).toEqual(off)
    expect(sessionSpaceOf(space).files.qwenSettings).toBe(space.files.qwenSettings)
  })

  it('change its files and what its next session gets, its plugins as they were', () => {
    const space = open()
    expect(settings(space.files.settings)).not.toHaveProperty('skillOverrides')
    space.rewriteFiles?.({ mcpServers: { lookup: { type: 'stdio', command: 'lookup-mcp', args: [], env: {} } }, outsideOn: [], projectOn: [], projectOff: [], problems: [] })
    space.rewriteSkills?.(off)
    expect(settings(space.files.settings).skillOverrides).toEqual({ review: 'off' })
    expect(Object.keys((JSON.parse(readFileSync(space.files.mcpConfig, 'utf8')) as { mcpServers: object }).mcpServers)).toEqual(['lookup', 'eml_brain'])
    expect(sessionSpaceOf(space).skillsOff).toEqual(off)
  })
})
