import * as path from 'node:path'
import type { ProviderId } from './agent-provider.js'
import type { RestoreAgent, RestoreSource, RestoreSpaces } from './skill-restore.js'
import { parseSkillId, type SkillRecord, type SpaceSkills } from './space-skills.js'

/**
 * The one-time carry of the Claude Code plugins an older cockpit kept in the old folders into the Claude subscription
 * folders, which start with none: the folders the skill restore reads (an agent's own and account folders, the logins
 * it was made on, the old home folders and the logins no agent names), in its order, never a subscription folder, so
 * nothing crosses between accounts. Each plugin of the old home folder goes to every Claude subscription folder; an
 * agent's to the Claude subscriptions its spaces run on, or to every folder when it runs in no space. Per folder the
 * first source in that order that has a plugin gives all its installs; what a folder has already (an install, a
 * marketplace, a binding, an enabledPlugins key) stays. An agent's plugin gets a record (domain/space-skills.ts) that
 * keeps it on only in the spaces of the agents that had it enabled (or installed for a project), so it does not turn on in another agent's spaces on
 * the same subscription. Run once, marked by PLUGIN_RESTORE_STEP, by infrastructure/plugins/claude-plugin-restore.ts.
 *
 * Recorded paths are often stale (written under a folder that has moved since), so an install's cache entry and a
 * marketplace's folder (and an install inside a marketplace's clone) are found by their path below plugins/cache/ or
 * plugins/marketplaces/ inside the folder read;
 * a path without one lies outside any config folder and is kept as it is.
 *
 * Domain layer: rules only, no I/O.
 */

/** The marker in skills.json `done` that says the plugins were carried; apart from RESTORE_STEPS, so each runs once. */
export const PLUGIN_RESTORE_STEP = 'restore:0.28-plugins'

/** One old folder as read: its plugin state, each part tolerantly (anything of another shape is none). */
export interface PluginSourceFolder {
  dir: string
  /** Under which source the skill restore reads it; one of a subscription is never taken. */
  source: RestoreSource
  /** plugins/installed_plugins.json (version 2) `plugins`: id → its installs. */
  installs: Record<string, unknown>
  /** settings.json `enabledPlugins`. */
  enabled: Record<string, unknown>
  /** plugins/known_marketplaces.json: name → entry. */
  marketplaces: Record<string, unknown>
  /** plugins/plugin-directory-bindings.json `bindings`: id → binding. */
  bindings: Record<string, unknown>
}

/** A subscription folder as it was before the carry: the keys it has, each kept. */
export interface PluginTargetFolder {
  subscription: string
  cli: ProviderId
  dir: string
  installs: string[]
  marketplaces: string[]
  bindings: string[]
  enabled: string[]
}

/**
 * An install carried: as recorded, with where it sits in a config folder: its cache entry below plugins/cache/, else
 * its folder below plugins/marketplaces/ (in a marketplace's clone, which is copied with it). Neither: it lies outside
 * any config folder and is kept as it is, nothing copied.
 */
export interface PluginInstall {
  install: Record<string, unknown>
  cache: string[] | null
  marketplace: string[] | null
}

export interface PluginCarried {
  id: string
  /** The folder it is carried from. */
  from: string
  installs: PluginInstall[]
  /** Its enabledPlugins value to write; null: none (the source has none, or the folder has a key of its own). */
  enabled: boolean | null
  /** Its binding to write; null: none. */
  binding: Record<string, unknown> | null
}

export interface MarketplaceCarried {
  name: string
  from: string
  entry: Record<string, unknown>
  /** Its folder below plugins/marketplaces/ (null: kept as it is, nothing copied). */
  dir: string[] | null
}

export interface PluginTargetPlan {
  subscription: string
  dir: string
  plugins: PluginCarried[]
  marketplaces: MarketplaceCarried[]
}

