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
type SkillSources = import('../src/application/space-skills.js').SkillSources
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

describe('a Claude Code plugin', () => {
  it('switched off in a space goes into that space\'s enabledPlugins as false, and out again when on', async () => {
    const service = new SpaceSkillService(new SkillStore(join(home, 'plugin', 'skills.json')), () => [])
    const rewritten: Array<[string, SkillOffLists]> = []
    service.onRewrite((spaceId, off) => { rewritten.push([spaceId, off]); return true })
    await service.setSkill('ccplugin:stripe@market', 'space-a', false, SPACES)
    await service.setSkill('ccplugin:stripe@market', 'space-a', true, SPACES)
    expect(rewritten).toEqual([
      ['space-a', { claude: { skillOverrides: {}, enabledPlugins: { 'stripe@market': false } }, codex: [], qwen: [] }],
      ['space-a', noSkillsOff()],
    ])
    expect(await service.filesFor('space-b')).toEqual(noSkillsOff())
  })

  it('not on in new spaces is off in a space made later', async () => {
    const service = new SpaceSkillService(new SkillStore(join(home, 'plugin-new', 'skills.json')), () => [])
    await service.setNewSpaces('ccplugin:stripe@market', false)
    expect(await service.onSpaceCreated('space-new')).toEqual({ claude: { skillOverrides: {}, enabledPlugins: { 'stripe@market': false } }, codex: [], qwen: [] })
  })
})

describe('the Claude Code plugins of a space', () => {
  it('are those installed in its Claude folder, each on where it is switched on and the folder enables it', async () => {
    const store = new SkillStore(join(home, 'plugins-in', 'skills.json'))
    const sources: SkillSources = {
      spaces: () => [
        { id: 'space-a', name: 'A', claudeFolder: '/subs/one', projects: [] },
        { id: 'space-b', name: 'B', claudeFolder: null, projects: [] },
      ],
      library: () => [],
      claudeFolder: () => ({ synced: [], plugins: [{ id: 'stripe@market', skills: [], enabled: true, projects: [] }, { id: 'slack@market', skills: [], enabled: false, projects: [] }] }),
      projectSkills: () => [],
    }
    const service = new SpaceSkillService(store, () => [], sources)
    expect(await service.claudePluginsIn('space-a')).toEqual({ 'stripe@market': 'on', 'slack@market': 'not-enabled' })
    await service.set('space-a', 'ccplugin:stripe@market', false)
    await service.set('space-a', 'ccplugin:slack@market', false)
    expect(await service.claudePluginsIn('space-a')).toEqual({ 'stripe@market': 'switched-off', 'slack@market': 'not-enabled' })
    expect(await service.claudePluginsIn('space-b')).toEqual({})
    expect(await service.claudePluginsIn('gone')).toEqual({})
  })

  it('keep what was read of the folder until Check again reads it anew', async () => {
    const store = new SkillStore(join(home, 'plugins-again', 'skills.json'))
    let enabled = false
    const sources: SkillSources = {
      spaces: () => [{ id: 'space-a', name: 'A', claudeFolder: '/subs/one', projects: [] }],
      library: () => [],
      claudeFolder: () => ({ synced: [], plugins: [{ id: 'miro@market', skills: [], enabled, projects: [] }] }),
      projectSkills: () => [],
    }
    const service = new SpaceSkillService(store, () => [], sources)
    expect(await service.claudePluginsIn('space-a')).toEqual({ 'miro@market': 'not-enabled' })
    enabled = true
    expect(await service.claudePluginsIn('space-a')).toEqual({ 'miro@market': 'not-enabled' })
    await service.checkAgain()
    expect(await service.claudePluginsIn('space-a')).toEqual({ 'miro@market': 'on' })
  })

  it('count one a project of the folder enables as on, named by the space\'s project in that folder', async () => {
    const store = new SkillStore(join(home, 'plugins-project', 'skills.json'))
    const sources: SkillSources = {
      spaces: () => [{ id: 'space-a', name: 'A', claudeFolder: '/subs/one', projects: [{ projectId: 'shop', name: 'Shop', path: '/work/shop' }] }],
      library: () => [],
      claudeFolder: () => ({ synced: [], plugins: [{ id: 'miro@market', skills: [], enabled: false, projects: ['/work/shop'] }] }),
      projectSkills: () => [],
    }
    const service = new SpaceSkillService(store, () => [], sources)
    expect(await service.claudePluginsIn('space-a')).toEqual({ 'miro@market': 'on' })
    const entry = (await service.catalogue()).entries.find((one) => one.id === 'ccplugin:miro@market')
    expect(entry).toMatchObject({ onlyInProjects: ['Shop'], spaces: { 'space-a': 'on' } })
  })
})

