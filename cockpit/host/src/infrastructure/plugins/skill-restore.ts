import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { PROVIDER_IDS, type ProviderId } from '../../domain/agent-provider.js'
import { isOffEverywhere, restoreDone, restorePending, restorePlan, type RestoreAgent, type RestoreCandidate, type RestoreClash, type RestoreEarlier, type RestoreSource, type RestoreSpaces } from '../../domain/skill-restore.js'
import { subscriptionFolderOf } from '../../domain/subscription-folders.js'
import { platform } from '../platform/index.js'
import { appendJournal, newRunDir, readJournal, writeSnapshot } from '../runtime-migration-files.js'
import { linkInPlace, managed, plainLinkTarget, within, type SkillLinkOptions } from './skill-library.js'
import type { SkillStore } from './skill-store.js'

/**
 * The one-time restore of the skills an older cockpit kept outside the library (domain/skill-restore.ts) on a home:
 *
 *   <backups>/<stamp>/run.json       { kind: 'skills-restore' }: the folder is the restore's run
 *   <backups>/<stamp>/snapshot/      plugins/skills.json as it was, under its path relative to the home
 *   <backups>/<stamp>/snapshot/files.json   the files kept there
 *   <backups>/<stamp>/journal.jsonl  the plan, each step done, and { mark: 'done' } at the end
 *
 * In order: the snapshot; each skill copied into the library (a link stays a link to the same target; a link within a
 * skill's folder that leads out of it is made absolute, so it leads to the same place from the library), by way of a
 * hidden folder renamed into place, so a crash leaves no half copy under its name, and then its record (a record there
 * is already stays); each record an earlier run left off everywhere by its mistake taken away (domain/skill-restore.ts);
 * each real folder in a subscription folder that the library now has a copy of set aside in .before-link/ for
 * its link; then every step of RESTORE_STEPS in skills.json. Each skill is read and copied on its own: one that cannot
 * be is skipped and named in the report, gets no record, its copies in subscription folders stay, and the others go
 * on. A run that stops (a crash, a step that fails) is taken up again by the next start in the same folder: what it
 * did is found done, and a skill it copied without writing its record gets the record then. A home that ran only the
 * first step gets a run of its own for the second, which adopts only from the folders the first did not read; the
 * journals of the runs before say what they adopted and which records they wrote. The agents' old folders, the logins' (<home>/logins/<login>/<cli>-config, 0.26/0.27's) and the
 * old home folders are only read.
 */

export interface RestoreInput {
  home: string
  libraryDir: string
  /** backups/skills */
  backupsDir: string
  store: SkillStore
  /** Every subscription, each with the CLI of its folder. */
  subscriptions: Array<{ id: string; cli: ProviderId }>
  agents: RestoreHomeAgent[]
  spaces: RestoreSpaces
  now?: () => Date
  /** Copies a skill's folder into the library, links within kept as links (tests pass one that fails). */
  copy?: (from: string, to: string) => void
  symlink?: SkillLinkOptions['symlink']
}

/** An agent as the restore reads its folders: what its record names (none when the record cannot be read). */
export interface RestoreHomeAgent extends RestoreAgent {
  /** Its own config folders the record names, one per CLI. */
  configDirs: string[]
  /** Its account folders the record names. */
  accountDirs: string[]
  /** The login of 0.26/0.27 it was made on; null for none. */
  login: string | null
}

export interface RestoreReport {
  /** The run's folder; null when there was nothing to restore. */
  snapshot: string | null
  adopted: Array<{ name: string; from: string }>
  /** Real folders in a subscription folder that gave way to their link. */
  relinked: string[]
  clashes: RestoreClash[]
  /** Skills not restored: a name that breaks the rule, a folder that cannot be read or copied; `why` in words. */
  skipped: RestoreSkipped[]
  /** Skills an earlier run left off everywhere by its mistake that are on everywhere again, by name. */
  reopened: string[]
}

export interface RestoreSkipped {
  path: string
  why: string
}

type JournalLine =
  | { plan: { adopt: string[]; relink: string[]; clashes: RestoreClash[] } }
  | { adopting: string; from: string }
  | { adopted: string; from: string }
  | { records: string[] }
  | { skipped: string; why: string }
  | { reopened: string }
  | { linked: string; aside: string }
  | { failed: string }
  | { mark: 'done' }

/** A copy on its way into the library: no skill's name starts with a dot, so nothing links it meanwhile. */
const RESTORING = '.restoring-'
/** Folders of a skills folder that are no skill of the user's. */
const NOT_SKILLS = new Set(['synced'])
/** <home>/logins: the logins of 0.26/0.27, one folder each with a config folder per CLI; only read. */
const LOGINS = 'logins'

