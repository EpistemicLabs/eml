import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pluginRestoreLines, restoreClaudePlugins, type PluginRestoreInput } from '../src/infrastructure/plugins/claude-plugin-restore.js'
import type { RestoreHomeAgent } from '../src/infrastructure/plugins/skill-restore.js'
import { SkillStore } from '../src/infrastructure/plugins/skill-store.js'
import { PLUGIN_RESTORE_STEP } from '../src/domain/claude-plugin-restore.js'
import { RESTORE_STEPS } from '../src/domain/skill-restore.js'
import { libraryDirOf, type SpaceSkills } from '../src/domain/space-skills.js'

// The one-time carry of the Claude Code plugins on a home (infrastructure/plugins/claude-plugin-restore.ts): the cache
// entries and marketplaces of the old folders copied into each Claude subscription folder, installed_plugins.json,
// known_marketplaces.json, the bindings and settings.json's enabledPlugins merged with paths in that folder, what the
// folder had kept, a snapshot and journal in backups/claude-plugins/. The old folders are only read; a plugin that
// cannot be carried is skipped and the others go on; a run that stops is taken up again in the same run folder.

const posix = process.platform !== 'win32'
const OFFICIAL = 'claude-plugins-official'

let home: string
let store: SkillStore
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'cockpit-plugin-restore-'))
  store = new SkillStore(join(home, 'plugins', 'skills.json'))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

const homeFolder = () => join(home, 'claude-config')
const agentFolder = (agent: string) => join(home, 'agents', agent, 'claude-config')
const subFolder = (sub: string, cli = 'claude') => join(home, 'subscriptions', sub, `${cli}-config`)
const runsDir = () => join(home, 'backups', 'claude-plugins')
const agent = (id: string, spaces: string[]): RestoreHomeAgent => ({ id, skills: 'all', spaces, configDirs: [], accountDirs: [], login: null })

const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(join(file, '..'), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}
const readJson = (file: string): Record<string, unknown> => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
const installedOf = (dir: string) => readJson(join(dir, 'plugins', 'installed_plugins.json')).plugins as Record<string, Array<Record<string, unknown>>>
const enabledOf = (dir: string) => readJson(join(dir, 'settings.json')).enabledPlugins

/** Every path under a folder with what it is: a link's target, a file's text. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (at: string, rel: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = join(at, entry.name)
      const key = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) out[key] = `-> ${fs.readlinkSync(full)}`
      else if (entry.isDirectory()) walk(full, key)
      else out[key] = fs.readFileSync(full, 'utf8')
    }
  }
  walk(dir, '')
  return out
}

/** Every path under a folder whose name starts with .restoring-. */
const restoringIn = (dir: string): string[] => Object.keys(tree(dir)).filter((key) => key.split('/').some((part) => part.startsWith('.restoring-')))

/**
 * The plugins of an older cockpit in `dir`: each plugin's cache entry and the marketplace's clone, with the paths
 * recorded under `recordedAt` (another folder when they are stale), and the enabledPlugins of its settings.json.
 */
function oldPlugins(dir: string, plugins: Record<string, boolean>, recordedAt = dir): void {
  const installs: Record<string, unknown> = {}
  for (const name of Object.keys(plugins)) {
    const entry = join(dir, 'plugins', 'cache', OFFICIAL, name, '1.0.0')
    fs.mkdirSync(join(entry, 'skills', name), { recursive: true })
    fs.writeFileSync(join(entry, 'skills', name, 'SKILL.md'), `---\nname: ${name}\n---\n`)
    writeJson(join(entry, '.claude-plugin', 'plugin.json'), { name, version: '1.0.0' })
    installs[`${name}@${OFFICIAL}`] = [{ scope: 'user', installPath: join(recordedAt, 'plugins', 'cache', OFFICIAL, name, '1.0.0'), version: '1.0.0', installedAt: '2026-01-01T00:00:00.000Z', gitCommitSha: 'abc' }]
  }
  writeJson(join(dir, 'plugins', 'marketplaces', OFFICIAL, '.claude-plugin', 'marketplace.json'), { name: OFFICIAL })
  writeJson(join(dir, 'plugins', 'installed_plugins.json'), { version: 2, plugins: installs })
  writeJson(join(dir, 'plugins', 'known_marketplaces.json'), {
    [OFFICIAL]: { source: { source: 'github', repo: `anthropics/${OFFICIAL}` }, installLocation: join(recordedAt, 'plugins', 'marketplaces', OFFICIAL), lastUpdated: '2026-01-01T00:00:00.000Z' },
  })
  writeJson(join(dir, 'settings.json'), { enabledPlugins: Object.fromEntries(Object.entries(plugins).map(([name, on]) => [`${name}@${OFFICIAL}`, on])) })
}

