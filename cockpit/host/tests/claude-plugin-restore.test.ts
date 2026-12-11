import { describe, it, expect } from 'vitest'
import { join } from 'node:path'
import {
  PLUGIN_RESTORE_STEP, cacheTailOf, marketplaceDirOf, pluginRestoreDone, pluginRestorePending, pluginRestorePlan, rewritten, rewrittenMarketplace,
  type PluginSourceFolder, type PluginTargetFolder,
} from '../src/domain/claude-plugin-restore.js'
import { RESTORE_STEPS, type RestoreAgent, type RestoreSpaces } from '../src/domain/skill-restore.js'
import { emptySpaceSkills, type SpaceSkills } from '../src/domain/space-skills.js'

// The one-time carry of the Claude Code plugins of the old folders into the Claude subscription folders
// (domain/claude-plugin-restore.ts): where an install's cache entry and a marketplace's folder sit below the folder they
// were read from, which subscription folder gets which plugin (the first in the restore's order wins), what a folder
// has already stays as it is, and the record that keeps an agent's plugin on only in that agent's spaces.

const spaces: RestoreSpaces = { bySubscription: { 'sub-a': ['main', 'work'], 'sub-b': ['life'], 'sub-x': ['main'] } }
const atlas: RestoreAgent = { id: 'atlas', skills: 'all', spaces: ['main', 'work'] }
const sachi: RestoreAgent = { id: 'sachi', skills: 'all', spaces: ['life'] }
const ebisu: RestoreAgent = { id: 'ebisu', skills: 'all', spaces: [] }
const agents = [atlas, sachi, ebisu]

const install = (dir: string, id: string, version: string, more: Record<string, unknown> = {}) => {
  const [name, marketplace] = id.split('@')
  return { scope: 'user', installPath: join(dir, 'plugins', 'cache', marketplace, name, version), version, ...more }
}
const marketplace = (dir: string, name: string) => ({ source: { source: 'github', repo: `owner/${name}` }, installLocation: join(dir, 'plugins', 'marketplaces', name) })

const folder = (dir: string, source: PluginSourceFolder['source'], ids: Record<string, string>, more: Partial<PluginSourceFolder> = {}): PluginSourceFolder => ({
  dir,
  source,
  installs: Object.fromEntries(Object.entries(ids).map(([id, version]) => [id, [install(dir, id, version)]])),
  enabled: Object.fromEntries(Object.keys(ids).map((id) => [id, true])),
  marketplaces: Object.fromEntries([...new Set(Object.keys(ids).map((id) => id.split('@')[1]))].map((name) => [name, marketplace(dir, name)])),
  bindings: {},
  ...more,
})
const fromAgent = (agent: string, ids: Record<string, string>, more: Partial<PluginSourceFolder> = {}) =>
  folder(join('/home', 'agents', agent, 'claude-config'), { kind: 'agent', agent }, ids, more)
const fromHome = (ids: Record<string, string>, more: Partial<PluginSourceFolder> = {}) => folder(join('/home', 'claude-config'), { kind: 'home' }, ids, more)

const target = (subscription: string, more: Partial<PluginTargetFolder> = {}): PluginTargetFolder => ({
  subscription, cli: 'claude', dir: join('/home', 'subscriptions', subscription, 'claude-config'), installs: [], marketplaces: [], bindings: [], enabled: [], ...more,
})
const plan = (sources: PluginSourceFolder[], targets: PluginTargetFolder[], state: SpaceSkills = emptySpaceSkills()) => pluginRestorePlan(sources, targets, agents, spaces, state)
const idsIn = (result: ReturnType<typeof plan>) => Object.fromEntries(result.targets.map((one) => [one.subscription, one.plugins.map((plugin) => plugin.id)]))