const lstatOf = (file: string): fs.Stats | null => { try { return fs.lstatSync(file) } catch { return null } }
const statOf = (file: string): fs.Stats | null => { try { return fs.statSync(file) } catch { return null } }
const linkTarget = (file: string) => path.resolve(path.dirname(file), plainLinkTarget(fs.readlinkSync(file)))

/**
 * A digest of a folder's files and links (their paths, bytes and where they lead), to tell two copies apart. A link is
 * taken by where it leads: within the folder by its path there, else by its absolute path, so a copy whose links lead
 * to the same places is the same however each link is written.
 */
function digestOf(dir: string): string {
  const hash = createHash('sha256')
  const walk = (at: string, rel: string) => {
    for (const name of fs.readdirSync(at).sort()) {
      const full = path.join(at, name)
      const key = rel ? `${rel}/${name}` : name
      const stat = fs.lstatSync(full)
      if (stat.isSymbolicLink()) {
        const target = linkTarget(full)
        hash.update(`L ${key} ${within(dir, target) ? `in ${path.relative(dir, target)}` : `out ${target}`}\n`)
      } else if (stat.isDirectory()) { hash.update(`D ${key}\n`); walk(full, key) }
      else if (stat.isFile()) hash.update(`F ${key} ${createHash('sha256').update(fs.readFileSync(full)).digest('hex')}\n`)
    }
  }
  walk(dir, '')
  return `dir:${hash.digest('hex')}`
}

/** What an entry holds: a link's target, or the digest of a folder. Throws when the folder cannot be read. */
const contentOf = (entry: string, stat: fs.Stats) => (stat.isSymbolicLink() ? `link:${linkTarget(entry)}` : digestOf(entry))

const NAME_RULE = 'a skill\'s folder name is a letter or digit and up to 63 of letters, digits, . _ -'

/** Whether a path leads into the library, by its path or its real one. */
function leadsIntoLibrary(libraryDir: string): (target: string) => boolean {
  const realLibrary = (() => { try { return fs.realpathSync(libraryDir) } catch { return path.resolve(libraryDir) } })()
  return (target) => within(libraryDir, target) || within(realLibrary, target)
}

/** The names of the links of a skills folder that lead into the library, whether or not their entry is still there. */
function libraryLinksIn(dir: string, libraryDir: string): string[] {
  const intoLibrary = leadsIntoLibrary(libraryDir)
  return folderEntries(dir).flatMap((entry) => {
    if (!lstatOf(entry)?.isSymbolicLink()) return []
    try { return intoLibrary(linkTarget(entry)) ? [path.basename(entry)] : [] } catch { return [] }
  })
}

/**
 * The skills of one skills folder the restore may adopt: real folders with a SKILL.md, and (`links`) links to one,
 * none of them the cockpit's (the managed marker) or the library's; never synced/, .trash, .before-link or a copy on its
 * way. In name order; one whose folder cannot be read goes to `unreadable`.
 */
function skillsIn(dir: string, source: RestoreSource, libraryDir: string, links: boolean, firstStep: boolean, unreadable: RestoreSkipped[]): RestoreCandidate[] {
  let names: string[]
  try { names = fs.readdirSync(dir).sort() } catch { return [] }
  const intoLibrary = leadsIntoLibrary(libraryDir)
  return names.flatMap((name): RestoreCandidate[] => {
    if (name.startsWith('.') || NOT_SKILLS.has(name)) return []
    const entry = path.join(dir, name)
    const stat = lstatOf(entry)
    if (!stat) return []
    if (stat.isSymbolicLink()) {
      if (!links) return []
      if (intoLibrary(linkTarget(entry))) return []
    } else if (!stat.isDirectory()) return []
    if (!statOf(path.join(entry, 'SKILL.md'))?.isFile() || managed(entry)) return []
    try {
      return [{ name, path: entry, source, content: contentOf(entry, stat), firstStep }]
    } catch (err) {
      unreadable.push({ path: entry, why: `it cannot be read — ${(err as Error).message}` })
      return []
    }
  })
}

const folderEntries = (dir: string): string[] => { try { return fs.readdirSync(dir).sort().map((name) => path.join(dir, name)) } catch { return [] } }

/** A config folder the restore reads: under which source, and whether the links of its skills folder count. */
export interface RestoreFolder {
  dir: string
  source: RestoreSource
  links: boolean
}