const THREE = { review: true, lint: false, format: true }

/** Gives the old home folder's review plugin a second install, of version 2.0.0, with its cache entry. */
function secondInstall(): void {
  const file = join(homeFolder(), 'plugins', 'installed_plugins.json')
  const installed = readJson(file) as { version: 2; plugins: Record<string, Array<Record<string, unknown>>> }
  const [first] = installed.plugins[`review@${OFFICIAL}`]
  const entry = join(homeFolder(), 'plugins', 'cache', OFFICIAL, 'review', '2.0.0')
  writeJson(join(entry, '.claude-plugin', 'plugin.json'), { name: 'review', version: '2.0.0' })
  installed.plugins[`review@${OFFICIAL}`] = [first, { ...first, scope: 'project', projectPath: '/work/app', version: '2.0.0', installPath: entry }]
  writeJson(file, installed)
}

const input = (extra: Partial<PluginRestoreInput> = {}): PluginRestoreInput => ({
  home,
  backupsDir: runsDir(),
  store,
  subscriptions: [{ id: 'sub-a', cli: 'claude' }, { id: 'sub-b', cli: 'claude' }, { id: 'sub-c', cli: 'codex' }],
  agents: [],
  spaces: { bySubscription: { 'sub-a': ['main'], 'sub-b': ['life'] } },
  now: () => new Date('2026-12-11T08:00:00.000Z'),
  ...extra,
})
const run = () => join(runsDir(), '20261211T080000000Z')
const journalOf = (dir: string) => fs.readFileSync(join(dir, 'journal.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)

describe('the carry on a home of 0.21', () => {
  it('gives every Claude subscription folder the old home folder\'s plugins, enabled as they were, the old folder as it was', async () => {
    oldPlugins(homeFolder(), THREE)
    const old = tree(homeFolder())

    const report = await restoreClaudePlugins(input())
    expect(report?.run).toBe(run())
    expect(report?.skipped).toEqual([])
    for (const sub of ['sub-a', 'sub-b']) {
      const dir = subFolder(sub)
      expect(report?.carried).toContainEqual({ subscription: sub, dir, plugins: [`review@${OFFICIAL}`, `lint@${OFFICIAL}`, `format@${OFFICIAL}`] })
      for (const name of Object.keys(THREE)) {
        expect(fs.existsSync(join(dir, 'plugins', 'cache', OFFICIAL, name, '1.0.0', 'skills', name, 'SKILL.md'))).toBe(true)
        expect(installedOf(dir)[`${name}@${OFFICIAL}`]).toEqual([{ scope: 'user', installPath: join(dir, 'plugins', 'cache', OFFICIAL, name, '1.0.0'), version: '1.0.0', installedAt: '2026-01-01T00:00:00.000Z', gitCommitSha: 'abc' }])
      }
      expect(readJson(join(dir, 'plugins', 'installed_plugins.json')).version).toBe(2)
      expect(fs.existsSync(join(dir, 'plugins', 'marketplaces', OFFICIAL, '.claude-plugin', 'marketplace.json'))).toBe(true)
      expect(readJson(join(dir, 'plugins', 'known_marketplaces.json'))[OFFICIAL]).toEqual(expect.objectContaining({ installLocation: join(dir, 'plugins', 'marketplaces', OFFICIAL) }))
      expect(enabledOf(dir)).toEqual({ [`review@${OFFICIAL}`]: true, [`lint@${OFFICIAL}`]: false, [`format@${OFFICIAL}`]: true })
    }
    expect(fs.existsSync(subFolder('sub-c', 'codex'))).toBe(false)
    expect(tree(homeFolder())).toEqual(old)
    expect((await store.read()).done).toEqual([PLUGIN_RESTORE_STEP])
    expect(journalOf(run()).at(-1)).toEqual({ mark: 'done' })
    expect(pluginRestoreLines(report ?? { run: null, carried: [], skipped: [] })).toContain(`plugins: carried into ${subFolder('sub-a')}: review@${OFFICIAL}, lint@${OFFICIAL}, format@${OFFICIAL}`)

    const subs = tree(join(home, 'subscriptions'))
    const bytes = fs.readFileSync(store.file, 'utf8')
    expect(await restoreClaudePlugins(input({ now: () => new Date('2026-12-12T08:00:00.000Z') }))).toBeNull()
    expect(tree(join(home, 'subscriptions'))).toEqual(subs)
    expect(fs.readFileSync(store.file, 'utf8')).toBe(bytes)
    expect(fs.readdirSync(runsDir())).toEqual(['20261211T080000000Z'])
  })

  it('finds a cache entry recorded under another folder in the folder it reads', async () => {
    oldPlugins(agentFolder('atlas'), { review: true }, homeFolder())
    const report = await restoreClaudePlugins(input({ agents: [agent('atlas', ['main'])] }))
    expect(report?.carried).toEqual([{ subscription: 'sub-a', dir: subFolder('sub-a'), plugins: [`review@${OFFICIAL}`] }])
    expect(installedOf(subFolder('sub-a'))[`review@${OFFICIAL}`][0].installPath).toBe(join(subFolder('sub-a'), 'plugins', 'cache', OFFICIAL, 'review', '1.0.0'))
    expect(fs.existsSync(join(subFolder('sub-a'), 'plugins', 'cache', OFFICIAL, 'review', '1.0.0', '.claude-plugin', 'plugin.json'))).toBe(true)
    expect(fs.existsSync(subFolder('sub-b'))).toBe(false)
    expect((await store.read()).skills[`ccplugin:review@${OFFICIAL}`]).toEqual({ on: ['main'], newSpaces: false })
  })

  it('snapshots skills.json and each subscription folder\'s files as they were before the merge', async () => {
    oldPlugins(agentFolder('atlas'), THREE)
    await store.update((state) => ({ ...state, done: [...RESTORE_STEPS] }))
    const skills = fs.readFileSync(store.file, 'utf8')
    writeJson(join(subFolder('sub-a'), 'settings.json'), { model: 'opus' })
    await restoreClaudePlugins(input({ agents: [agent('atlas', ['main'])] }))
    expect(readJson(join(run(), 'snapshot', 'subscriptions', 'sub-a', 'claude-config', 'settings.json'))).toEqual({ model: 'opus' })
    expect(fs.readFileSync(join(run(), 'snapshot', 'plugins', 'skills.json'), 'utf8')).toBe(skills)
    expect(fs.readFileSync(store.file, 'utf8')).not.toBe(skills)
    expect(JSON.parse(fs.readFileSync(join(run(), 'snapshot', 'files.json'), 'utf8'))).toEqual([store.file, join(subFolder('sub-a'), 'settings.json')])
    expect(readJson(join(run(), 'run.json'))).toEqual({ kind: 'claude-plugins-restore' })
  })

  it.runIf(posix)('keeps a link inside a cache entry as it was written', async () => {
    oldPlugins(homeFolder(), { review: true })
    const entry = join(homeFolder(), 'plugins', 'cache', OFFICIAL, 'review', '1.0.0')
    fs.mkdirSync(join(entry, 'node_modules', '.bin'), { recursive: true })
    fs.mkdirSync(join(entry, 'node_modules', 'tool'), { recursive: true })
    fs.writeFileSync(join(entry, 'node_modules', 'tool', 'cli.js'), 'run()\n')
    fs.symlinkSync('../tool/cli.js', join(entry, 'node_modules', '.bin', 'tool'))
    await restoreClaudePlugins(input())
    expect(fs.readlinkSync(join(subFolder('sub-a'), 'plugins', 'cache', OFFICIAL, 'review', '1.0.0', 'node_modules', '.bin', 'tool'))).toBe('../tool/cli.js')
  })

  it.runIf(posix)('makes a relative link inside a cache entry that leads out of it absolute, so it leads where it did', async () => {
    oldPlugins(homeFolder(), { review: true })
    const entry = join(homeFolder(), 'plugins', 'cache', OFFICIAL, 'review', '1.0.0')
    fs.mkdirSync(join(homeFolder(), 'plugins', 'cache', OFFICIAL, 'shared'), { recursive: true })
    fs.symlinkSync('../../shared', join(entry, 'shared'))
    await restoreClaudePlugins(input())
    expect(fs.readlinkSync(join(subFolder('sub-a'), 'plugins', 'cache', OFFICIAL, 'review', '1.0.0', 'shared'))).toBe(join(homeFolder(), 'plugins', 'cache', OFFICIAL, 'shared'))
  })
})

describe('a home without a Claude subscription yet', () => {
  it('carries nothing and stays pending, so a Claude subscription added later gets the plugins', async () => {
    oldPlugins(homeFolder(), THREE)
    const report = await restoreClaudePlugins(input({ subscriptions: [{ id: 'sub-c', cli: 'codex' }] }))
    expect(report?.carried).toEqual([])
    expect((await store.read()).done).toEqual([])
    expect(fs.existsSync(runsDir())).toBe(false)

    const later = await restoreClaudePlugins(input({ subscriptions: [{ id: 'sub-a', cli: 'claude' }] }))
    expect(later?.carried.map((one) => one.subscription)).toEqual(['sub-a'])
    expect((await store.read()).done).toEqual([PLUGIN_RESTORE_STEP])
  })
})

describe('the folders the carry makes', () => {
  it.runIf(posix)('makes a subscription folder that is not there yet owner-only', async () => {
    oldPlugins(homeFolder(), { review: true })
    await restoreClaudePlugins(input())
    for (const dir of [join(home, 'subscriptions'), join(home, 'subscriptions', 'sub-a'), subFolder('sub-a')]) {
      expect(fs.statSync(dir).mode & 0o777, dir).toBe(0o700)
    }
  })

  it.runIf(posix)('keeps a cache entry or marketplace folder that is a link as a link to the same place', async () => {
    oldPlugins(homeFolder(), { review: true })
    const dev = join(home, 'dev')
    for (const [from, to] of [
      [join(homeFolder(), 'plugins', 'cache', OFFICIAL, 'review', '1.0.0'), join(dev, 'review')],
      [join(homeFolder(), 'plugins', 'marketplaces', OFFICIAL), join(dev, 'market')],
    ]) {
      fs.mkdirSync(dev, { recursive: true })
      fs.renameSync(from, to)
      fs.symlinkSync(to, from)
    }
    const report = await restoreClaudePlugins(input())
    expect(report?.skipped).toEqual([])
    const sub = subFolder('sub-a')
    expect(fs.readlinkSync(join(sub, 'plugins', 'cache', OFFICIAL, 'review', '1.0.0'))).toBe(join(dev, 'review'))
    expect(fs.readlinkSync(join(sub, 'plugins', 'marketplaces', OFFICIAL))).toBe(join(dev, 'market'))
    expect(Object.keys(installedOf(sub))).toEqual([`review@${OFFICIAL}`])
  })

  it('carries an install that sits in a marketplace\'s folder, with that folder, its path in the subscription folder', async () => {
    oldPlugins(homeFolder(), {})
    const id = `local@${OFFICIAL}`
    const inMarket = join(homeFolder(), 'plugins', 'marketplaces', OFFICIAL, 'plugins', 'local')
    writeJson(join(inMarket, '.claude-plugin', 'plugin.json'), { name: 'local' })
    writeJson(join(homeFolder(), 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [id]: [{ scope: 'user', installPath: inMarket, version: '1.0.0' }] } })
    await restoreClaudePlugins(input())
    const sub = subFolder('sub-a')
    const into = join(sub, 'plugins', 'marketplaces', OFFICIAL, 'plugins', 'local')
    expect(installedOf(sub)[id]).toEqual([{ scope: 'user', installPath: into, version: '1.0.0' }])
    expect(fs.existsSync(join(into, '.claude-plugin', 'plugin.json'))).toBe(true)
  })

  it('skips an install that sits in a marketplace\'s folder that is not there', async () => {
    oldPlugins(homeFolder(), {})
    const id = `local@${OFFICIAL}`
    const inMarket = join(homeFolder(), 'plugins', 'marketplaces', OFFICIAL, 'plugins', 'gone')
    writeJson(join(homeFolder(), 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [id]: [{ scope: 'user', installPath: inMarket, version: '1.0.0' }] } })
    const report = await restoreClaudePlugins(input())
    expect(report?.skipped).toContainEqual({ subscription: 'sub-a', what: id, why: expect.stringContaining(inMarket) })
    expect(fs.existsSync(join(subFolder('sub-a'), 'plugins', 'installed_plugins.json'))).toBe(false)
  })
})