describe('where an install\'s cache entry sits', () => {
  it('takes the segments after the last plugins/cache/, with either separator', () => {
    expect(cacheTailOf('/home/agents/atlas/claude-config/plugins/cache/official/review/1.0.0')).toEqual(['official', 'review', '1.0.0'])
    expect(cacheTailOf('C:\\Users\\me\\.eml-cockpit\\claude-config\\plugins\\cache\\official\\review\\1.0.0')).toEqual(['official', 'review', '1.0.0'])
    expect(cacheTailOf('/x/plugins/cache/old/plugins/cache/official/review/2.0.0')).toEqual(['official', 'review', '2.0.0'])
  })

  it('reads a path recorded under another folder by its tail: the stale prefix does not count', () => {
    expect(cacheTailOf('/home/claude-config/plugins/cache/official/review/1.0.0')).toEqual(cacheTailOf('/home/agents/atlas/claude-config/plugins/cache/official/review/1.0.0'))
  })

  it('gives null for a path without plugins/cache/, an empty tail, or a segment that is empty, . or ..', () => {
    expect(cacheTailOf('/work/my-plugin')).toBeNull()
    expect(cacheTailOf('/home/claude-config/plugins/cache')).toBeNull()
    expect(cacheTailOf('/home/claude-config/plugins/cache/')).toBeNull()
    expect(cacheTailOf('/home/claude-config/plugins/cache/official/../../../etc')).toBeNull()
    expect(cacheTailOf('/home/claude-config/plugins/cache/official/./review')).toBeNull()
    expect(cacheTailOf('/home/claude-config/plugins/cache/official//review')).toBeNull()
  })

  it('reads a marketplace\'s folder after plugins/marketplaces/ the same way', () => {
    expect(marketplaceDirOf('/home/claude-config/plugins/marketplaces/official')).toEqual(['official'])
    expect(marketplaceDirOf('C:\\home\\claude-config\\plugins\\marketplaces\\official')).toEqual(['official'])
    expect(marketplaceDirOf('/work/my-marketplace')).toBeNull()
    expect(marketplaceDirOf('/home/claude-config/plugins/marketplaces/..')).toBeNull()
  })
})

describe('the paths written into a subscription folder', () => {
  it('an install below plugins/marketplaces/ points into the target folder\'s copy of that marketplace', () => {
    const into = join('/home', 'subscriptions', 'sub-a', 'claude-config')
    const carried = { scope: 'user', installPath: '/home/claude-config/plugins/marketplaces/official/plugins/review', version: '1.0.0' }
    expect(rewritten(carried, into)).toEqual({ ...carried, installPath: join(into, 'plugins', 'marketplaces', 'official', 'plugins', 'review') })
  })

  it('reads an install below plugins/marketplaces/ by its marketplace path, not as kept in place', () => {
    const source = fromHome({})
    source.installs['review@official'] = [{ scope: 'user', installPath: join(source.dir, 'plugins', 'marketplaces', 'official', 'plugins', 'review'), version: '1.0.0' }]
    const [carried] = plan([source], [target('sub-a')]).targets[0].plugins
    expect(carried.installs.map((one) => [one.cache, one.marketplace])).toEqual([[null, ['official', 'plugins', 'review']]])
  })

  it('an install below plugins/cache/ points into the target folder; one elsewhere stays as it was', () => {
    const into = join('/home', 'subscriptions', 'sub-a', 'claude-config')
    const carried = { scope: 'user', installPath: '/home/claude-config/plugins/cache/official/review/1.0.0', version: '1.0.0', gitCommitSha: 'abc' }
    expect(rewritten(carried, into)).toEqual({ ...carried, installPath: join(into, 'plugins', 'cache', 'official', 'review', '1.0.0') })
    const inPlace = { scope: 'user', installPath: '/work/my-plugin', version: '0.1.0' }
    expect(rewritten(inPlace, into)).toEqual(inPlace)
  })

  it('a marketplace below plugins/marketplaces/ points into the target folder; a directory source stays', () => {
    const into = join('/home', 'subscriptions', 'sub-a', 'claude-config')
    const entry = { source: { source: 'github', repo: 'owner/official' }, installLocation: '/home/claude-config/plugins/marketplaces/official', lastUpdated: 'then' }
    expect(rewrittenMarketplace(entry, into)).toEqual({ ...entry, installLocation: join(into, 'plugins', 'marketplaces', 'official') })
    const local = { source: { source: 'directory', path: '/work/market' }, installLocation: '/work/market' }
    expect(rewrittenMarketplace(local, into)).toEqual(local)
  })
})