describe('a space made while the cockpit runs', () => {
  it('opens with the off list it has after a restart, for skills on in new spaces and not', async () => {
    const file = join(home, 'created', 'skills.json')
    const store = new SkillStore(file)
    await store.update(() => ({ version: 1, skills: { 'lib:review': { on: ['space-a'], newSpaces: true }, 'lib:notes': { on: ['space-a'], newSpaces: false } }, done: [] }))
    const service = new SpaceSkillService(store, () => [])
    const opened = await service.onSpaceCreated('space-new')
    expect(opened).toEqual({ claude: { skillOverrides: { notes: 'off' }, enabledPlugins: {} }, codex: ['notes'], qwen: ['notes'] })
    const restarted = new SpaceSkillService(new SkillStore(file), () => [])
    expect(await restarted.filesFor('space-new')).toEqual(opened)
    expect(await restarted.onSpaceCreated('space-new')).toEqual(opened)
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

describe('the catalogue of the skill service', () => {
  const setup = (name: string, now = () => new Date('2026-12-10T08:00:00.000Z')) => {
    const store = new SkillStore(join(home, name, 'skills.json'))
    const reads = { folders: 0, projects: 0 }
    let synced = ['anthropic-skills:pdf']
    const sources: SkillSources = {
      spaces: () => [
        { id: 'space-a', name: 'A', claudeFolder: '/subs/one', projects: [{ projectId: 'shop', name: 'Shop', path: '/work/shop' }] },
        { id: 'space-b', name: 'B', claudeFolder: null, projects: [] },
      ],
      library: () => [{ id: 'lib:review', name: 'code-review', description: null }],
      claudeFolder: () => { reads.folders += 1; return { synced, plugins: [] } },
      projectSkills: (project) => { reads.projects += 1; return [{ projectId: project.projectId, projectName: project.name, name: 'lint', skillName: 'shop-lint', description: null }] },
    }
    const service = new SpaceSkillService(store, () => [{ id: 'lib:review', name: 'code-review' }], sources, now)
    const rewritten: Array<[string, SkillOffLists]> = []
    service.onRewrite((spaceId, off) => { rewritten.push([spaceId, off]); return true })
    return { service, reads, rewritten, setSynced: (next: string[]) => { synced = next } }
  }

  it('lists the skills with their state per space, reading each folder once until checked again', async () => {
    const { service, reads } = setup('catalogue')
    const first = await service.catalogue()
    expect(first.spaces).toEqual([{ id: 'space-a', name: 'A' }, { id: 'space-b', name: 'B' }])
    expect(first.entries.map((entry) => [entry.id, entry.spaces])).toEqual([
      ['lib:review', { 'space-a': 'on', 'space-b': 'on' }],
      ['synced:anthropic-skills:pdf', { 'space-a': 'on', 'space-b': 'claude-only' }],
      ['project:shop:lint', { 'space-a': 'on' }],
    ])
    await service.catalogue()
    expect(reads).toEqual({ folders: 1, projects: 1 })
  })

  it('switches a skill in one space, and whether new spaces get it', async () => {
    const { service, rewritten } = setup('set')
    await service.set('space-a', 'lib:review', false)
    expect(rewritten).toEqual([['space-a', { claude: { skillOverrides: { 'code-review': 'off', review: 'off' }, enabledPlugins: {} }, codex: ['code-review', 'review'], qwen: ['code-review', 'review'] }]])
    await service.setNewSpaces('lib:review', false)
    const entry = (await service.catalogue()).entries.find((one) => one.id === 'lib:review')
    expect(entry).toMatchObject({ newSpaces: false, spaces: { 'space-a': 'off', 'space-b': 'on' } })
  })

  it('switches a project skill off by both its names, once read', async () => {
    const { service, rewritten } = setup('project')
    await service.catalogue()
    await service.set('space-a', 'project:shop:lint', false)
    expect(rewritten.at(-1)?.[1].claude.skillOverrides).toEqual({ lint: 'off', 'shop-lint': 'off' })
  })

  it('checks again: reads every folder anew and rewrites every open space', async () => {
    const { service, reads, rewritten, setSynced } = setup('check')
    await service.catalogue()
    setSynced([])
    await service.checkAgain()
    expect(reads).toEqual({ folders: 2, projects: 2 })
    expect(rewritten.map(([spaceId]) => spaceId)).toEqual(['space-a', 'space-b'])
    expect((await service.catalogue()).entries.map((entry) => entry.id)).not.toContain('synced:anthropic-skills:pdf')
  })
})

describe('when the catalogue was read', () => {
  it('says when it read the folders last, and that it is reading while Check again runs', async () => {
    let clock = new Date('2026-12-10T08:00:00.000Z')
    const store = new SkillStore(join(home, 'checked', 'skills.json'))
    const sources: SkillSources = { spaces: () => [{ id: 'space-a', name: 'A', claudeFolder: '/subs/one', projects: [] }], library: () => [], claudeFolder: () => ({ synced: [], plugins: [] }), projectSkills: () => [] }
    const service = new SpaceSkillService(store, () => [], sources, () => clock)
    expect(await service.catalogue()).toMatchObject({ checkedAt: '2026-12-10T08:00:00.000Z', checking: false })
    clock = new Date('2026-12-10T09:00:00.000Z')
    expect(await service.catalogue()).toMatchObject({ checkedAt: '2026-12-10T08:00:00.000Z', checking: false })
    const check = service.checkAgain()
    expect(await service.catalogue()).toMatchObject({ checking: true })
    await check
    expect(await service.catalogue()).toMatchObject({ checkedAt: '2026-12-10T09:00:00.000Z', checking: false })
  })
})

describe('the spaces opening at boot', () => {
  it('read their projects\' skills, so a project skill is off by both its names before the first session', async () => {
    const store = new SkillStore(join(home, 'opened', 'skills.json'))
    await store.update(() => ({ version: 1, skills: { 'project:shop:lint': { on: [], newSpaces: true } }, done: [] }))
    const sources: SkillSources = {
      spaces: () => [{ id: 'space-a', name: 'A', claudeFolder: null, projects: [{ projectId: 'shop', name: 'Shop', path: '/work/shop' }] }],
      library: () => [],
      claudeFolder: () => ({ synced: [], plugins: [] }),
      projectSkills: (project) => [{ projectId: project.projectId, projectName: project.name, name: 'lint', skillName: 'shop-lint', description: null }],
    }
    const service = new SpaceSkillService(store, () => [], sources)
    expect((await service.filesFor('space-a')).claude.skillOverrides).toEqual({ lint: 'off' })
    const rewritten: Array<[string, SkillOffLists]> = []
    service.onRewrite((spaceId, off) => { rewritten.push([spaceId, off]); return true })
    await service.spacesOpened()
    expect(rewritten.map(([spaceId, off]) => [spaceId, off.claude.skillOverrides])).toEqual([['space-a', { lint: 'off', 'shop-lint': 'off' }]])
    expect((await service.filesFor('space-a')).claude.skillOverrides).toEqual({ lint: 'off', 'shop-lint': 'off' })
  })
})