describe('a subscription folder with a clone of its own', () => {
  it('skips an install in a marketplace when the folder\'s own clone of it lacks the plugin', async () => {
    oldPlugins(homeFolder(), {})
    const id = `local@${OFFICIAL}`
    const inMarket = join(homeFolder(), 'plugins', 'marketplaces', OFFICIAL, 'plugins', 'local')
    writeJson(join(inMarket, '.claude-plugin', 'plugin.json'), { name: 'local' })
    writeJson(join(homeFolder(), 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [id]: [{ scope: 'user', installPath: inMarket, version: '1.0.0' }] } })
    writeJson(join(subFolder('sub-a'), 'plugins', 'marketplaces', OFFICIAL, '.claude-plugin', 'marketplace.json'), { name: OFFICIAL, own: true })
    const report = await restoreClaudePlugins(input())
    expect(report?.skipped).toContainEqual({ subscription: 'sub-a', what: id, why: expect.stringContaining(join(subFolder('sub-a'), 'plugins', 'marketplaces', OFFICIAL, 'plugins', 'local')) })
    expect(fs.existsSync(join(subFolder('sub-a'), 'plugins', 'installed_plugins.json'))).toBe(false)
    expect(installedOf(subFolder('sub-b'))[id]).toHaveLength(1)
  })
})

