import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { PROVIDER_IDS, type ProviderId } from '../../domain/agent-provider.js'
import { RESTORE_STEP, restoreDone, restorePlan, type RestoreAgent, type RestoreCandidate, type RestoreClash, type RestoreSource, type RestoreSpaces } from '../../domain/skill-restore.js'
import { subscriptionFolderOf } from '../../domain/subscription-folders.js'
import { platform } from '../platform/index.js'
import { appendJournal, readJournal, writeSnapshot } from '../runtime-migration-files.js'
import { MANAGED_SKILL_MARKER, linkInPlace, plainLinkTarget, type SkillLinkOptions } from './skill-library.js'
import type { SkillStore } from './skill-store.js'

/**
 * The one-time restore of the skills an older cockpit kept outside the library (domain/skill-restore.ts) on a home:
 *
 *   <backups>/<stamp>/snapshot/      plugins/skills.json as it was, under its path relative to the home
 *   <backups>/<stamp>/snapshot/files.json   the files kept there
 *   <backups>/<stamp>/journal.jsonl  the plan, each step done, and { mark: 'done' } at the end
 *
 * In order: the snapshot; the records of the skills it adopts (a record there is already stays); each skill copied into
 * the library (a link stays a link to the same target), by way of a hidden folder renamed into place, so a crash leaves
 * no half copy under its name; each real folder in a subscription folder that the library now has a copy of set aside
 * in .before-link/ for its link; then RESTORE_STEP in skills.json. A run that stops (a crash, a step that fails) is
 * taken up again by the next start in the same folder: what it did is found done. The agents' old folders and the old
 * home folders are only read.
 */

export interface RestoreInput {
  home: string
  libraryDir: string
  /** backups/skills */
  backupsDir: string
  store: SkillStore
  /** Every subscription, each with the CLI of its folder. */
  subscriptions: Array<{ id: string; cli: ProviderId }>
  agents: RestoreAgent[]
  spaces: RestoreSpaces
  now?: () => Date
  /** Copies a skill's folder into the library, links within kept as links (tests pass one that fails). */
  copy?: (from: string, to: string) => void
  os?: string
  symlink?: SkillLinkOptions['symlink']
}

export interface RestoreReport {
  /** The run's folder; null when there was nothing to restore. */
  snapshot: string | null
  adopted: Array<{ name: string; from: string }>
  /** Real folders in a subscription folder that gave way to their link. */
  relinked: string[]
  clashes: RestoreClash[]
  /** Skills whose name breaks the rule: not restored. */
  skipped: string[]
}

type JournalLine =
  | { plan: { adopt: string[]; relink: string[]; clashes: RestoreClash[] } }
  | { records: string[] }
  | { adopted: string; from: string }
  | { linked: string; aside: string }
  | { failed: string }
  | { mark: 'done' }

const OWNER_ONLY = 0o700
/** A copy on its way into the library: no skill's name starts with a dot, so nothing links it meanwhile. */
const RESTORING = '.restoring-'
/** Folders of a skills folder that are no skill of the user's. */
const NOT_SKILLS = new Set(['synced'])