/**
 * Every config folder the restore reads, in its order: each agent's own folders (those its record names, then
 * agents/<agent>/<cli>-config), its account folders (named, then agents/<agent>/accounts/<account>/<cli>-config), the
 * login folders an agent was made on or whose record names them (as that agent's, once per agent), the subscription
 * folders, the old home's, and the login folders no agent claims (as the old home's). A folder may be listed twice.
 */
export function restoreFolders(input: Pick<RestoreInput, 'home' | 'subscriptions' | 'agents'>): RestoreFolder[] {
  const agentsDir = path.join(input.home, 'agents')
  const loginsDir = path.join(input.home, LOGINS)
  const cliFolders = (dir: string) => PROVIDER_IDS.map((cli) => path.join(dir, `${cli}-config`))
  const asAgent = (agent: RestoreHomeAgent, dirs: string[]): RestoreFolder[] =>
    dirs.map((dir) => ({ dir, source: { kind: 'agent', agent: agent.id }, links: true }))
  const claimants = (login: string) => input.agents.filter((agent) =>
    agent.login === login || [...agent.configDirs, ...agent.accountDirs].some((dir) => within(path.join(loginsDir, login), dir)))
  const logins = folderEntries(loginsDir).map((dir) => path.basename(dir))
  return [
    ...input.agents.flatMap((agent) => asAgent(agent, [...agent.configDirs, ...cliFolders(path.join(agentsDir, agent.id))])),
    ...input.agents.flatMap((agent) => asAgent(agent, [...agent.accountDirs, ...folderEntries(path.join(agentsDir, agent.id, 'accounts')).flatMap(cliFolders)])),
    ...logins.flatMap((login) => claimants(login).flatMap((agent) => asAgent(agent, cliFolders(path.join(loginsDir, login))))),
    ...input.subscriptions.map((sub): RestoreFolder => ({ dir: subscriptionFolderOf(input.home, sub.id, sub.cli), source: { kind: 'subscription', subscription: sub.id }, links: false })),
    ...cliFolders(input.home).map((dir): RestoreFolder => ({ dir, source: { kind: 'home' }, links: true })),
    ...logins.filter((login) => claimants(login).length === 0).flatMap((login) => cliFolders(path.join(loginsDir, login)))
      .map((dir): RestoreFolder => ({ dir, source: { kind: 'home' }, links: true })),
  ]
}

/**
 * Every skill the restore may adopt, in its order: the skills folder of each folder of restoreFolders. On a clash of a
 * name the agent's own version wins. A folder read twice under one source is read once; read under two, it gives the
 * same content to both. Each skill says whether the first step read its folder too. A skill whose folder cannot be read
 * is in `unreadable` instead. `linked`: the names the subscription folders link into the library, only to tell which
 * skills the user removed from it; such a link is never adopted.
 */
export function restoreCandidates(input: Pick<RestoreInput, 'home' | 'libraryDir' | 'subscriptions' | 'agents'>): { found: RestoreCandidate[]; unreadable: RestoreSkipped[]; linked: string[] } {
  const agentsDir = path.join(input.home, 'agents')
  const reads = restoreFolders(input).map((folder): RestoreFolder => ({ ...folder, dir: path.join(folder.dir, 'skills') }))
  const subscriptionReads = reads.filter((read) => read.source.kind === 'subscription')
  const homeReads = PROVIDER_IDS.map((cli) => path.join(input.home, `${cli}-config`, 'skills'))
  // The folders the first step read: each agent's Claude Code folder and those of its account folders, the subscription
  // folders, the old home's.
  const firstStep = new Set([
    ...input.agents.flatMap((agent) => [path.join(agentsDir, agent.id), ...folderEntries(path.join(agentsDir, agent.id, 'accounts'))].map((dir) => path.join(dir, 'claude-config', 'skills'))),
    ...subscriptionReads.map((read) => read.dir),
    ...homeReads,
  ].map((dir) => path.resolve(dir)))
  const seen = new Set<string>()
  const unreadable: RestoreSkipped[] = []
  const found = reads.flatMap((read) => {
    const dir = path.resolve(read.dir)
    const key = JSON.stringify([dir, read.source])
    if (seen.has(key)) return []
    seen.add(key)
    return skillsIn(read.dir, read.source, input.libraryDir, read.links, firstStep.has(dir), unreadable)
  })
  const linked = [...new Set(subscriptionReads.flatMap((read) => libraryLinksIn(read.dir, input.libraryDir)))]
  return { found, unreadable: unreadable.filter((one, i) => unreadable.findIndex((other) => other.path === one.path) === i), linked }
}

