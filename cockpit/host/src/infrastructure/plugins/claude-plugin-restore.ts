import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ProviderId } from '../../domain/agent-provider.js'
import {
  pluginRestoreDone, pluginRestorePending, pluginRestorePlan, rewritten, rewrittenMarketplace,
  type PluginSourceFolder, type PluginTargetFolder, type PluginTargetPlan,
} from '../../domain/claude-plugin-restore.js'
import type { RestoreSpaces } from '../../domain/skill-restore.js'
import { subscriptionFolderOf } from '../../domain/subscription-folders.js'
import { writeOwnerOnly } from './owner-only-file.js'
import { appendJournal, snapshotPath } from '../runtime-migration-files.js'
import { asObject } from './json-object.js'
import { copyIntoPlace, journalOf, newRun, openRun, restoringOf, type FolderCopy } from './restore-runs.js'
import { plainLinkTarget, within } from './skill-library.js'
import { restoreFolders, type RestoreHomeAgent } from './skill-restore.js'
import type { SkillStore } from './skill-store.js'

/**
 * The one-time carry of the Claude Code plugins of the old folders into the Claude subscription folders
 * (domain/claude-plugin-restore.ts) on a home:
 *
 *   <backups>/<stamp>/run.json       { kind: 'claude-plugins-restore' }: the folder is the carry's run
 *   <backups>/<stamp>/snapshot/      plugins/skills.json (the records and the marker go there) and each subscription
 *                                    folder's settings.json, plugins/installed_plugins.json, known_marketplaces.json
 *                                    and plugin-directory-bindings.json as they were, under their path relative to
 *                                    the home
 *   <backups>/<stamp>/snapshot/files.json   the files kept there
 *   <backups>/<stamp>/journal.jsonl  the files the snapshot looked at, the plan, each plugin carried or skipped, and
 *                                    { mark: 'done' } at the end
 *
 * Per subscription folder (made owner-only, when it is not there yet, right before the first copy or file written into
 * it), in order: each folder a plugin's installs need (its cache entry, or the marketplace clone an install sits in),
 * then each marketplace's folder, copied from plugins/cache/<path> and plugins/marketplaces/<path> of the folder it was
 * read from (restore-runs.ts: a link kept as a link to the same place, links within kept as written, one leading out
 * made absolute) by way of a hidden .restoring-<name> folder renamed into place, so a crash leaves no half copy under
 * its name. A folder already there stays; an install in a marketplace the folder has a clone of its own of must be in
 * that clone. Then known_marketplaces.json, installed_plugins.json, the bindings and last settings.json, each read
 * fresh, its unknown fields kept, only keys it lacks added. Then the records and the marker in skills.json. A home
 * without a Claude subscription carries nothing and stays pending, for the first one added.
 *
 * A relative link that leads out of a copied folder is made absolute, so it leads into the old folder it was copied
 * from, as for a skill the skill restore copies: the cockpit never deletes the old folders.
 *
 * A plugin a folder of whose installs is missing or cannot be copied is skipped for that folder, and the others go on:
 * its copies there (this run's, or a stopped run's while installed_plugins.json does not list it) are taken away, each
 * journaled as removed, with the folders made for them that are empty now. One whose marketplace folder is missing is
 * carried without the marketplace's entry. A file of a subscription folder that is there but not an object
 * (installed_plugins.json: not of version 2), or whose field the carry merges into is not one, is left alone: for
 * installed_plugins.json the whole folder is skipped, for settings.json only the enabling. A run that stops (a crash, a
 * store that fails) is taken up again by the next start in the same folder; it plans from the snapshot, so what it
 * wrote counts as carried, not as the folder's own. The old folders are only read; plugins/data, synced and store are
 * not carried, nor any sign-in.
 */

export interface PluginRestoreInput {
  home: string
  /** backups/claude-plugins */
  backupsDir: string
  store: SkillStore
  /** Every subscription, each with the CLI of its folder; only those of Claude Code get plugins. */
  subscriptions: Array<{ id: string; cli: ProviderId }>
  agents: RestoreHomeAgent[]
  spaces: RestoreSpaces
  now?: () => Date
  /** Copies a folder, links within kept as written (tests pass one that fails). */
  copy?: FolderCopy
}

export interface PluginRestoreReport {
  /** The run's folder; null when there was nothing to carry. */
  run: string | null
  /** Per subscription folder, the plugins it got. */
  carried: Array<{ subscription: string; dir: string; plugins: string[] }>
  /** What was not carried: a plugin, a marketplace or a file, into which subscription's folder (null: none), and why. */
  skipped: PluginSkipped[]
}

