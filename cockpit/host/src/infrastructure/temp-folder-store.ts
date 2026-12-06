import * as fs from 'node:fs'
import * as path from 'node:path'
import type { FolderScan, TrashItem, TrashReason } from '../domain/temp-cleanup.js'
import { scanFolder } from './temp-scan.js'

/**
 * The sessions' temp folders and their trash on disk (domain/temp-cleanup.ts). Beside the sessions' root
 * (Platform.sessionTempRoot, `<…>/s`) the trash keeps one folder per item:
 *
 *   <…>/s/<folder>                       a session's temp folder
 *   <…>/trash/<id>/item.json             what it was: { id, sessionId, folder, movedAt, bytes, looksLikeData, kept, reason }
 *   <…>/trash/<id>/folder/               the folder itself, moved there by one rename
 *
 * The trash is on the same volume as the folders, so a move is a rename that copies nothing; a trash on another one
 * is refused. An id is `<folder>-<movedAt in ms>`; an id or a folder name that is not one safe path segment is refused
 * before anything is touched.
 *
 * A move writes item.json first and renames the folder in after it. A crash between the two leaves the folder where it
 * was and an item without its folder, which is skipped: not listed, never restored. The other order could leave a
 * folder in the trash that no item names, which nothing would find again.
 */

const SEGMENT = /^[A-Za-z0-9._-]{1,120}$/
const ITEM_FILE = 'item.json'
const FOLDER = 'folder'
const MODE = 0o700

/** One safe path segment: never '.', '..' or anything with a separator. */
export function validSegment(name: string): boolean {
  return SEGMENT.test(name) && name !== '.' && name !== '..'
}

const checked = (kind: string, name: string): string => {
  if (!validSegment(name)) throw new Error(`invalid ${kind}`)
  return name
}

const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'

const REASONS: ReadonlySet<string> = new Set<TrashReason>(['task_closed', 'no_task', 'run_done', 'orphan'])

/**
 * item.json as stored, read tolerantly: its id, folder, movedAt and bytes make an item; anything else that is there
 * must have its type, and what is missing reads as its default. A reason this version does not know reads as null, so
 * an item a newer version wrote is still listed, counted and purged. Null when it is not an item of this id.
 */
function itemOf(stored: unknown, id: string): TrashItem | null {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null
  const o = stored as Record<string, unknown>
  if (o.id !== id || typeof o.folder !== 'string' || !validSegment(o.folder) || typeof o.movedAt !== 'number' || typeof o.bytes !== 'number') return null
  const sessionId = o.sessionId ?? null
  const looksLikeData = o.looksLikeData ?? false
  const kept = o.kept ?? false
  const reason = o.reason ?? null
  if ((sessionId !== null && typeof sessionId !== 'string') || typeof looksLikeData !== 'boolean' || typeof kept !== 'boolean') return null
  if (reason !== null && typeof reason !== 'string') return null
  return {
    id, sessionId, folder: o.folder, movedAt: o.movedAt, bytes: o.bytes, looksLikeData, kept,
    reason: reason !== null && REASONS.has(reason) ? reason as TrashReason : null,
  }
}

/**
 * Throws unless `dir` is a real folder (not a link) inside the trash, on the trash's own volume: the guard before
 * anything is removed for good.
 */
export async function assertRemovable(dir: string, trashRoot: string): Promise<void> {
  const stat = await fs.promises.lstat(dir)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('not a folder')
  const [real, realRoot] = await Promise.all([fs.promises.realpath(dir), fs.promises.realpath(trashRoot)])
  if (!real.startsWith(realRoot + path.sep)) throw new Error('outside the trash')
  if (stat.dev !== (await fs.promises.stat(realRoot)).dev) throw new Error('on another volume than the trash')
}

export class TempFolderStore {
  readonly trashRoot: string

  constructor(readonly root: string) {
    this.trashRoot = path.join(path.dirname(root), 'trash')
  }