describe('which subscription folder gets which plugin', () => {
  it('a plugin of the old home folder goes to every Claude subscription folder', () => {
    expect(idsIn(plan([fromHome({ 'review@official': '1.0.0' })], [target('sub-a'), target('sub-b')]))).toEqual({ 'sub-a': ['review@official'], 'sub-b': ['review@official'] })
  })

  it('an agent\'s plugin goes only to the subscriptions its spaces run on', () => {
    const result = plan([fromAgent('sachi', { 'invoice@official': '1.0.0' })], [target('sub-a'), target('sub-b')])
    expect(idsIn(result)).toEqual({ 'sub-a': [], 'sub-b': ['invoice@official'] })
  })

  it('an agent in no space gives its plugins to every folder', () => {
    expect(idsIn(plan([fromAgent('ebisu', { 'tidy@official': '1.0.0' })], [target('sub-a'), target('sub-b')]))).toEqual({ 'sub-a': ['tidy@official'], 'sub-b': ['tidy@official'] })
  })

  it('a Codex subscription is never a target, and a subscription folder is never a source', () => {
    const sub: PluginSourceFolder = { ...fromHome({ 'mine@official': '1.0.0' }), source: { kind: 'subscription', subscription: 'sub-a' } }
    const result = plan([fromHome({ 'review@official': '1.0.0' }), sub], [target('sub-a'), target('sub-x', { cli: 'codex' })])
    expect(idsIn(result)).toEqual({ 'sub-a': ['review@official'] })
  })

  it('the first source in the restore\'s order gives all its installs; a later version is not looked at', () => {
    const result = plan([fromAgent('atlas', { 'review@official': '1.0.0' }), fromHome({ 'review@official': '2.0.0' })], [target('sub-a'), target('sub-b')])
    const [subA, subB] = result.targets
    expect(subA.plugins).toEqual([expect.objectContaining({ id: 'review@official', from: join('/home', 'agents', 'atlas', 'claude-config') })])
    expect(subA.plugins[0].installs.map((one) => one.cache)).toEqual([['official', 'review', '1.0.0']])
    expect(subB.plugins).toEqual([expect.objectContaining({ id: 'review@official', from: join('/home', 'claude-config') })])
    expect(subB.plugins[0].installs.map((one) => one.cache)).toEqual([['official', 'review', '2.0.0']])
  })

  it('skips an id that is not a plugin id and a plugin without installs', () => {
    const source = fromHome({ 'review@official': '1.0.0' })
    source.installs['bad id@official'] = [install(source.dir, 'bad id@official', '1.0.0')]
    source.installs['nomarket'] = [install(source.dir, 'nomarket@x', '1.0.0')]
    source.installs['empty@official'] = []
    const result = plan([source], [target('sub-a')])
    expect(idsIn(result)).toEqual({ 'sub-a': ['review@official'] })
    expect(result.skipped.map((one) => one.id).sort()).toEqual(['bad id@official', 'empty@official', 'nomarket'])
  })
})

describe('what a subscription folder has already', () => {
  it('an id it has installed is left entirely: no install, no enabling, no binding', () => {
    const source = fromHome({ 'review@official': '1.0.0', 'lint@official': '1.0.0' }, { bindings: { 'review@official': { repositoryKey: 'k' } } })
    const result = plan([source], [target('sub-a', { installs: ['review@official'] })])
    expect(result.targets[0].plugins.map((one) => one.id)).toEqual(['lint@official'])
  })

  it('a marketplace, a binding or an enabled key it has stays as it is', () => {
    const source = fromHome({ 'review@official': '1.0.0' }, { bindings: { 'review@official': { repositoryKey: 'k' } } })
    const kept = plan([source], [target('sub-a', { marketplaces: ['official'], bindings: ['review@official'], enabled: ['review@official'] })]).targets[0]
    expect(kept.plugins).toEqual([expect.objectContaining({ id: 'review@official', enabled: null, binding: null })])
    expect(kept.marketplaces).toEqual([])
    const fresh = plan([source], [target('sub-a')]).targets[0]
    expect(fresh.plugins).toEqual([expect.objectContaining({ id: 'review@official', enabled: true, binding: { repositoryKey: 'k' } })])
    expect(fresh.marketplaces).toEqual([{ name: 'official', from: source.dir, entry: source.marketplaces.official, dir: ['official'] }])
  })
})

