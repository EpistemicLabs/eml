import * as fs from 'node:fs'
import * as path from 'node:path'
import { isSkillName, type FoundSkill } from '../../domain/space-skills.js'
import type { LibrarySkill } from '../../domain/skill-catalogue.js'
import { platform } from '../platform/index.js'

/**
 * The skill library on disk (<home>/library/skills, paths.ts LIBRARY_DIR): one folder per skill, the EML skills the
 * cockpit ships among them (providers/shared.ts installManagedSkills), each linked into the skills/ folder of every
 * CLI folder, so every subscription and agent sees one copy. Which of them a space's sessions load is the space's
 * off lists (domain/space-skills.ts).
 *
 *   syncLinks       each library entry a link in each CLI skills folder (a junction on Windows); a correct link stays,
 *                   a copy the cockpit made there gives way to the link, the user's own folder stays; a link into the
 *                   library whose entry is gone goes. Nothing throws: what is in the way or unreadable is reported.
 *   foundInLibrary  what the library holds, as domain/space-skills.ts takes it (librarySkills: as the catalogue lists it)
 *
 * synced/ (claude.ai's skills) and .trash in the library are never linked, and a link into them never removed.
 */

/** In the SKILL.md of a skill the cockpit installed: one with it is the cockpit's to replace, one without the user's. */
export const MANAGED_SKILL_MARKER = 'managed-by: engramprotocol-setup'

/** Library folders that are no skill of their own. */
const NOT_LINKED = new Set(['synced', '.trash'])

export interface SkillLinkOptions {
  /** The OS the links are made for (tests pass 'win32' to see a junction). */
  os?: string
  symlink?: (target: string, path: string, type?: fs.symlink.Type | null) => void
  /** What a link says it points at (tests pass one that answers as Windows does for a junction). */
  readlink?: (path: string) => string
}

/** What a sync did, each a path; `problems` as sentences for the log. */
export interface SkillLinkReport {
  made: string[]
  replaced: string[]
  /** A copy of the cockpit's that held more than its SKILL.md, moved into the CLI folder's .before-link/ for the link. */
  setAside: string[]
  pruned: string[]
  /** A folder or file of the user's where a link would go: left as it is. */
  leftAlone: string[]
  /** Library entries whose name breaks the rule (domain/space-skills.ts SKILL_NAME_RULE). */
  skipped: string[]
  problems: string[]
}

const lstatOf = (file: string): fs.Stats | null => { try { return fs.lstatSync(file) } catch { return null } }
const realOf = (file: string): string | null => { try { return fs.realpathSync(file) } catch { return null } }
const errorText = (err: unknown) => (err as Error).message

/**
 * A link's target as a plain path: Windows reads a junction back with the NT prefix (\\?\C:\…, \??\C:\…,
 * \\?\UNC\server\share\…), which no other path carries. fs.mkdirSync with `recursive` gives the first folder it
 * made back the same way.
 */
export function plainLinkTarget(target: string): string {
  const prefix = /^(?:\\\\\?\\|\\\?\?\\)/.exec(target)
  if (!prefix) return target
  const rest = target.slice(prefix[0].length)
  return /^UNC\\/i.test(rest) ? `\\\\${rest.slice(4)}` : rest
}