export interface PluginSkipped {
  subscription: string | null
  what: string
  why: string
}

type JournalLine =
  | { before: string[] }
  | { plan: Array<{ subscription: string; plugins: string[] }> }
  | { copied: string; from: string }
  | { removed: string }
  | { skipped: string; subscription: string | null; why: string }
  | { noMarketplace: string; subscription: string; why: string }
  | { carried: string[]; subscription: string }
  | { records: string[] }
  | { failed: string }
  | { mark: 'done' }

/** A subscription folder the carry makes before the cockpit does: owner-only, as subscription-folders.ts makes it. */
const OWNER_ONLY = 0o700
/** What marks a folder in backups/claude-plugins as a run of the carry (restore-runs.ts). */
const RUN_KIND = 'claude-plugins-restore'

/** The files of a Claude config folder the carry reads and writes. */
const filesOf = (dir: string) => ({
  settings: path.join(dir, 'settings.json'),
  installed: path.join(dir, 'plugins', 'installed_plugins.json'),
  marketplaces: path.join(dir, 'plugins', 'known_marketplaces.json'),
  bindings: path.join(dir, 'plugins', 'plugin-directory-bindings.json'),
})

const lstatOf = (file: string): fs.Stats | null => { try { return fs.lstatSync(file) } catch { return null } }
const statOf = (file: string): fs.Stats | null => { try { return fs.statSync(file) } catch { return null } }

/** A JSON file as read: not there, there but not an object, or its object. */
type Read = { kind: 'absent' } | { kind: 'broken' } | { kind: 'object'; value: Record<string, unknown> }

function readObject(file: string): Read {
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch (err) { return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'broken' } }
  try {
    const value = asObject(JSON.parse(text))
    return value ? { kind: 'object', value } : { kind: 'broken' }
  } catch {
    return { kind: 'broken' }
  }
}

/** installed_plugins.json's `plugins`, when the file is of version 2. */
const installsIn = (read: Read): Record<string, unknown> | null => (read.kind === 'object' && read.value.version === 2 ? asObject(read.value.plugins) : null)
const objectIn = (read: Read): Record<string, unknown> => (read.kind === 'object' ? read.value : {})

function readSource(dir: string, source: PluginSourceFolder['source']): PluginSourceFolder {
  const files = filesOf(dir)
  return {
    dir,
    source,
    installs: installsIn(readObject(files.installed)) ?? {},
    enabled: asObject(objectIn(readObject(files.settings)).enabledPlugins) ?? {},
    marketplaces: objectIn(readObject(files.marketplaces)),
    bindings: asObject(objectIn(readObject(files.bindings)).bindings) ?? {},
  }
}

/** The old folders the skill restore reads, in its order, each once per source; never a subscription folder. */
function sourcesOf(input: PluginRestoreInput): PluginSourceFolder[] {
  const seen = new Set<string>()
  return restoreFolders(input).flatMap((folder) => {
    if (folder.source.kind === 'subscription') return []
    const key = JSON.stringify([path.resolve(folder.dir), folder.source])
    if (seen.has(key)) return []
    seen.add(key)
    return [readSource(folder.dir, folder.source)]
  })
}

/**
 * A subscription folder's file as it was before the carry: from the open run's snapshot when its snapshot looked at the
 * file (not kept there: it was not there), else as it is now.
 */
function readBefore(file: string, home: string, open: { run: string; looked: string[]; kept: string[] } | null): Read {
  if (!open || !open.looked.includes(file)) return readObject(file)
  return open.kept.includes(file) ? readObject(snapshotPath(open.run, home, file)) : { kind: 'absent' }
}

/**
 * Whether `entry` is a folder, or a link to one, in a folder within `root` by their real paths. Where a link leads may
 * lie anywhere, as for a linked skill: it is copied as a link.
 */
function folderWithin(root: string, entry: string): boolean {
  if (!lstatOf(entry) || !statOf(entry)?.isDirectory()) return false
  try { return within(fs.realpathSync(root), fs.realpathSync(path.dirname(entry))) } catch { return false }
}

/** A folder copied into a subscription folder: from where, and the first folder made for it (null: none was made). */
interface PlacedCopy {
  from: string
  into: string
  made: string | null
}

/** The folders made for a copy (`made` and those below it on the way to `into`) that are empty now, taken away. */
function removeMade(copy: PlacedCopy): void {
  if (!copy.made) return
  for (let dir = path.dirname(copy.into); within(copy.made, dir); dir = path.dirname(dir)) {
    try { fs.rmdirSync(dir) } catch { break }
  }
}