describe('the enabling carried', () => {
  it('carries true and false, and no key of a plugin that is not installed', () => {
    const source = fromHome({ 'review@official': '1.0.0', 'lint@official': '1.0.0' }, { enabled: { 'review@official': true, 'lint@official': false, 'gone@official': true } })
    const result = plan([source], [target('sub-a')]).targets[0]
    expect(result.plugins.map((one) => [one.id, one.enabled])).toEqual([['review@official', true], ['lint@official', false]])
  })

  it('carries a plugin without an enabled key as one without enabling', () => {
    const source = fromHome({ 'review@official': '1.0.0' }, { enabled: { 'review@official': 'yes' } })
    expect(plan([source], [target('sub-a')]).targets[0].plugins[0].enabled).toBeNull()
  })

  it('keeps a project-scope install with its projectPath', () => {
    const source = fromHome({})
    source.installs['review@official'] = [install(source.dir, 'review@official', '1.0.0', { scope: 'project', projectPath: '/work/app' })]
    const [carried] = plan([source], [target('sub-a')]).targets[0].plugins
    expect(carried.installs.map((one) => one.install)).toEqual([expect.objectContaining({ scope: 'project', projectPath: '/work/app' })])
  })

  it('carries a plugin without a marketplace entry without one, with its binding', () => {
    const source = fromHome({ 'slack@anthropic-plugin-directory': '1.0.0' }, { marketplaces: {}, bindings: { 'slack@anthropic-plugin-directory': { repositoryKey: 'slack' } } })
    const result = plan([source], [target('sub-a')]).targets[0]
    expect(result.plugins).toEqual([expect.objectContaining({ id: 'slack@anthropic-plugin-directory', binding: { repositoryKey: 'slack' } })])
    expect(result.marketplaces).toEqual([])
  })
})

describe('the record of an agent\'s plugin', () => {
  it('counts an agent whose install is of project or local scope as having it enabled', () => {
    const source = fromAgent('atlas', {}, { enabled: {} })
    source.installs['review@official'] = [install(source.dir, 'review@official', '1.0.0', { scope: 'project', projectPath: '/work/app' })]
    source.marketplaces.official = marketplace(source.dir, 'official')
    expect(plan([source], [target('sub-a')]).records).toEqual({ 'ccplugin:review@official': { on: ['main', 'work'], newSpaces: false } })
  })

  it('takes an explicit false in the agent\'s settings as off, even with a project install', () => {
    const source = fromAgent('atlas', {}, { enabled: { 'review@official': false } })
    source.installs['review@official'] = [install(source.dir, 'review@official', '1.0.0', { scope: 'project', projectPath: '/work/app' })]
    source.marketplaces.official = marketplace(source.dir, 'official')
    expect(plan([source], [target('sub-a')]).records).toEqual({ 'ccplugin:review@official': { on: [], newSpaces: false } })
  })

  it('keeps a plugin only agents with spaces had on in the spaces of those that had it enabled', () => {
    const result = plan([
      fromAgent('atlas', { 'review@official': '1.0.0' }),
      fromAgent('sachi', { 'review@official': '1.0.0' }, { enabled: { 'review@official': false } }),
    ], [target('sub-a'), target('sub-b')])
    expect(result.records).toEqual({ 'ccplugin:review@official': { on: ['main', 'work'], newSpaces: false } })
  })

  it('writes none when the old home folder has it too, when a record exists, or when a subscription folder had it', () => {
    expect(plan([fromAgent('atlas', { 'review@official': '1.0.0' }), fromHome({ 'review@official': '1.0.0' })], [target('sub-a')]).records).toEqual({})
    const state: SpaceSkills = { ...emptySpaceSkills(), skills: { 'ccplugin:review@official': { on: ['life'], newSpaces: true } } }
    expect(plan([fromAgent('atlas', { 'review@official': '1.0.0' })], [target('sub-a')], state).records).toEqual({})
    expect(plan([fromAgent('atlas', { 'review@official': '1.0.0' })], [target('sub-a'), target('sub-b', { installs: ['review@official'] })]).records).toEqual({})
  })

  it('writes none when an agent that had it runs in no space', () => {
    expect(plan([fromAgent('atlas', { 'review@official': '1.0.0' }), fromAgent('ebisu', { 'review@official': '1.0.0' })], [target('sub-a')]).records).toEqual({})
  })
})

describe('the marker', () => {
  it('is its own step beside the skill restore\'s, and marking it twice is the same state', () => {
    expect(RESTORE_STEPS).not.toContain(PLUGIN_RESTORE_STEP)
    const skillsDone: SpaceSkills = { ...emptySpaceSkills(), done: [...RESTORE_STEPS] }
    expect(pluginRestorePending(skillsDone)).toBe(true)
    const once = pluginRestoreDone(skillsDone)
    expect(once.done).toEqual([...RESTORE_STEPS, PLUGIN_RESTORE_STEP])
    expect(pluginRestorePending(once)).toBe(false)
    expect(pluginRestoreDone(once)).toBe(once)
  })
})