/** Whether `child` lies within `parent` (or is it). */
export const within = (parent: string, child: string): boolean => {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** Whether a SKILL.md says the cockpit installed it. */
export function managed(dir: string): boolean {
  try { return fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').includes(MANAGED_SKILL_MARKER) } catch { return false }
}

/** The library's skills to link: its folders with a name of the rule; the others reported in `skipped`. Null when it cannot be read. */
function libraryEntries(libraryDir: string, report: SkillLinkReport): string[] | null {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(libraryDir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    report.problems.push(`the skill library ${libraryDir} cannot be read — ${errorText(err)}`)
    return null
  }
  const names: string[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (NOT_LINKED.has(entry.name)) continue
    // A skill linked in from elsewhere (another repository) is one like any other; a link leading nowhere is reported.
    if (entry.isSymbolicLink()) {
      let target: fs.Stats
      try {
        target = fs.statSync(path.join(libraryDir, entry.name))
      } catch (err) {
        report.problems.push(`the library entry ${path.join(libraryDir, entry.name)} is a link that leads nowhere: not linked — ${errorText(err)}`)
        continue
      }
      if (!target.isDirectory()) continue
    } else if (!entry.isDirectory()) continue
    if (isSkillName(entry.name)) names.push(entry.name)
    else report.skipped.push(path.join(libraryDir, entry.name))
  }
  return names
}

export function syncLinks(libraryDir: string, cliSkillDirs: string[], options: SkillLinkOptions = {}): SkillLinkReport {
  const os = options.os ?? platform.os
  const symlink = options.symlink ?? ((target, file, type) => fs.symlinkSync(target, file, type))
  const readlink = options.readlink ?? ((file) => fs.readlinkSync(file))
  /** Where a link in `dir` points, as a plain absolute path. */
  const pointsOf = (dir: string, file: string) => path.resolve(dir, plainLinkTarget(readlink(file)))
  const report: SkillLinkReport = { made: [], replaced: [], setAside: [], pruned: [], leftAlone: [], skipped: [], problems: [] }
  const names = libraryEntries(libraryDir, report)
  // A library that cannot be read links nothing and removes nothing: its entries may all be there.
  if (names === null) return report
  const realLibrary = realOf(libraryDir) ?? path.resolve(libraryDir)
  const intoLibrary = (points: string) => within(libraryDir, points) || within(realLibrary, points)
  const intoKept = (points: string) => [libraryDir, realLibrary].some((root) => [...NOT_LINKED].some((name) => within(path.join(root, name), points)))
  const link = (target: string, entry: string) => symlink(target, entry, os === 'win32' ? 'junction' : 'dir')

  for (const dir of cliSkillDirs) {
    try {
      if (names.length > 0) fs.mkdirSync(dir, { recursive: true })
      for (const name of names) {
        const target = path.join(libraryDir, name)
        const entry = path.join(dir, name)
        const stat = lstatOf(entry)
        if (!stat) { link(target, entry); report.made.push(entry); continue }
        if (stat.isSymbolicLink()) {
          const points = pointsOf(dir, entry)
          if (points === path.resolve(target) || realOf(entry) === realOf(target)) continue
          // A link of the user's to elsewhere stays; one into the library that leads to another entry is the cockpit's.
          if (!intoLibrary(points) || intoKept(points)) { report.leftAlone.push(entry); continue }
          fs.rmSync(entry, { force: true })
          link(target, entry)
          report.replaced.push(entry)
          continue
        }
        if (stat.isDirectory() && managed(entry)) {
          replaceCopy(dir, name, () => link(target, entry), report)
          report.replaced.push(entry)
          continue
        }
        report.leftAlone.push(entry)
      }
      prune(dir, (file) => { const points = pointsOf(dir, file); return intoLibrary(points) && !intoKept(points) }, report)
    } catch (err) {
      report.problems.push(`the skills folder ${dir} cannot be linked to the library — ${errorText(err)}`)
    }
  }
  return report
}

/** Where a CLI skills folder keeps a copy of the cockpit's that held more than its SKILL.md (never pruned, never linked). */
const BEFORE_LINK = '.before-link'

/**
 * Puts the link (`link`) in place of a copy the cockpit made in a CLI skills folder. The copy is moved aside first:
 * when the link cannot be made it is put back as it was; once the link is there it goes, or, holding more than its
 * SKILL.md (something the user added) or `keep`, stays in .before-link/ and is reported.
 */
function replaceCopy(dir: string, name: string, link: () => void, report: SkillLinkReport, keep = false): void {
  const holding = path.join(dir, BEFORE_LINK)
  fs.mkdirSync(holding, { recursive: true })
  let aside = path.join(holding, name)
  for (let n = 2; lstatOf(aside); n++) aside = path.join(holding, `${name}.${n}`)
  const entry = path.join(dir, name)
  fs.renameSync(entry, aside)
  const removeEmptyHolding = () => { if (fs.readdirSync(holding).length === 0) fs.rmdirSync(holding) }
  try {
    link()
  } catch (err) {
    fs.renameSync(aside, entry)
    removeEmptyHolding()
    throw err
  }
  const held = fs.readdirSync(aside)
  if (!keep && held.length === 1 && held[0] === 'SKILL.md') {
    fs.rmSync(aside, { recursive: true, force: true })
    removeEmptyHolding()
  } else {
    report.setAside.push(aside)
  }
}

/**
 * Puts the link to the library's entry `name` in place of a folder of the user's in a CLI skills folder, one the library
 * holds a copy of now (infrastructure/plugins/skill-restore.ts): the folder is kept in .before-link/; when the link
 * cannot be made it is put back as it was, and this throws. Where it was set aside.
 */
export function linkInPlace(libraryDir: string, dir: string, name: string, options: SkillLinkOptions = {}): string {
  const os = options.os ?? platform.os
  const symlink = options.symlink ?? ((target, file, type) => fs.symlinkSync(target, file, type))
  const report: SkillLinkReport = { made: [], replaced: [], setAside: [], pruned: [], leftAlone: [], skipped: [], problems: [] }
  replaceCopy(dir, name, () => symlink(path.join(libraryDir, name), path.join(dir, name), os === 'win32' ? 'junction' : 'dir'), report, true)
  return report.setAside[0]
}

/** Removes the links of a CLI skills folder that point into the library (`ours`) at an entry that is gone. */
function prune(dir: string, ours: (link: string) => boolean, report: SkillLinkReport): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw err
  }
  for (const entry of entries) {
    if (!entry.isSymbolicLink() || NOT_LINKED.has(entry.name)) continue
    const file = path.join(dir, entry.name)
    if (!ours(file) || fs.existsSync(file)) continue
    fs.rmSync(file, { force: true })
    report.pruned.push(file)
  }
}