describe('the carry on a home of a 0.28 alpha', () => {
  it('runs on a home that has both skill markers: adds only its own, the skill records and library as they were', async () => {
    oldPlugins(homeFolder(), THREE)
    await store.update((state) => ({ ...state, skills: { 'lib:deploy': { on: ['main'], newSpaces: false } }, done: [...RESTORE_STEPS] }))
    fs.mkdirSync(join(libraryDirOf(home), 'deploy'), { recursive: true })
    fs.writeFileSync(join(libraryDirOf(home), 'deploy', 'SKILL.md'), '---\nname: deploy\n---\n')
    const library = tree(libraryDirOf(home))

    const report = await restoreClaudePlugins(input())
    expect(report?.carried.map((one) => one.subscription)).toEqual(['sub-a', 'sub-b'])
    const state = await store.read()
    expect(state.done).toEqual([...RESTORE_STEPS, PLUGIN_RESTORE_STEP])
    expect(state.skills).toEqual({ 'lib:deploy': { on: ['main'], newSpaces: false } })
    expect(tree(libraryDirOf(home))).toEqual(library)
  })
})

describe('what a subscription folder has already', () => {
  it('keeps its settings, installs and own plugin folders, and gets no sign-in', async () => {
    oldPlugins(homeFolder(), THREE)
    const dir = subFolder('sub-a')
    const settings = { model: 'opus', extraKnownMarketplaces: { mine: { source: { source: 'github', repo: 'me/mine' } } }, enabledPlugins: { [`review@${OFFICIAL}`]: false } }
    writeJson(join(dir, 'settings.json'), settings)
    const own = { scope: 'user', installPath: join(dir, 'plugins', 'cache', 'mine', 'own', '2.0.0'), version: '2.0.0' }
    writeJson(join(dir, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'own@mine': [own], [`lint@${OFFICIAL}`]: [{ ...own, version: '9.9.9' }] } })
    writeJson(join(dir, 'plugins', 'synced', 'acct', 'manifest.json'), { skills: [] })
    writeJson(join(dir, 'plugins', 'store', 'state.json'), { kept: true })
    const synced = tree(join(dir, 'plugins', 'synced'))
    const storeTree = tree(join(dir, 'plugins', 'store'))

    await restoreClaudePlugins(input())
    expect(readJson(join(dir, 'settings.json'))).toEqual({
      model: 'opus',
      extraKnownMarketplaces: settings.extraKnownMarketplaces,
      enabledPlugins: { [`review@${OFFICIAL}`]: false, [`format@${OFFICIAL}`]: true },
    })
    const installed = installedOf(dir)
    expect(installed['own@mine']).toEqual([own])
    expect(installed[`lint@${OFFICIAL}`]).toEqual([{ ...own, version: '9.9.9' }])
    expect(Object.keys(installed).sort()).toEqual([`format@${OFFICIAL}`, `lint@${OFFICIAL}`, 'own@mine', `review@${OFFICIAL}`])
    expect(tree(join(dir, 'plugins', 'synced'))).toEqual(synced)
    expect(tree(join(dir, 'plugins', 'store'))).toEqual(storeTree)
    expect(fs.existsSync(join(dir, '.credentials.json'))).toBe(false)
  })

  it('carries a plugin without a marketplace entry with its binding', async () => {
    const dir = homeFolder()
    const id = 'slack@anthropic-plugin-directory'
    const entry = join(dir, 'plugins', 'cache', 'anthropic-plugin-directory', 'slack', '1.0.0')
    writeJson(join(entry, '.claude-plugin', 'plugin.json'), { name: 'slack' })
    writeJson(join(dir, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [id]: [{ scope: 'user', installPath: entry, version: '1.0.0', directoryRepositoryKey: 'slack' }] } })
    writeJson(join(dir, 'plugins', 'plugin-directory-bindings.json'), { bindings: { [id]: { repositoryKey: 'slack' }, 'gone@anthropic-plugin-directory': { repositoryKey: 'gone' } } })
    writeJson(join(dir, 'settings.json'), { enabledPlugins: { [id]: true } })

    await restoreClaudePlugins(input())
    const sub = subFolder('sub-a')
    expect(installedOf(sub)[id]).toEqual([{ scope: 'user', installPath: join(sub, 'plugins', 'cache', 'anthropic-plugin-directory', 'slack', '1.0.0'), version: '1.0.0', directoryRepositoryKey: 'slack' }])
    expect(readJson(join(sub, 'plugins', 'plugin-directory-bindings.json'))).toEqual({ bindings: { [id]: { repositoryKey: 'slack' } } })
    expect(fs.existsSync(join(sub, 'plugins', 'known_marketplaces.json'))).toBe(false)
    expect(enabledOf(sub)).toEqual({ [id]: true })
  })
})

