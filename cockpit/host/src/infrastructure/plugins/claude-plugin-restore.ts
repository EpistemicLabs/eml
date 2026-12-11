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
import { appendJournal, newRunDir, readJournal, writeSnapshot } from '../runtime-migration-files.js'
import { asObject } from './json-object.js'
import { within } from './skill-library.js'
import { restoreFolders, type RestoreHomeAgent } from './skill-restore.js'
import type { SkillStore } from './skill-store.js'

/**
 * The one-time carry of the Claude Code plugins of the old folders into the Claude subscription folders
 * (domain/claude-plugin-restore.ts) on a home:
 *
 *   <backups>/<stamp>/run.json       { kind: 'claude-plugins-restore' }: the folder is the carry's run
 *   <backups>/<stamp>/snapshot/      each subscription folder's settings.json, plugins/installed_plugins.json,
 *                                    known_marketplaces.json and plugin-directory-bindings.json as they were, under
 *                                    their path relative to the home
 *   <backups>/<stamp>/snapshot/files.json   the files kept there
 *   <backups>/<stamp>/journal.jsonl  the files the snapshot looked at, the plan, each plugin carried or skipped, and
 *                                    { mark: 'done' } at the end
 *
 * Per subscription folder, in order: each cache entry a plugin needs, then each marketplace's folder, copied from
 * plugins/cache/<path> and plugins/marketplaces/<path> of the folder it was read from (links within kept as written)
 * by way of a hidden .restoring-<name> folder renamed into place, so a crash leaves no half copy under its name (a
 * folder already there stays); then known_marketplaces.json, installed_plugins.json, the bindings and last settings.json,
 * each read fresh, its unknown fields kept, only keys it lacks added. Then the records and the marker in skills.json.
 *
 * A plugin whose cache entry is missing or cannot be copied is skipped for that folder and the others go on; one whose
 * marketplace folder is missing is carried without the marketplace's entry. A file of a subscription folder that is
 * there but not an object (installed_plugins.json: not of version 2) is left alone: for installed_plugins.json the whole
 * folder is skipped, for settings.json only the enabling. A run that stops (a crash, a store that fails) is taken up
 * again by the next start in the same folder; it plans from the snapshot, so what it wrote counts as carried, not as
 * the folder's own. The old folders are only read; plugins/data, synced and store are not carried, nor any sign-in.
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
  copy?: (from: string, to: string) => void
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
  | { skipped: string; subscription: string | null; why: string }
  | { noMarketplace: string; subscription: string; why: string }
  | { carried: string[]; subscription: string }
  | { records: string[] }
  | { failed: string }
  | { mark: 'done' }

/** A copy on its way into place: the name Claude Code skips meanwhile. */
const RESTORING = '.restoring-'
const RUN_FILE = 'run.json'
const RUN_KIND = 'claude-plugins-restore'

/** The files of a Claude config folder the carry reads and writes. */
const filesOf = (dir: string) => ({
  settings: path.join(dir, 'settings.json'),
  installed: path.join(dir, 'plugins', 'installed_plugins.json'),
  marketplaces: path.join(dir, 'plugins', 'known_marketplaces.json'),
  bindings: path.join(dir, 'plugins', 'plugin-directory-bindings.json'),
})

const lstatOf = (file: string): fs.Stats | null => { try { return fs.lstatSync(file) } catch { return null } }
const folderEntries = (dir: string): string[] => { try { return fs.readdirSync(dir).sort().map((name) => path.join(dir, name)) } catch { return [] } }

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

const isRun = (dir: string): boolean => {
  const read = readObject(path.join(dir, RUN_FILE))
  return read.kind === 'object' && read.value.kind === RUN_KIND
}
const journalOf = (run: string): JournalLine[] => readJournal<JournalLine>(path.join(run, 'journal.jsonl'))