export interface PluginRestorePlan {
  targets: PluginTargetPlan[]
  /** Plugins not carried from a source: an id that is not a plugin's, no install. */
  skipped: Array<{ id: string; from: string; why: string }>
  /** The records to write, by skill id: none for an id that has one. */
  records: Record<string, SkillRecord>
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Whether a source had a plugin enabled: its settings.json enables it, or it has an install of scope project or local,
 * which Claude Code loads in that project (as the catalogue's enabledSomewhere takes it); never when its settings.json
 * turns it off.
 */
const enabledIn = (source: PluginSourceFolder, id: string): boolean =>
  source.enabled[id] !== false
  && (source.enabled[id] === true || installsOf(source.installs[id]).some(({ install }) => install.scope === 'project' || install.scope === 'local'))

/** The segments of a path after the last `<a>/<b>/` (either separator); null when there are none or one is empty, '.' or '..'. */
function tailAfter(file: string, a: string, b: string): string[] | null {
  const parts = file.split(/[\\/]/)
  let at = -1
  for (let i = parts.length - 2; i >= 0; i--) if (parts[i] === a && parts[i + 1] === b) { at = i + 2; break }
  if (at < 0) return null
  const tail = parts.slice(at)
  return tail.length > 0 && tail.every((part) => part !== '' && part !== '.' && part !== '..') ? tail : null
}

/** Where an install's cache entry sits below plugins/cache/, or null. */
export const cacheTailOf = (installPath: string): string[] | null => tailAfter(installPath, 'plugins', 'cache')

/** Where a marketplace's folder sits below plugins/marketplaces/, or null. */
export const marketplaceDirOf = (installLocation: string): string[] | null => tailAfter(installLocation, 'plugins', 'marketplaces')

/** Where an install sits in a config folder: below plugins/cache/, else below plugins/marketplaces/. */
function placeOf(install: Record<string, unknown>): Pick<PluginInstall, 'cache' | 'marketplace'> {
  if (typeof install.installPath !== 'string') return { cache: null, marketplace: null }
  const cache = cacheTailOf(install.installPath)
  return { cache, marketplace: cache ? null : marketplaceDirOf(install.installPath) }
}

/**
 * An install as it is written into `targetDir`: its installPath in that folder's cache or marketplace folder, one
 * outside any config folder as it was.
 */
export function rewritten(install: Record<string, unknown>, targetDir: string): Record<string, unknown> {
  const { cache, marketplace } = placeOf(install)
  if (cache) return { ...install, installPath: path.join(targetDir, 'plugins', 'cache', ...cache) }
  if (marketplace) return { ...install, installPath: path.join(targetDir, 'plugins', 'marketplaces', ...marketplace) }
  return install
}

/** A marketplace entry as it is written into `targetDir`: its installLocation in that folder, one elsewhere as it was. */
export function rewrittenMarketplace(entry: Record<string, unknown>, targetDir: string): Record<string, unknown> {
  const tail = typeof entry.installLocation === 'string' ? marketplaceDirOf(entry.installLocation) : null
  return tail ? { ...entry, installLocation: path.join(targetDir, 'plugins', 'marketplaces', ...tail) } : entry
}

/** The installs of a plugin as read: each object of its list, with its cache entry's path. */
const installsOf = (value: unknown): PluginInstall[] =>
  (Array.isArray(value) ? value : []).filter(isObject).map((install) => ({ install, ...placeOf(install) }))

/**
 * What the carry does (`sources` in the restore's order, `targets` the subscription folders as they were): per Claude
 * subscription folder the plugins it gets, each from the first source that goes to it and has it, with the
 * marketplaces they need that it lacks; and the records for the plugins only agents with spaces had, that no
 * subscription folder had and that have none. Pure.
 */
export function pluginRestorePlan(sources: PluginSourceFolder[], targets: PluginTargetFolder[], agents: RestoreAgent[], spaces: RestoreSpaces, state: SpaceSkills): PluginRestorePlan {
  const skipped: PluginRestorePlan['skipped'] = []
  // What each source offers: its valid plugins with installs; the others skipped once.
  const offered = sources.filter((source) => source.source.kind !== 'subscription').map((source) => {
    const plugins = Object.entries(source.installs).flatMap(([id, value]): Array<{ id: string; installs: PluginInstall[] }> => {
      if (!parseSkillId(`ccplugin:${id}`)) { skipped.push({ id, from: source.dir, why: 'it is not a plugin id (<name>@<marketplace>)' }); return [] }
      const installs = installsOf(value)
      if (installs.length === 0) { skipped.push({ id, from: source.dir, why: 'it has no install' }); return [] }
      return [{ id, installs }]
    })
    return { source, plugins }
  })
  const agentOf = (id: string) => agents.find((agent) => agent.id === id)
  const goesTo = (source: RestoreSource, subscription: string): boolean => {
    if (source.kind !== 'agent') return true
    const own = agentOf(source.agent)?.spaces ?? []
    return own.length === 0 || (spaces.bySubscription[subscription] ?? []).some((space) => own.includes(space))
  }
  const planned = targets.filter((one) => one.cli === 'claude').map((target): PluginTargetPlan => {
    const out: PluginTargetPlan = { subscription: target.subscription, dir: target.dir, plugins: [], marketplaces: [] }
    for (const { source, plugins } of offered) {
      if (!goesTo(source.source, target.subscription)) continue
      for (const { id, installs } of plugins) {
        if (target.installs.includes(id) || out.plugins.some((one) => one.id === id)) continue
        const enabled = source.enabled[id]
        const binding = source.bindings[id]
        out.plugins.push({
          id,
          from: source.dir,
          installs,
          enabled: typeof enabled === 'boolean' && !target.enabled.includes(id) ? enabled : null,
          binding: isObject(binding) && !target.bindings.includes(id) ? binding : null,
        })
        const name = id.slice(id.indexOf('@') + 1)
        const entry = source.marketplaces[name]
        if (isObject(entry) && !target.marketplaces.includes(name) && !out.marketplaces.some((one) => one.name === name)) {
          out.marketplaces.push({ name, from: source.dir, entry, dir: typeof entry.installLocation === 'string' ? marketplaceDirOf(entry.installLocation) : null })
        }
      }
    }
    return out
  })
  const records: Record<string, SkillRecord> = {}
  for (const id of new Set(planned.flatMap((one) => one.plugins.map((plugin) => plugin.id)))) {
    const skillId = `ccplugin:${id}`
    if (state.skills[skillId] || targets.some((target) => target.installs.includes(id))) continue
    const had = offered.filter(({ plugins }) => plugins.some((plugin) => plugin.id === id)).map(({ source }) => source)
    const owners = had.map((one) => (one.source.kind === 'agent' ? agentOf(one.source.agent) : undefined))
    if (owners.some((agent) => !agent || agent.spaces.length === 0)) continue
    const on = new Set(had.flatMap((one, i) => (enabledIn(one, id) ? owners[i]?.spaces ?? [] : [])))
    records[skillId] = { on: [...on].sort(), newSpaces: false }
  }
  return { targets: planned, skipped, records }
}

/** Whether the carry has not run yet. */
export const pluginRestorePending = (state: SpaceSkills): boolean => !state.done.includes(PLUGIN_RESTORE_STEP)

/** The carry marked done. Pure: the same state when it was. */
export const pluginRestoreDone = (state: SpaceSkills): SpaceSkills => (pluginRestorePending(state) ? { ...state, done: [...state.done, PLUGIN_RESTORE_STEP] } : state)