  /** The sessions' folders: real folders only, by name. */
  async folders(): Promise<string[]> {
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(this.root, { withFileTypes: true })
    } catch (err) {
      if (missing(err)) return []
      throw err
    }
    return entries.filter((entry) => entry.isDirectory() && validSegment(entry.name)).map((entry) => entry.name)
  }

  scan(folder: string): Promise<FolderScan> {
    return scanFolder(path.join(this.root, checked('folder', folder)))
  }

  /** Free bytes on the disk the folders are on (the nearest folder above them that exists); null when it cannot be told. */
  async free(): Promise<number | null> {
    for (let dir = path.dirname(this.root); ; dir = path.dirname(dir)) {
      try {
        const stats = await fs.promises.statfs(dir)
        return stats.bavail * stats.bsize
      } catch (err) {
        if (!missing(err) || path.dirname(dir) === dir) return null
      }
    }
  }

  /** Move a session's folder to the trash; nothing moves when it is not a real folder or the trash is on another volume. */
  async move(folder: string, meta: { sessionId: string | null; reason: TrashReason; bytes: number; looksLikeData: boolean }, movedAt: number): Promise<TrashItem | 'not_a_folder' | 'other_volume'> {
    const source = path.join(this.root, checked('folder', folder))
    const id = checked('id', `${folder}-${movedAt}`)
    await fs.promises.mkdir(this.trashRoot, { recursive: true, mode: MODE })
    const [stat, trash] = await Promise.all([fs.promises.lstat(source), fs.promises.stat(this.trashRoot)])
    if (stat.isSymbolicLink() || !stat.isDirectory()) return 'not_a_folder'
    if (stat.dev !== trash.dev) return 'other_volume'
    const itemDir = path.join(this.trashRoot, id)
    const item: TrashItem = { id, folder, movedAt, kept: false, ...meta }
    await fs.promises.mkdir(itemDir, { mode: MODE })
    try {
      await this.write(id, item)
      await fs.promises.rename(source, path.join(itemDir, FOLDER))
    } catch (err) {
      await fs.promises.rm(path.join(itemDir, ITEM_FILE), { force: true })
      await fs.promises.rmdir(itemDir)
      throw err
    }
    return item
  }

  /** The items in the trash; one without a whole item.json is not listed. */
  async items(): Promise<TrashItem[]> {
    let names: string[]
    try {
      names = await fs.promises.readdir(this.trashRoot)
    } catch (err) {
      if (missing(err)) return []
      throw err
    }
    const items = await Promise.all(names.filter(validSegment).map(async (id) => ((await this.hasFolder(id)) ? this.item(id) : null)))
    return items.filter((item): item is TrashItem => item !== null)
  }

  /** Whether an item holds its folder: one a crash left without it is skipped. */
  private async hasFolder(id: string): Promise<boolean> {
    return fs.promises.lstat(path.join(this.trashRoot, id, FOLDER)).then((stat) => stat.isDirectory(), () => false)
  }

  /** An item; null when there is none, or its item.json is not whole. */
  async item(id: string): Promise<TrashItem | null> {
    const file = path.join(this.trashRoot, checked('id', id), ITEM_FILE)
    try {
      return itemOf(JSON.parse(await fs.promises.readFile(file, 'utf8')), id)
    } catch {
      return null
    }
  }

  /** Put an item's folder back where it was; never over a folder that is there again. broken: the item has no folder. */
  async restore(id: string): Promise<'restored' | 'not_found' | 'target_exists' | 'broken'> {
    const item = await this.item(id)
    if (!item) return 'not_found'
    if (!(await this.hasFolder(id))) return 'broken'
    const target = path.join(this.root, item.folder)
    if (await fs.promises.lstat(target).then(() => true, () => false)) return 'target_exists'
    await fs.promises.mkdir(this.root, { recursive: true, mode: MODE })
    await fs.promises.rename(path.join(this.trashRoot, id, FOLDER), target)
    await this.drop(id)
    return 'restored'
  }

  /** Keep an item, or stop keeping it; null: no such item. What item.json holds that this version does not know stays. */
  async setKept(id: string, kept: boolean): Promise<TrashItem | null> {
    const file = path.join(this.trashRoot, checked('id', id), ITEM_FILE)
    let stored: unknown
    try {
      stored = JSON.parse(await fs.promises.readFile(file, 'utf8'))
    } catch {
      return null
    }
    const item = itemOf(stored, id)
    if (!item) return null
    await this.write(id, { ...(stored as Record<string, unknown>), kept })
    return { ...item, kept }
  }

  /** Delete an item for good with `remove`, after the guards (assertRemovable). */
  async remove(id: string, remove: (dir: string) => Promise<void>): Promise<'deleted' | 'not_found'> {
    const itemDir = path.join(this.trashRoot, checked('id', id))
    try {
      await fs.promises.lstat(itemDir)
    } catch (err) {
      if (missing(err)) return 'not_found'
      throw err
    }
    await assertRemovable(itemDir, this.trashRoot)
    await remove(itemDir)
    return 'deleted'
  }

  /**
   * At a session's start: when its folder is not there, put back the newest item of it from the trash. Returns that
   * item; null when the folder is there or the trash has none. Synchronous, like the start it is part of.
   */
  restoreNewestSync(folder: string): TrashItem | null {
    const target = path.join(this.root, checked('folder', folder))
    if (fs.existsSync(target)) return null
    let names: string[]
    try {
      names = fs.readdirSync(this.trashRoot)
    } catch (err) {
      if (missing(err)) return null
      throw err
    }
    const prefix = `${folder}-`
    const newest = names
      .filter((name) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
      .sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)))
      .map((id) => {
        try {
          if (!fs.lstatSync(path.join(this.trashRoot, id, FOLDER)).isDirectory()) return null
          return itemOf(JSON.parse(fs.readFileSync(path.join(this.trashRoot, id, ITEM_FILE), 'utf8')), id)
        } catch {
          return null
        }
      })
      .find((item): item is TrashItem => item !== null && item.folder === folder)
    if (!newest) return null
    fs.mkdirSync(this.root, { recursive: true, mode: MODE })
    fs.renameSync(path.join(this.trashRoot, newest.id, FOLDER), target)
    fs.rmSync(path.join(this.trashRoot, newest.id, ITEM_FILE), { force: true })
    fs.rmdirSync(path.join(this.trashRoot, newest.id))
    return newest
  }

  /** item.json, written whole: a new file renamed over the old one. */
  private async write(id: string, item: object): Promise<void> {
    const file = path.join(this.trashRoot, id, ITEM_FILE)
    const next = `${file}.next`
    await fs.promises.writeFile(next, `${JSON.stringify(item, null, 2)}\n`, { mode: 0o600 })
    await fs.promises.rename(next, file)
  }

  /** What is left of an item once its folder is back: its item.json and its own folder. */
  private async drop(id: string): Promise<void> {
    await fs.promises.rm(path.join(this.trashRoot, id, ITEM_FILE), { force: true })
    await fs.promises.rmdir(path.join(this.trashRoot, id))
  }
}