const cacheEntry = (dir: string, tail: string[]) => path.join(dir, 'plugins', 'cache', ...tail)
const marketplaceFolder = (dir: string, tail: string[]) => path.join(dir, 'plugins', 'marketplaces', ...tail)

/** The hidden copies a stopped run left in the places this plan copies into. */
function sweepLeftovers(target: PluginTargetPlan): void {
  const into = [
    ...target.plugins.flatMap((plugin) => plugin.installs.flatMap((one) => (one.cache ? [cacheEntry(target.dir, one.cache)] : one.marketplace ? [marketplaceFolder(target.dir, one.marketplace.slice(0, 1))] : []))),
    ...target.marketplaces.flatMap((one) => (one.dir ? [marketplaceFolder(target.dir, one.dir)] : [])),
  ]
  for (const entry of into) fs.rmSync(restoringOf(entry), { recursive: true, force: true })
}

const jsonText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/**
 * Adds the keys of `add` a file's object (at `at`: its field holding them, none or null taken as empty; no `at`: the
 * object itself) lacks, read fresh; `beforeWrite` runs before it is written. A file that is there but not an object,
 * or whose field is not one, is left alone: why comes back; null when the keys are in.
 */
async function mergeKeys(file: string, add: Record<string, unknown>, at: string | null, empty: Record<string, unknown>, beforeWrite: () => void): Promise<string | null> {
  if (Object.keys(add).length === 0) return null
  const read = readObject(file)
  if (read.kind === 'broken') return 'it is not a JSON object'
  const root = read.kind === 'object' ? read.value : empty
  const field = at === null ? root : root[at] ?? {}
  const held = asObject(field)
  if (!held) return `its ${at} is not a JSON object`
  const missing = Object.entries(add).filter(([key]) => !Object.hasOwn(held, key))
  if (missing.length === 0) return null
  const merged = { ...held, ...Object.fromEntries(missing) }
  beforeWrite()
  await writeOwnerOnly(file, jsonText(at === null ? merged : { ...root, [at]: merged }), { lockDir: false })
  return null
}

/**
 * The carry, once: null when it was done before. A plugin that cannot be carried into a folder is skipped there and
 * the others go on. Throws when skills.json or the journal cannot be read or written: no marker is set, and the next
 * start takes the run up again.
 */