/**
 * What the library holds, by name: each entry's content (one that cannot be read matches nothing). `ours`: entries the
 * open run copied in itself, left out so the run takes them up again.
 */
function libraryContents(libraryDir: string, ours: Set<string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of folderEntries(libraryDir)) {
    const name = path.basename(entry)
    const stat = lstatOf(entry)
    if (name.startsWith('.') || NOT_SKILLS.has(name) || ours.has(name) || !stat) continue
    try { out[name] = contentOf(entry, stat) } catch { out[name] = `unreadable:${entry}` }
  }
  return out
}

/** What marks a folder in backups/skills as a run of the restore; any other folder there is not taken up. */
const RUN_FILE = 'run.json'
const RUN_KIND = 'skills-restore'

const isRestoreRun = (dir: string): boolean => {
  try {
    const run: unknown = JSON.parse(fs.readFileSync(path.join(dir, RUN_FILE), 'utf8'))
    return typeof run === 'object' && run !== null && 'kind' in run && run.kind === RUN_KIND
  } catch {
    return false
  }
}

const restoreRuns = (backupsDir: string): string[] => folderEntries(backupsDir).filter((dir) => lstatOf(dir)?.isDirectory() && isRestoreRun(dir))
const journalOf = (run: string): JournalLine[] => readJournal<JournalLine>(path.join(run, 'journal.jsonl'))
const finished = (journal: JournalLine[]): boolean => journal.some((line) => 'mark' in line && line.mark === 'done')

/** The run a stopped restore left (the last of its runs, with no done mark), else null. */
function openRun(backupsDir: string): string | null {
  const last = restoreRuns(backupsDir).at(-1)
  if (!last) return null
  return finished(journalOf(last)) ? null : last
}

/**
 * What the runs of the restore before did, out of their journals: the names the finished ones copied into the
 * library, the records any of them wrote and the skills any of them skipped (the open run's too). Nothing when
 * backups/skills is gone.
 */
function earlierRuns(backupsDir: string): Omit<RestoreEarlier, 'linked'> {
  const earlier: Omit<RestoreEarlier, 'linked'> = { adopted: [], records: [], skipped: [] }
  for (const run of restoreRuns(backupsDir)) {
    const journal = journalOf(run)
    for (const line of journal) {
      if ('adopted' in line && finished(journal)) earlier.adopted.push(path.basename(line.adopted))
      if ('records' in line) earlier.records.push(...line.records)
      if ('skipped' in line) earlier.skipped.push(line.skipped)
    }
  }
  return earlier
}

function newRun(input: RestoreInput): string {
  const stamp = (input.now ?? (() => new Date()))().toISOString().replace(/[-:.]/g, '')
  const dir = newRunDir(input.backupsDir, stamp)
  fs.writeFileSync(path.join(dir, RUN_FILE), `${JSON.stringify({ kind: RUN_KIND })}\n`, { mode: 0o600 })
  writeSnapshot(dir, input.home, [input.store.file])
  return dir
}

const defaultCopy = (from: string, to: string) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })

/**
 * The links in a skill's copy (`copy`, of `source`) written relative to a place outside the skill, rewritten to that
 * place's absolute path, so they lead where they did; a link within the skill stays as it is.
 */
function absoluteOuterLinks(source: string, copy: string, symlink: NonNullable<RestoreInput['symlink']>): void {
  const walk = (rel: string) => {
    for (const entry of fs.readdirSync(path.join(copy, rel), { withFileTypes: true })) {
      const inner = path.join(rel, entry.name)
      const file = path.join(copy, inner)
      if (entry.isDirectory()) { walk(inner); continue }
      if (!entry.isSymbolicLink()) continue
      const raw = plainLinkTarget(fs.readlinkSync(file))
      if (path.isAbsolute(raw)) continue
      const target = path.resolve(path.dirname(path.join(source, inner)), raw)
      if (within(source, target)) continue
      fs.rmSync(file, { force: true })
      symlink(target, file, platform.os === 'win32' ? (statOf(target)?.isDirectory() ? 'junction' : 'file') : null)
    }
  }
  walk('')
}

/**
 * Copies a skill into the library under a hidden name, then renames it into place; an entry of its name there is the
 * open run's copy and stays. A copy that fails leaves no hidden folder behind.
 */
