import * as fs from 'node:fs'
import * as path from 'node:path'
import { platform } from '../platform/index.js'
import { newRunDir, readJournal, writeSnapshot } from '../runtime-migration-files.js'
import { asObject } from './json-object.js'
import { plainLinkTarget, within, type SkillLinkOptions } from './skill-library.js'

/**
 * What the one-time restores of a home share (skill-restore.ts, claude-plugin-restore.ts): their run folders and the
 * copy of a folder into place.
 *
 *   <backups>/<stamp>/run.json       { kind }: the folder is a run of that restore; any other folder there is not taken up
 *   <backups>/<stamp>/snapshot/      the files the run may change, as they were (writeSnapshot)
 *   <backups>/<stamp>/journal.jsonl  what the run did, { mark: 'done' } at the end; a run without it is taken up again
 *
 * A folder is copied in under a hidden name (.restoring-<name>) and renamed into place, so a crash leaves no half copy
 * under its name; a link stays a link to the same target, and a link within the folder that leads out of it is made
 * absolute, so it leads to the same place from the copy.
 */

/** A copy on its way into place: no entry's name starts with a dot, so nothing takes it up meanwhile. */
export const RESTORING = '.restoring-'
const RUN_FILE = 'run.json'

/** Copies a folder, links within kept as written. */
export type FolderCopy = (from: string, to: string) => void
export type Symlink = NonNullable<SkillLinkOptions['symlink']>

const lstatOf = (file: string): fs.Stats | null => { try { return fs.lstatSync(file) } catch { return null } }
const statOf = (file: string): fs.Stats | null => { try { return fs.statSync(file) } catch { return null } }
const folderEntries = (dir: string): string[] => { try { return fs.readdirSync(dir).sort().map((name) => path.join(dir, name)) } catch { return [] } }

/** Where a link leads, as an absolute path. Throws when it is no link. */
export const linkTarget = (file: string): string => path.resolve(path.dirname(file), plainLinkTarget(fs.readlinkSync(file)))

const isRun = (dir: string, kind: string): boolean => {
  try {
    return asObject(JSON.parse(fs.readFileSync(path.join(dir, RUN_FILE), 'utf8')))?.kind === kind
  } catch {
    return false
  }
}

/** The runs of the restore of `kind` in its backups folder, in their order. */
export const restoreRuns = (backupsDir: string, kind: string): string[] => folderEntries(backupsDir).filter((dir) => lstatOf(dir)?.isDirectory() && isRun(dir, kind))

/** The lines of a run's journal. */
export const journalOf = <T>(run: string): T[] => readJournal<T>(path.join(run, 'journal.jsonl'))

/** Whether a journal ends its run. */
export const finished = (journal: ReadonlyArray<object>): boolean => journal.some((line) => 'mark' in line && line.mark === 'done')

/** The run a stopped restore of `kind` left (the last of its runs, with no done mark), else null. */
export function openRun(backupsDir: string, kind: string): string | null {
  const last = restoreRuns(backupsDir, kind).at(-1)
  if (!last) return null
  return finished(journalOf<object>(last)) ? null : last
}

/** A new run of the restore of `kind`, stamped `now`, with the snapshot of `files` (those there are). Its folder. */
export function newRun(backupsDir: string, kind: string, now: Date, home: string, files: string[]): string {
  const dir = newRunDir(backupsDir, now.toISOString().replace(/[-:.]/g, ''))
  fs.writeFileSync(path.join(dir, RUN_FILE), `${JSON.stringify({ kind })}\n`, { mode: 0o600 })
  writeSnapshot(dir, home, files)
  return dir
}

const defaultCopy: FolderCopy = (from, to) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })
const defaultSymlink: Symlink = (target, file, type) => fs.symlinkSync(target, file, type)

/**
 * The links in a copy (`copy`, of `source`) written relative to a place outside the source, rewritten to that place's
 * absolute path, so they lead where they did; a link within the source stays as it is.
 */
function absoluteOuterLinks(source: string, copy: string, symlink: Symlink): void {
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

/** The hidden name a folder is copied in under on its way to `into`. */
export const restoringOf = (into: string): string => path.join(path.dirname(into), `${RESTORING}${path.basename(into)}`)

/**
 * Copies the folder `from` to `into` by way of its hidden name: a link as a link to the same target (absolute), a
 * folder with its outer links made absolute. An entry there already stays: false. A copy that fails leaves no hidden
 * folder behind and throws.
 */
export function copyIntoPlace(from: string, into: string, options: { copy?: FolderCopy; symlink?: Symlink } = {}): boolean {
  if (lstatOf(into)) return false
  const symlink = options.symlink ?? defaultSymlink
  const temp = restoringOf(into)
  fs.rmSync(temp, { recursive: true, force: true })
  try {
    if (lstatOf(from)?.isSymbolicLink()) symlink(linkTarget(from), temp, platform.os === 'win32' ? 'junction' : 'dir')
    else {
      (options.copy ?? defaultCopy)(from, temp)
      absoluteOuterLinks(from, temp, symlink)
    }
    fs.renameSync(temp, into)
  } catch (err) {
    fs.rmSync(temp, { recursive: true, force: true })
    throw err
  }
  return true
}