export async function restoreClaudePlugins(input: PluginRestoreInput): Promise<PluginRestoreReport | null> {
  const state = await input.store.read()
  if (!pluginRestorePending(state)) return null
  const openDir = openRun(input.backupsDir, RUN_KIND)
  const open = openDir
    ? {
      run: openDir,
      looked: journalOf<JournalLine>(openDir).flatMap((line) => ('before' in line ? line.before : [])),
      kept: (() => { try { return JSON.parse(fs.readFileSync(path.join(openDir, 'snapshot', 'files.json'), 'utf8')) as string[] } catch { return [] } })(),
    }
    : null
  const report: PluginRestoreReport = { run: null, carried: [], skipped: [] }
  const claude = input.subscriptions.filter((sub) => sub.cli === 'claude').map((sub) => ({ subscription: sub.id, dir: subscriptionFolderOf(input.home, sub.id, sub.cli) }))
  // No Claude subscription yet: nothing to carry into, and the carry stays pending for the first one added.
  if (claude.length === 0) return report
  const targets = claude.flatMap(({ subscription, dir }): PluginTargetFolder[] => {
    const files = filesOf(dir)
    const before = (file: string) => readBefore(file, input.home, open)
    const installed = before(files.installed)
    const installs = installed.kind === 'absent' ? {} : installsIn(installed)
    if (!installs) {
      report.skipped.push({ subscription, what: files.installed, why: 'it is not an installed_plugins.json of version 2, left as it is' })
      return []
    }
    return [{
      subscription,
      cli: 'claude',
      dir,
      installs: Object.keys(installs),
      marketplaces: Object.keys(objectIn(before(files.marketplaces))),
      bindings: Object.keys(asObject(objectIn(before(files.bindings)).bindings) ?? {}),
      enabled: Object.keys(asObject(objectIn(before(files.settings)).enabledPlugins) ?? {}),
    }]
  })
  const plan = pluginRestorePlan(sourcesOf(input), targets, input.agents, input.spaces, state)
  report.skipped.push(...plan.skipped.map((one) => ({ subscription: null, what: `${one.id} in ${one.from}`, why: one.why })))
  if (plan.targets.every((target) => target.plugins.length === 0) && !openDir) {
    await input.store.update(pluginRestoreDone)
    return report
  }
  const run = openDir ?? (() => {
    const files = claude.flatMap(({ dir }) => Object.values(filesOf(dir)))
    const dir = newRun(input.backupsDir, RUN_KIND, (input.now ?? (() => new Date()))(), input.home, [input.store.file, ...files])
    appendJournal(path.join(dir, 'journal.jsonl'), { before: files } satisfies JournalLine)
    return dir
  })()
  report.run = run
  const journal = (line: JournalLine) => appendJournal(path.join(run, 'journal.jsonl'), line)
  // The copies the open run made and did not take away again: this run's own, taken away like a fresh one when their
  // plugin is skipped.
  const ours = new Set<string>()
  for (const line of openDir ? journalOf<JournalLine>(openDir) : []) {
    if ('copied' in line) ours.add(line.copied)
    if ('removed' in line) ours.delete(line.removed)
  }
  journal({ plan: plan.targets.map((target) => ({ subscription: target.subscription, plugins: target.plugins.map((one) => one.id) })) })
  for (const { subscription, what, why } of report.skipped) journal({ skipped: what, subscription, why })
  const carriedIds = new Set<string>()
  try {
    for (const target of plan.targets) {
      const { subscription, dir } = target
      const files = filesOf(dir)
      const skip = (what: string, why: string) => {
        report.skipped.push({ subscription, what, why })
        journal({ skipped: what, subscription, why })
      }
      if (target.plugins.length === 0) continue
      if (readObject(files.installed).kind !== 'absent' && !installsIn(readObject(files.installed))) {
        skip(files.installed, 'it is not an installed_plugins.json of version 2, left as it is')
        continue
      }
      // The folder is made (owner-only) only right before the first copy or file written into it.
      let ready = false
      const ensureFolder = () => {
        if (!ready) fs.mkdirSync(dir, { recursive: true, mode: OWNER_ONLY })
        ready = true
      }
      const place = (from: string, into: string): PlacedCopy => {
        ensureFolder()
        // Windows gives the first folder made back with the NT prefix (\\?\C:\…), which `within` reads as another place.
        const made = fs.mkdirSync(path.dirname(into), { recursive: true })
        return { from, into, made: made ? plainLinkTarget(made) : null }
      }
      const copyIn = (copy: PlacedCopy): boolean => copyIntoPlace(copy.from, copy.into, input.copy ? { copy: input.copy } : {})
      const remove = (copy: PlacedCopy) => {
        fs.rmSync(copy.into, { recursive: true, force: true })
        journal({ removed: copy.into })
        ours.delete(copy.into)
        removeMade(copy)
      }
      const listed = () => Object.keys(installsIn(readObject(files.installed)) ?? {})
      sweepLeftovers(target)
      const carried = target.plugins.filter((plugin) => {
        // Every folder an install needs, checked before any is copied: its cache entry, or the marketplace clone it
        // sits in (that clone copied whole).
        const needs = plugin.installs.flatMap(({ cache, marketplace }) => {
          if (cache) {
            const from = cacheEntry(plugin.from, cache)
            return [{ from, into: cacheEntry(dir, cache), missing: folderWithin(plugin.from, from) ? null : `its cache entry ${from} is missing` }]
          }
          if (!marketplace) return []
          const from = marketplaceFolder(plugin.from, marketplace.slice(0, 1))
          const at = marketplaceFolder(plugin.from, marketplace)
          return [{ from, into: marketplaceFolder(dir, marketplace.slice(0, 1)), missing: folderWithin(plugin.from, from) && statOf(at)?.isDirectory() ? null : `its folder ${at} in a marketplace is missing` }]
        })
        const missing = needs.find((need) => need.missing)?.missing
        if (missing) {
          // A copy the open run made for it goes, unless installed_plugins.json lists the plugin already.
          if (!listed().includes(plugin.id)) for (const need of needs) if (ours.has(need.into)) remove({ ...need, made: null })
          skip(plugin.id, missing)
          return false
        }
        const fresh: PlacedCopy[] = []
        for (const need of needs) {
          const copy = place(need.from, need.into)
          try {
            if (copyIn(copy)) { fresh.push(copy); journal({ copied: copy.into, from: copy.from }) } else if (ours.has(copy.into)) fresh.push({ ...copy, made: null })
          } catch (err) {
            for (const one of fresh) remove(one)
            removeMade(copy)
            skip(plugin.id, `its folder ${copy.from} could not be copied — ${(err as Error).message}`)
            return false
          }
        }
        // An install in a marketplace the folder had its own clone of: that clone must hold it.
        const absent = plugin.installs.flatMap(({ marketplace }) => (marketplace && !statOf(marketplaceFolder(dir, marketplace))?.isDirectory() ? [marketplaceFolder(dir, marketplace)] : []))
        if (absent.length > 0) {
          for (const one of fresh) remove(one)
          skip(plugin.id, `its folder ${absent[0]} is not in the folder's own clone of the marketplace`)
          return false
        }
        for (const need of needs) ours.delete(need.into)
        return true
      })
      if (carried.length === 0) continue
      const needed = new Set(carried.map((plugin) => plugin.id.slice(plugin.id.indexOf('@') + 1)))
      const marketplaces: Record<string, unknown> = {}
      for (const marketplace of target.marketplaces) {
        if (!needed.has(marketplace.name)) continue
        if (marketplace.dir) {
          const from = marketplaceFolder(marketplace.from, marketplace.dir)
          const into = marketplaceFolder(dir, marketplace.dir)
          let why: string | null = null
          if (!folderWithin(marketplace.from, from)) why = `its folder ${from} is missing`
          else {
            const copy = place(from, into)
            try {
              if (copyIn(copy)) journal({ copied: into, from })
            } catch (err) {
              removeMade(copy)
              why = `its folder could not be copied — ${(err as Error).message}`
            }
          }
          if (why) {
            report.skipped.push({ subscription, what: `marketplace ${marketplace.name}`, why: `${why}; its plugins are carried without its entry` })
            journal({ noMarketplace: marketplace.name, subscription, why })
            continue
          }
        }
        marketplaces[marketplace.name] = rewrittenMarketplace(marketplace.entry, dir)
      }
      const unmerged = await mergeKeys(files.marketplaces, marketplaces, null, {}, ensureFolder)
      if (unmerged) skip(files.marketplaces, `${unmerged}, left as it is; the marketplaces are not added`)
      const installs = Object.fromEntries(carried.map((plugin) => [plugin.id, plugin.installs.map((one) => rewritten(one.install, dir))]))
      const notInstalled = await mergeKeys(files.installed, installs, 'plugins', { version: 2, plugins: {} }, ensureFolder)
      if (notInstalled) {
        skip(files.installed, `${notInstalled}, left as it is`)
        continue
      }
      const bindings = Object.fromEntries(carried.flatMap((plugin) => (plugin.binding ? [[plugin.id, plugin.binding]] : [])))
      const unbound = await mergeKeys(files.bindings, bindings, 'bindings', {}, ensureFolder)
      if (unbound) skip(files.bindings, `${unbound}, left as it is; the bindings are not added`)
      const enabled = Object.fromEntries(carried.flatMap((plugin) => (plugin.enabled === null ? [] : [[plugin.id, plugin.enabled]])))
      const notEnabled = await mergeKeys(files.settings, enabled, 'enabledPlugins', {}, ensureFolder)
      if (notEnabled) skip(files.settings, `${notEnabled}, left as it is; the plugins are not enabled`)
      const ids = carried.map((plugin) => plugin.id)
      for (const id of ids) carriedIds.add(id)
      journal({ carried: ids, subscription })
      report.carried.push({ subscription, dir, plugins: ids })
    }
    const records = Object.fromEntries(Object.entries(plan.records).filter(([id]) => carriedIds.has(id.slice('ccplugin:'.length))))
    await input.store.update((current) => pluginRestoreDone({
      ...current,
      skills: { ...Object.fromEntries(Object.entries(records).filter(([id]) => !current.skills[id])), ...current.skills },
    }))
    if (Object.keys(records).length > 0) journal({ records: Object.keys(records) })
  } catch (err) {
    journal({ failed: (err as Error).message })
    throw err
  }
  journal({ mark: 'done' })
  return report
}

/** A carry's report as log lines: one per subscription folder it carried into, one per skip, one for its run folder. */
export function pluginRestoreLines(report: PluginRestoreReport): string[] {
  return [
    ...report.carried.map((one) => `plugins: carried into ${one.dir}: ${one.plugins.join(', ')}`),
    ...report.skipped.map((one) => `plugins: ${one.what} not carried${one.subscription ? ` into ${one.subscription}` : ''}: ${one.why}`),
    ...(report.run ? [`plugins: the carry's snapshot and journal are in ${report.run}`] : []),
  ]
}