/** One plain value of a SKILL.md's front matter (`key: value` on one line), or null. */
function frontValue(front: string, key: string): string | null {
  const line = new RegExp(`^${key}:\\s*(.+?)\\s*$`, 'm').exec(front)
  if (!line) return null
  // A quoted value ends at its closing quote; a plain one at a comment (" #"), as YAML reads it.
  const quoted = /^(["'])(.*?)\1(?:\s+#.*)?$/.exec(line[1])
  const value = quoted ? quoted[2] : line[1].replace(/\s+#.*$/, '')
  return value || null
}

/** The `name` and `description` a SKILL.md's front matter gives, each null when it gives none on one line. */
export function skillFrontMatter(text: string): { name: string | null; description: string | null } {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!front) return { name: null, description: null }
  return { name: frontValue(front[1], 'name'), description: frontValue(front[1], 'description') }
}

/** What a skill folder's SKILL.md front matter gives; nothing when it cannot be read. */
function skillMdFront(dir: string): { name: string | null; description: string | null } {
  let text: string
  try { text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8') } catch { return { name: null, description: null } }
  return skillFrontMatter(text)
}

/** A skill's description longer than this is cut. */
export const MAX_SKILL_DESCRIPTION = 1024

/**
 * The skills of the library as the catalogue lists them (domain/skill-catalogue.ts), each by its folder: the
 * cockpit's own (the managed marker) as EML skills, the others as library skills, with the name their SKILL.md gives
 * (the folder's when it gives none) and its description. An unreadable library holds none.
 */
export function librarySkills(libraryDir: string): LibrarySkill[] {
  const report: SkillLinkReport = { made: [], replaced: [], setAside: [], pruned: [], leftAlone: [], skipped: [], problems: [] }
  return (libraryEntries(libraryDir, report) ?? []).map((folder) => {
    const dir = path.join(libraryDir, folder)
    const front = skillMdFront(dir)
    return { id: `${managed(dir) ? 'eml' : 'lib'}:${folder}`, name: front.name ?? folder, description: front.description?.slice(0, MAX_SKILL_DESCRIPTION) ?? null }
  })
}

/** The skills of the library as domain/space-skills.ts takes them: each id with the name its SKILL.md gives. */
export function foundInLibrary(libraryDir: string): FoundSkill[] {
  return librarySkills(libraryDir).map(({ id, name }) => ({ id, name }))
}

/** A sync's report as log lines; none when there is nothing to say beyond the links made and kept. */
export function reportLines(report: SkillLinkReport): string[] {
  return [
    ...report.setAside.map((entry) => `${entry}: an older copy of a cockpit skill that held files of its own, set aside for its link`),
    ...report.leftAlone.map((entry) => `${entry} is not the library's: left as it is, so its library skill does not load there`),
    ...report.skipped.map((entry) => `${entry} is not linked: a skill's folder name is a letter or digit and up to 63 of letters, digits, . _ -`),
    ...report.problems,
  ]
}