function adopt(input: RestoreInput, candidate: RestoreCandidate): string {
  const symlink = input.symlink ?? ((target, file, type) => fs.symlinkSync(target, file, type))
  fs.mkdirSync(input.libraryDir, { recursive: true })
  const into = path.join(input.libraryDir, candidate.name)
  if (lstatOf(into)) return into
  const temp = path.join(input.libraryDir, `${RESTORING}${candidate.name}`)
  fs.rmSync(temp, { recursive: true, force: true })
  try {
    if (lstatOf(candidate.path)?.isSymbolicLink()) symlink(linkTarget(candidate.path), temp, platform.os === 'win32' ? 'junction' : 'dir')
    else {
      (input.copy ?? defaultCopy)(candidate.path, temp)
      absoluteOuterLinks(candidate.path, temp, symlink)
    }
    fs.renameSync(temp, into)
  } catch (err) {
    fs.rmSync(temp, { recursive: true, force: true })
    throw err
  }
  return into
}

/**
 * The restore, once for all of RESTORE_STEPS: null when it was done before. A skill that cannot be read or copied is
 * skipped and the others go on. Throws when skills.json cannot be read or written, or a subscription folder's skill
 * cannot give way to its link: no step is marked done, and the next start takes the run up again.
 */
export async function restoreSkills(input: RestoreInput): Promise<RestoreReport | null> {
  const state = await input.store.read()
  if (!restorePending(state)) return null
  for (const leftover of folderEntries(input.libraryDir)) if (path.basename(leftover).startsWith(RESTORING)) fs.rmSync(leftover, { recursive: true, force: true })
  const open = openRun(input.backupsDir)
  const ours = new Set(open ? journalOf(open).flatMap((line) => ('adopting' in line ? [line.adopting] : [])) : [])
  const candidates = restoreCandidates(input)
  const plan = restorePlan(candidates.found, input.agents, input.spaces, libraryContents(input.libraryDir, ours), state, { ...earlierRuns(input.backupsDir), linked: candidates.linked })
  const report: RestoreReport = {
    snapshot: open,
    adopted: [],
    relinked: [],
    clashes: plan.clashes,
    skipped: [...plan.skipped.map((entry) => ({ path: entry, why: NAME_RULE })), ...candidates.unreadable],
    reopened: [],
  }
  if (plan.adopt.length === 0 && plan.relink.length === 0 && plan.reopen.length === 0 && !open) {
    await input.store.update(restoreDone)
    return report
  }
  const run = open ?? newRun(input)
  report.snapshot = run
  const journal = (line: JournalLine) => appendJournal(path.join(run, 'journal.jsonl'), line)
  journal({ plan: { adopt: plan.adopt.map((one) => one.path), relink: plan.relink.map((one) => one.path), clashes: plan.clashes } })
  for (const { path: entry, why } of report.skipped) journal({ skipped: entry, why })
  const notCopied = new Set<string>()
  try {
    for (const candidate of plan.adopt) {
      journal({ adopting: candidate.name, from: candidate.path })
      let into: string
      try {
        into = adopt(input, candidate)
      } catch (err) {
        const why = `it could not be copied into the library — ${(err as Error).message}`
        notCopied.add(candidate.name)
        report.skipped.push({ path: candidate.path, why })
        journal({ skipped: candidate.path, why })
        continue
      }
      journal({ adopted: into, from: candidate.path })
      report.adopted.push({ name: candidate.name, from: candidate.path })
      const id = `lib:${candidate.name}`
      const record = plan.state.skills[id]
      if (record && !state.skills[id]) {
        await input.store.update((current) => (current.skills[id] ? current : { ...current, skills: { ...current.skills, [id]: record } }))
        journal({ records: [id] })
      }
    }
    for (const { id, name } of plan.reopen) {
      let changed = false
      await input.store.update((current) => {
        const now = current.skills[id]
        if (!now || !isOffEverywhere(now)) return current
        changed = true
        const { [id]: _off, ...others } = current.skills
        return { ...current, skills: others }
      })
      if (!changed) continue
      journal({ reopened: id })
      report.reopened.push(name)
    }
    for (const candidate of plan.relink) {
      if (notCopied.has(candidate.name)) continue
      const aside = linkInPlace(input.libraryDir, path.dirname(candidate.path), candidate.name, input.symlink ? { symlink: input.symlink } : {})
      journal({ linked: candidate.path, aside })
      report.relinked.push(candidate.path)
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
    ...report.reopened.map((name) => `skills: ${name} is on again everywhere and in new spaces: the agents that had it run in no space`),
    ...report.skipped.map((entry) => `skills: ${entry.path} not restored: ${entry.why}`),
    ...(report.snapshot ? [`skills: the restore's snapshot and journal are in ${report.snapshot}`] : []),
  ]
}