/** The run a stopped carry left (the last of its runs, with no done mark), else null. */
function openRun(backupsDir: string): string | null {
  const last = folderEntries(backupsDir).filter((dir) => lstatOf(dir)?.isDirectory() && isRun(dir)).at(-1)
  if (!last) return null
  return journalOf(last).some((line) => 'mark' in line && line.mark === 'done') ? null : last
}

/**
 * A subscription folder's file as it was before the carry: from the open run's snapshot when its snapshot looked at the
 * file (not kept there: it was not there), else as it is now.
 */
function readBefore(file: string, home: string, open: { run: string; looked: string[]; kept: string[] } | null): Read {
  if (!open || !open.looked.includes(file)) return readObject(file)
  return open.kept.includes(file) ? readObject(path.join(open.run, 'snapshot', path.relative(home, file))) : { kind: 'absent' }
}

/** Whether `entry` is a real folder within `root`, by their real paths. */
function realFolderWithin(root: string, entry: string): boolean {
  if (!lstatOf(entry)?.isDirectory()) return false
  try { return within(fs.realpathSync(root), fs.realpathSync(entry)) } catch { return false }
}

const defaultCopy = (from: string, to: string) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })
const temporaryOf = (into: string) => path.join(path.dirname(into), `${RESTORING}${path.basename(into)}`)

/** Copies a folder into place by way of a hidden one; one there already stays. A copy that fails leaves nothing behind. */
function copyInto(from: string, into: string, copy: (from: string, to: string) => void): boolean {
  if (lstatOf(into)) return false
  fs.mkdirSync(path.dirname(into), { recursive: true })
  const temp = temporaryOf(into)
  fs.rmSync(temp, { recursive: true, force: true })
  try {
    copy(from, temp)
    fs.renameSync(temp, into)
  } catch (err) {
    fs.rmSync(temp, { recursive: true, force: true })
    throw err
  }
  return true
}

const cacheEntry = (dir: string, tail: string[]) => path.join(dir, 'plugins', 'cache', ...tail)
const marketplaceFolder = (dir: string, tail: string[]) => path.join(dir, 'plugins', 'marketplaces', ...tail)

/** The hidden copies a stopped run left in the places this plan copies into. */
function sweepLeftovers(target: PluginTargetPlan): void {
  const into = [
    ...target.plugins.flatMap((plugin) => plugin.installs.flatMap((one) => (one.cache ? [cacheEntry(target.dir, one.cache)] : []))),
    ...target.marketplaces.flatMap((one) => (one.dir ? [marketplaceFolder(target.dir, one.dir)] : [])),
  ]
  for (const entry of into) fs.rmSync(temporaryOf(entry), { recursive: true, force: true })
}

const jsonText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/**
 * Adds the keys of `add` a file's object (at `at`: its field holding them; none: the object itself) lacks, read fresh;
 * a file that is there but not an object, or whose field is not one, is left alone and false comes back.
 */
async function mergeKeys(file: string, add: Record<string, unknown>, at: string | null, empty: Record<string, unknown>): Promise<boolean> {
  if (Object.keys(add).length === 0) return true
  const read = readObject(file)
  if (read.kind === 'broken') return false
  const root = read.kind === 'object' ? read.value : empty
  const held = at === null ? root : at in root ? asObject(root[at]) : {}
  if (!held) return false
  const missing = Object.entries(add).filter(([key]) => !Object.hasOwn(held, key))
  if (missing.length === 0) return true
  const merged = { ...held, ...Object.fromEntries(missing) }
  await writeOwnerOnly(file, jsonText(at === null ? merged : { ...root, [at]: merged }), { lockDir: false })
  return true
}

function newRun(input: PluginRestoreInput, files: string[]): string {
  const stamp = (input.now ?? (() => new Date()))().toISOString().replace(/[-:.]/g, '')
  const dir = newRunDir(input.backupsDir, stamp)
  fs.writeFileSync(path.join(dir, RUN_FILE), `${JSON.stringify({ kind: RUN_KIND })}\n`, { mode: 0o600 })
  writeSnapshot(dir, input.home, files)
  appendJournal(path.join(dir, 'journal.jsonl'), { before: files } satisfies JournalLine)
  return dir
}

