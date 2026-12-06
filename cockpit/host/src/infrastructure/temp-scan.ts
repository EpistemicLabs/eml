import * as fs from 'node:fs'
import * as path from 'node:path'
import { looksLikeData, type FolderScan } from '../domain/temp-cleanup.js'

/**
 * A scan of a session's temp folder for the cleanup (domain/temp-cleanup.ts): what it takes on disk, when it last
 * changed, and what in it may matter. It reads with lstat and never follows a link, stays on the folder's own file
 * system, counts a hard-linked file once, and lets the host breathe every YIELD_EVERY entries: a folder of a million
 * files never blocks it. A part it cannot read makes the size "could not determine" (null), never a smaller number.
 */

const YIELD_EVERY = 500
/** How deep below the folder a git repository is looked for. */
const GIT_DEPTH = 6
const KEPT_FILE = /\.(bundle|patch|diff)$/i
const SKIPPED = new Set(['node_modules', '.git'])

const breathe = () => new Promise<void>((resolve) => { setImmediate(resolve) })

interface Pending {
  abs: string
  rel: string
  depth: number
  /** Below node_modules or .git: counted, but nothing in it is looked at. */
  skipped: boolean
}

export async function scanFolder(dir: string): Promise<FolderScan> {
  const top = await fs.promises.lstat(dir)
  const seen = new Set<string>()
  let bytes = top.blocks * 512
  let lastChange = top.mtimeMs
  let complete = top.isDirectory()
  let data = false
  let keptFiles = 0
  let entries = 0
  const gitDirs: string[] = []
  const pending: Pending[] = complete ? [{ abs: dir, rel: '', depth: 0, skipped: false }] : []
  while (pending.length) {
    const at = pending.pop()!
    let handle: fs.Dir
    try {
      handle = await fs.promises.opendir(at.abs)
    } catch {
      complete = false
      continue
    }
    try {
      for await (const entry of handle) {
        entries += 1
        if (entries % YIELD_EVERY === 0) await breathe()
        const abs = path.join(at.abs, entry.name)
        const rel = at.rel ? path.join(at.rel, entry.name) : entry.name
        let stat: fs.Stats
        try {
          stat = await fs.promises.lstat(abs)
        } catch (err) {
          // Gone since the folder was listed: nothing to count. Anything else could not be read.
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') complete = false
          continue
        }
        // Another file system mounted inside: neither entered nor counted.
        if (stat.dev !== top.dev) continue
        if (stat.nlink > 1 && !stat.isDirectory()) {
          const inode = `${stat.dev}:${stat.ino}`
          if (seen.has(inode)) continue
          seen.add(inode)
        }
        bytes += stat.blocks * 512
        lastChange = Math.max(lastChange, stat.mtimeMs)
        if (entry.name === '.git' && !at.skipped && at.depth <= GIT_DEPTH && (stat.isDirectory() || stat.isFile())) gitDirs.push(at.rel)
        if (stat.isDirectory()) {
          pending.push({ abs, rel, depth: at.depth + 1, skipped: at.skipped || SKIPPED.has(entry.name) })
        } else if (!at.skipped) {
          if (stat.isFile() && KEPT_FILE.test(entry.name)) keptFiles += 1
          if (!data && looksLikeData(rel)) data = true
        }
      }
    } catch {
      complete = false
    }
  }
  return { bytes: complete ? bytes : null, lastChange, looksLikeData: data, gitDirs, keptFiles }
}