const lstatOf = (file: string): fs.Stats | null => { try { return fs.lstatSync(file) } catch { return null } }
const statOf = (file: string): fs.Stats | null => { try { return fs.statSync(file) } catch { return null } }
const within = (parent: string, child: string) => {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}
const linkTarget = (file: string) => path.resolve(path.dirname(file), plainLinkTarget(fs.readlinkSync(file)))
const isManaged = (dir: string) => { try { return fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').includes(MANAGED_SKILL_MARKER) } catch { return false } }

/** A digest of a folder's files and links (their paths, bytes and targets), to tell two copies apart. */
function digestOf(dir: string): string {
  const hash = createHash('sha256')
  const walk = (at: string, rel: string) => {
    for (const name of fs.readdirSync(at).sort()) {
      const full = path.join(at, name)
      const key = rel ? `${rel}/${name}` : name
      const stat = fs.lstatSync(full)
      if (stat.isSymbolicLink()) hash.update(`L ${key} ${fs.readlinkSync(full)}\n`)
      else if (stat.isDirectory()) { hash.update(`D ${key}\n`); walk(full, key) }
      else if (stat.isFile()) hash.update(`F ${key} ${createHash('sha256').update(fs.readFileSync(full)).digest('hex')}\n`)
    }
  }
  walk(dir, '')
  return `dir:${hash.digest('hex')}`
}

/** What an entry holds: a link's target, or the digest of a folder. */
const contentOf = (entry: string, stat: fs.Stats) => (stat.isSymbolicLink() ? `link:${linkTarget(entry)}` : digestOf(entry))

/**
 * The skills of one skills folder the restore may adopt: real folders with a SKILL.md, and (`links`) links to one,
 * none of them the cockpit's (the managed marker) or the library's; never synced/, .trash, .before-link or a copy on its
 * way. In name order.
 */
function skillsIn(dir: string, source: RestoreSource, libraryDir: string, links: boolean): RestoreCandidate[] {
  let names: string[]
  try { names = fs.readdirSync(dir).sort() } catch { return [] }
  const realLibrary = (() => { try { return fs.realpathSync(libraryDir) } catch { return path.resolve(libraryDir) } })()
  return names.flatMap((name): RestoreCandidate[] => {
    if (name.startsWith('.') || NOT_SKILLS.has(name)) return []
    const entry = path.join(dir, name)
    const stat = lstatOf(entry)
    if (!stat) return []
    if (stat.isSymbolicLink()) {
      if (!links) return []
      const target = linkTarget(entry)
      if (within(libraryDir, target) || within(realLibrary, target)) return []
    } else if (!stat.isDirectory()) return []
    if (!statOf(path.join(entry, 'SKILL.md'))?.isFile() || isManaged(entry)) return []
    return [{ name, path: entry, source, content: contentOf(entry, stat) }]
  })
}

const folderEntries = (dir: string): string[] => { try { return fs.readdirSync(dir).sort().map((name) => path.join(dir, name)) } catch { return [] } }

/** Every skill the restore may adopt, in its order: subscription folders, the agents' folders, their account folders, the old home's. */
export function restoreCandidates(input: Pick<RestoreInput, 'home' | 'libraryDir' | 'subscriptions' | 'agents'>): RestoreCandidate[] {
  const agentsDir = path.join(input.home, 'agents')
  return [
    ...input.subscriptions.flatMap((sub) => skillsIn(path.join(subscriptionFolderOf(input.home, sub.id, sub.cli), 'skills'), { kind: 'subscription', subscription: sub.id }, input.libraryDir, false)),
    ...input.agents.flatMap((agent) => skillsIn(path.join(agentsDir, agent.id, 'claude-config', 'skills'), { kind: 'agent', agent: agent.id }, input.libraryDir, true)),
    ...input.agents.flatMap((agent) => folderEntries(path.join(agentsDir, agent.id, 'accounts'))
      .flatMap((account) => skillsIn(path.join(account, 'claude-config', 'skills'), { kind: 'agent', agent: agent.id }, input.libraryDir, true))),
    ...PROVIDER_IDS.flatMap((cli) => skillsIn(path.join(input.home, `${cli}-config`, 'skills'), { kind: 'home' }, input.libraryDir, true)),
  ]
}

/** What the library holds, by name: each entry's content. */
function libraryContents(libraryDir: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of folderEntries(libraryDir)) {
    const name = path.basename(entry)
    const stat = lstatOf(entry)
    if (name.startsWith('.') || NOT_SKILLS.has(name) || !stat) continue
    out[name] = contentOf(entry, stat)
  }
  return out
}

/** The run a stopped restore left (no done mark), else null. */
function openRun(backupsDir: string): string | null {
  const runs = folderEntries(backupsDir).filter((dir) => lstatOf(dir)?.isDirectory())
  const last = runs.at(-1)
  if (!last) return null
  const journal = readJournal<JournalLine>(path.join(last, 'journal.jsonl'))
  return journal.some((line) => 'mark' in line && line.mark === 'done') ? null : last
}

function newRun(input: RestoreInput): string {
  const stamp = (input.now ?? (() => new Date()))().toISOString().replace(/[-:.]/g, '')
  fs.mkdirSync(input.backupsDir, { recursive: true, mode: OWNER_ONLY })
  let dir = path.join(input.backupsDir, stamp)
  for (let n = 2; fs.existsSync(dir); n++) dir = path.join(input.backupsDir, `${stamp}-${String(n).padStart(3, '0')}`)
  fs.mkdirSync(dir, { mode: OWNER_ONLY })
  writeSnapshot(dir, input.home, [input.store.file])
  return dir
}

const defaultCopy = (from: string, to: string) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })

/** Copies a skill into the library under a hidden name, then renames it into place. */
function adopt(input: RestoreInput, candidate: RestoreCandidate): string {
  const os = input.os ?? platform.os
  const symlink = input.symlink ?? ((target, file, type) => fs.symlinkSync(target, file, type))
  fs.mkdirSync(input.libraryDir, { recursive: true })
  const into = path.join(input.libraryDir, candidate.name)
  const temp = path.join(input.libraryDir, `${RESTORING}${candidate.name}`)
  fs.rmSync(temp, { recursive: true, force: true })
  if (lstatOf(candidate.path)?.isSymbolicLink()) symlink(linkTarget(candidate.path), temp, os === 'win32' ? 'junction' : 'dir')
  else (input.copy ?? defaultCopy)(candidate.path, temp)
  fs.renameSync(temp, into)
  return into
}

/**
 * The restore, once (RESTORE_STEP): null when it was done before. Throws when a step fails or skills.json cannot be
 * read: the step is not marked done, and the next start takes the run up again.
 */
export async function restoreSkills(input: RestoreInput): Promise<RestoreReport | null> {
  const state = await input.store.read()
  if (state.done.includes(RESTORE_STEP)) return null
  for (const leftover of folderEntries(input.libraryDir)) if (path.basename(leftover).startsWith(RESTORING)) fs.rmSync(leftover, { recursive: true, force: true })
  const plan = restorePlan(restoreCandidates(input), input.agents, input.spaces, libraryContents(input.libraryDir), state)
  const report: RestoreReport = {
    snapshot: openRun(input.backupsDir),
    adopted: plan.adopt.map((one) => ({ name: one.name, from: one.path })),
    relinked: plan.relink.map((one) => one.path),
    clashes: plan.clashes,
    skipped: plan.skipped,
  }
  if (plan.adopt.length === 0 && plan.relink.length === 0 && !report.snapshot) {
    await input.store.update(restoreDone)
    return report
  }
  const run = report.snapshot ?? newRun(input)
  report.snapshot = run
  const journal = (line: JournalLine) => appendJournal(path.join(run, 'journal.jsonl'), line)
  journal({ plan: { adopt: plan.adopt.map((one) => one.path), relink: report.relinked, clashes: plan.clashes } })
  try {
    const records = Object.fromEntries(Object.entries(plan.state.skills).filter(([id]) => !state.skills[id]))
    await input.store.update((current) => ({ ...current, skills: { ...records, ...current.skills } }))
    journal({ records: Object.keys(records) })
    for (const candidate of plan.adopt) journal({ adopted: adopt(input, candidate), from: candidate.path })
    for (const candidate of plan.relink) {
      const aside = linkInPlace(input.libraryDir, path.dirname(candidate.path), candidate.name, { ...(input.os ? { os: input.os } : {}), ...(input.symlink ? { symlink: input.symlink } : {}) })
      journal({ linked: candidate.path, aside })
    }
  } catch (err) {
    journal({ failed: (err as Error).message })
    throw err
  }
  await input.store.update(restoreDone)
  journal({ mark: 'done' })
  return report
}

/** Paths grouped by the folder they are in: folder → their names, in order. */
function byFolder(paths: string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const file of paths) groups.set(path.dirname(file), [...(groups.get(path.dirname(file)) ?? []), path.basename(file)])
  return groups
}

/** A restore's report as log lines, one per folder it took from or linked in. */
export function restoreLines(report: RestoreReport): string[] {
  return [
    ...[...byFolder(report.adopted.map((one) => one.from))].map(([dir, names]) => `skills: restored into the library from ${dir}: ${names.join(', ')}`),
    ...[...byFolder(report.relinked)].map(([dir, names]) => `skills: in ${dir}, ${names.length} ${names.length === 1 ? 'folder gave' : 'folders gave'} way to the library's links, kept in .before-link/ there: ${names.join(', ')}`),
    ...report.clashes.map((clash) => `skills: ${clash.left} not restored: the library keeps ${clash.name} from ${clash.kept}, which differs`),
    ...report.skipped.map((entry) => `skills: ${entry} not restored: a skill's folder name is a letter or digit and up to 63 of letters, digits, . _ -`),
    ...(report.snapshot ? [`skills: the restore's snapshot and journal are in ${report.snapshot}`] : []),
  ]
}