describe('a plugin or file that cannot be carried', () => {
  it('skips a plugin whose cache entry is missing, journals it, and carries the others', async () => {
    oldPlugins(homeFolder(), THREE)
    fs.rmSync(join(homeFolder(), 'plugins', 'cache', OFFICIAL, 'lint'), { recursive: true })
    const report = await restoreClaudePlugins(input())
    expect(report?.skipped).toContainEqual({ subscription: 'sub-a', what: `lint@${OFFICIAL}`, why: expect.stringContaining('cache entry') })
    expect(Object.keys(installedOf(subFolder('sub-a'))).sort()).toEqual([`format@${OFFICIAL}`, `review@${OFFICIAL}`])
    expect(enabledOf(subFolder('sub-a'))).toEqual({ [`review@${OFFICIAL}`]: true, [`format@${OFFICIAL}`]: true })
    expect(journalOf(run())).toContainEqual(expect.objectContaining({ skipped: `lint@${OFFICIAL}`, subscription: 'sub-a' }))
    expect((await store.read()).done).toEqual([PLUGIN_RESTORE_STEP])
    expect(pluginRestoreLines(report ?? { run: null, carried: [], skipped: [] }).some((line) => line.startsWith(`plugins: lint@${OFFICIAL} not carried into sub-a`))).toBe(true)
  })

  it('carries the plugins of a marketplace whose folder is missing, without its entry', async () => {
    oldPlugins(homeFolder(), THREE)
    fs.rmSync(join(homeFolder(), 'plugins', 'marketplaces'), { recursive: true })
    const report = await restoreClaudePlugins(input())
    expect(Object.keys(installedOf(subFolder('sub-a'))).sort()).toEqual([`format@${OFFICIAL}`, `lint@${OFFICIAL}`, `review@${OFFICIAL}`])
    expect(fs.existsSync(join(subFolder('sub-a'), 'plugins', 'known_marketplaces.json'))).toBe(false)
    expect(report?.skipped).toContainEqual({ subscription: 'sub-a', what: `marketplace ${OFFICIAL}`, why: expect.any(String) })
    expect(journalOf(run())).toContainEqual(expect.objectContaining({ noMarketplace: OFFICIAL, subscription: 'sub-a' }))
  })

  it('leaves a folder whose installed_plugins.json is broken alone, byte for byte', async () => {
    oldPlugins(homeFolder(), THREE)
    const broken = join(subFolder('sub-a'), 'plugins', 'installed_plugins.json')
    fs.mkdirSync(join(broken, '..'), { recursive: true })
    fs.writeFileSync(broken, '{ "version": 2, "plugins": {')
    const report = await restoreClaudePlugins(input())
    expect(fs.readFileSync(broken, 'utf8')).toBe('{ "version": 2, "plugins": {')
    expect(fs.existsSync(join(subFolder('sub-a'), 'plugins', 'cache'))).toBe(false)
    expect(fs.existsSync(join(subFolder('sub-a'), 'settings.json'))).toBe(false)
    expect(report?.skipped).toContainEqual({ subscription: 'sub-a', what: broken, why: expect.any(String) })
    expect(report?.carried.map((one) => one.subscription)).toEqual(['sub-b'])
  })

  it('writes the installs of a folder whose settings.json is broken, without the enabling', async () => {
    oldPlugins(homeFolder(), THREE)
    const settings = join(subFolder('sub-a'), 'settings.json')
    fs.mkdirSync(subFolder('sub-a'), { recursive: true })
    fs.writeFileSync(settings, '[1, 2')
    const report = await restoreClaudePlugins(input())
    expect(Object.keys(installedOf(subFolder('sub-a')))).toHaveLength(3)
    expect(fs.readFileSync(settings, 'utf8')).toBe('[1, 2')
    expect(report?.skipped).toContainEqual({ subscription: 'sub-a', what: settings, why: expect.any(String) })
  })

  it('makes no subscription folder when nothing is written into it', async () => {
    oldPlugins(homeFolder(), { review: true })
    fs.rmSync(join(homeFolder(), 'plugins', 'cache'), { recursive: true })
    await restoreClaudePlugins(input())
    expect(fs.existsSync(subFolder('sub-a'))).toBe(false)
  })

  it('takes away on a failed copy only the folders it made, journaling each copy it removes', async () => {
    oldPlugins(homeFolder(), { review: true })
    secondInstall()
    fs.mkdirSync(join(subFolder('sub-a'), 'plugins', 'cache', OFFICIAL), { recursive: true })
    const failing = join(homeFolder(), 'plugins', 'cache', OFFICIAL, 'review', '2.0.0')
    const report = await restoreClaudePlugins(input({
      copy: (from, to) => {
        if (from === failing) throw new Error('disk full')
        fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })
      },
    }))
    expect(report?.skipped).toContainEqual({ subscription: 'sub-a', what: `review@${OFFICIAL}`, why: expect.stringContaining('disk full') })
    // sub-a had plugins/cache/<marketplace> already: it stays; sub-b gets no plugins/ at all.
    expect(fs.readdirSync(join(subFolder('sub-a'), 'plugins', 'cache', OFFICIAL))).toEqual([])
    expect(fs.existsSync(join(subFolder('sub-b'), 'plugins'))).toBe(false)
    expect(journalOf(run())).toContainEqual({ removed: join(subFolder('sub-a'), 'plugins', 'cache', OFFICIAL, 'review', '1.0.0') })
  })

  it('takes away a copy an interrupted run made of a plugin the next run skips', async () => {
    oldPlugins(homeFolder(), { review: true })
    secondInstall()
    class FailingStore extends SkillStore {
      override update(): Promise<SpaceSkills> { return Promise.reject(new Error('store is read-only')) }
    }
    await expect(restoreClaudePlugins(input({ store: new FailingStore(store.file), subscriptions: [{ id: 'sub-a', cli: 'claude' }] }))).rejects.toThrow('store is read-only')
    // As if the run had stopped after its copies, before installed_plugins.json; then a cache entry went.
    fs.rmSync(join(subFolder('sub-a'), 'plugins', 'installed_plugins.json'))
    fs.rmSync(join(homeFolder(), 'plugins', 'cache', OFFICIAL, 'review', '2.0.0'), { recursive: true })
    const report = await restoreClaudePlugins(input({ subscriptions: [{ id: 'sub-a', cli: 'claude' }] }))
    expect(report?.skipped).toContainEqual({ subscription: 'sub-a', what: `review@${OFFICIAL}`, why: expect.stringContaining('2.0.0') })
    expect(fs.existsSync(join(subFolder('sub-a'), 'plugins', 'cache', OFFICIAL, 'review', '1.0.0'))).toBe(false)
    expect(journalOf(run())).toContainEqual({ removed: join(subFolder('sub-a'), 'plugins', 'cache', OFFICIAL, 'review', '1.0.0') })
  })

  it('logs nothing of an open run while there is no Claude subscription', async () => {
    oldPlugins(homeFolder(), { review: true })
    class FailingStore extends SkillStore {
      override update(): Promise<SpaceSkills> { return Promise.reject(new Error('store is read-only')) }
    }
    await expect(restoreClaudePlugins(input({ store: new FailingStore(store.file) }))).rejects.toThrow('store is read-only')
    const report = await restoreClaudePlugins(input({ subscriptions: [] }))
    expect(pluginRestoreLines(report ?? { run: null, carried: [], skipped: [] })).toEqual([])
  })

  it('copies none of a plugin\'s installs when the cache entry of one is missing', async () => {
    oldPlugins(homeFolder(), { review: true })
    const file = join(homeFolder(), 'plugins', 'installed_plugins.json')
    const installed = readJson(file) as { version: 2; plugins: Record<string, Array<Record<string, unknown>>> }
    const [first] = installed.plugins[`review@${OFFICIAL}`]
    installed.plugins[`review@${OFFICIAL}`] = [first, { ...first, scope: 'project', projectPath: '/work/app', version: '2.0.0', installPath: join(homeFolder(), 'plugins', 'cache', OFFICIAL, 'review', '2.0.0') }]
    writeJson(file, installed)
    const report = await restoreClaudePlugins(input())
    expect(report?.skipped).toContainEqual({ subscription: 'sub-a', what: `review@${OFFICIAL}`, why: expect.stringContaining('2.0.0') })
    expect(fs.existsSync(join(subFolder('sub-a'), 'plugins', 'cache', OFFICIAL, 'review'))).toBe(false)
  })

  it('takes a merged field that is null as empty, and names a field that is not an object', async () => {
    oldPlugins(homeFolder(), { review: true })
    writeJson(join(subFolder('sub-a'), 'settings.json'), { model: 'opus', enabledPlugins: null })
    writeJson(join(subFolder('sub-b'), 'settings.json'), { enabledPlugins: ['review'] })
    const report = await restoreClaudePlugins(input())
    expect(readJson(join(subFolder('sub-a'), 'settings.json'))).toEqual({ model: 'opus', enabledPlugins: { [`review@${OFFICIAL}`]: true } })
    expect(readJson(join(subFolder('sub-b'), 'settings.json'))).toEqual({ enabledPlugins: ['review'] })
    expect(report?.skipped).toContainEqual({ subscription: 'sub-b', what: join(subFolder('sub-b'), 'settings.json'), why: expect.stringContaining('its enabledPlugins is not a JSON object') })
  })

  it('leaves no half copy and no entry of a plugin whose copy fails half-way', async () => {
    oldPlugins(homeFolder(), THREE)
    const failing = join(homeFolder(), 'plugins', 'cache', OFFICIAL, 'review', '1.0.0')
    const report = await restoreClaudePlugins(input({
      copy: (from, to) => {
        if (from === failing) {
          fs.mkdirSync(to, { recursive: true })
          fs.writeFileSync(join(to, 'half'), 'cut off')
          throw new Error('disk full')
        }
        fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })
      },
    }))
    for (const sub of ['sub-a', 'sub-b']) {
      expect(restoringIn(subFolder(sub))).toEqual([])
      expect(fs.existsSync(join(subFolder(sub), 'plugins', 'cache', OFFICIAL, 'review'))).toBe(false)
      expect(Object.keys(installedOf(subFolder(sub))).sort()).toEqual([`format@${OFFICIAL}`, `lint@${OFFICIAL}`])
      expect(enabledOf(subFolder(sub))).toEqual({ [`lint@${OFFICIAL}`]: false, [`format@${OFFICIAL}`]: true })
    }
    expect(report?.skipped).toContainEqual({ subscription: 'sub-a', what: `review@${OFFICIAL}`, why: expect.stringContaining('disk full') })
  })

  it('sets no marker when the store fails; the next start completes in the same run folder', async () => {
    oldPlugins(agentFolder('atlas'), { review: true })
    class FailingStore extends SkillStore {
      override update(): Promise<SpaceSkills> { return Promise.reject(new Error('store is read-only')) }
    }
    const failing = new FailingStore(store.file)
    const agents = [agent('atlas', ['main'])]
    await expect(restoreClaudePlugins(input({ store: failing, agents }))).rejects.toThrow('store is read-only')
    expect((await store.read()).done).toEqual([])
    expect(journalOf(run())).toContainEqual({ failed: 'store is read-only' })

    const report = await restoreClaudePlugins(input({ agents, now: () => new Date('2026-12-12T08:00:00.000Z') }))
    expect(report?.run).toBe(run())
    expect(fs.readdirSync(runsDir())).toEqual(['20261211T080000000Z'])
    expect(installedOf(subFolder('sub-a'))[`review@${OFFICIAL}`]).toHaveLength(1)
    expect(enabledOf(subFolder('sub-a'))).toEqual({ [`review@${OFFICIAL}`]: true })
    const state = await store.read()
    expect(state.done).toEqual([PLUGIN_RESTORE_STEP])
    expect(state.skills[`ccplugin:review@${OFFICIAL}`]).toEqual({ on: ['main'], newSpaces: false })
    expect(journalOf(run()).at(-1)).toEqual({ mark: 'done' })
  })
})