/**
 * The carry, once: null when it was done before. A plugin that cannot be carried into a folder is skipped there and
 * the others go on. Throws when skills.json or the journal cannot be read or written: no marker is set, and the next
 * start takes the run up again.
 */
export async function restoreClaudePlugins(input: PluginRestoreInput): Promise<PluginRestoreReport | null> {
  const state = await input.store.read()
  if (!pluginRestorePending(state)) return null
  const openDir = openRun(input.backupsDir)
  const open = openDir
    ? {
      run: openDir,
      looked: journalOf(openDir).flatMap((line) => ('before' in line ? line.before : [])),
      kept: (() => { try { return JSON.parse(fs.readFileSync(path.join(openDir, 'snapshot', 'files.json'), 'utf8')) as string[] } catch { return [] } })(),
    }
    : null
  const report: PluginRestoreReport = { run: openDir, carried: [], skipped: [] }
  const claude = input.subscriptions.filter((sub) => sub.cli === 'claude').map((sub) => ({ subscription: sub.id, dir: subscriptionFolderOf(input.home, sub.id, sub.cli) }))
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
  const run = openDir ?? newRun(input, claude.flatMap(({ dir }) => Object.values(filesOf(dir))))
  report.run = run
  const journal = (line: JournalLine) => appendJournal(path.join(run, 'journal.jsonl'), line)
  const copy = input.copy ?? defaultCopy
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
      sweepLeftovers(target)
      const carried = target.plugins.filter((plugin) => {
        try {
          for (const { cache } of plugin.installs) {
            if (!cache) continue
            const from = cacheEntry(plugin.from, cache)
            if (!realFolderWithin(plugin.from, from)) throw new Error(`its cache entry ${from} is missing`)
            const into = cacheEntry(dir, cache)
            if (copyInto(from, into, copy)) journal({ copied: into, from })
          }
          return true
        } catch (err) {
          skip(plugin.id, `its cache entry could not be copied — ${(err as Error).message}`)
          return false
        }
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
          if (!realFolderWithin(marketplace.from, from)) why = `its folder ${from} is missing`
          else {
            try { if (copyInto(from, into, copy)) journal({ copied: into, from }) } catch (err) { why = `its folder could not be copied — ${(err as Error).message}` }
          }
          if (why) {
            report.skipped.push({ subscription, what: `marketplace ${marketplace.name}`, why: `${why}; its plugins are carried without its entry` })
            journal({ noMarketplace: marketplace.name, subscription, why })
            continue
          }
        }
        marketplaces[marketplace.name] = rewrittenMarketplace(marketplace.entry, dir)
      }
      if (!await mergeKeys(files.marketplaces, marketplaces, null, {})) skip(files.marketplaces, 'it is not a JSON object, left as it is; the marketplaces are not added')
      const installs = Object.fromEntries(carried.map((plugin) => [plugin.id, plugin.installs.map((one) => rewritten(one.install, dir))]))
      if (!await mergeKeys(files.installed, installs, 'plugins', { version: 2, plugins: {} })) {
        skip(files.installed, 'it is not an installed_plugins.json of version 2, left as it is')
        continue
      }
      const bindings = Object.fromEntries(carried.flatMap((plugin) => (plugin.binding ? [[plugin.id, plugin.binding]] : [])))
      if (!await mergeKeys(files.bindings, bindings, 'bindings', {})) skip(files.bindings, 'it is not a JSON object, left as it is; the bindings are not added')
      const enabled = Object.fromEntries(carried.flatMap((plugin) => (plugin.enabled === null ? [] : [[plugin.id, plugin.enabled]])))
      if (!await mergeKeys(files.settings, enabled, 'enabledPlugins', {})) skip(files.settings, 'it is not a JSON object, left as it is; the plugins are not enabled')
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
