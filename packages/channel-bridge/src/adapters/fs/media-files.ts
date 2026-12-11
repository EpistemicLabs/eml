import { promises as fs } from 'fs'
import { join, resolve, sep } from 'path'
import { randomUUID } from 'crypto'
import type { ThreadFile } from '@engramprotocol/channel-bridge-sdk'
import type { MediaFiles } from '../../ports/media-files'
import type { NewFile } from '../../ports/thread-store'

const EXTENSIONS: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }

/** The files of chat messages under one folder, one folder per account, owner-only. */
export class FsMediaFiles implements MediaFiles {
  private readonly root: string

  constructor(root: string) {
    this.root = resolve(root)
  }

  async save(accountId: string, file: ThreadFile): Promise<NewFile> {
    const dir = join(this.root, encodeURIComponent(accountId))
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    const path = join(dir, `${randomUUID()}.${EXTENSIONS[file.mimeType] ?? 'bin'}`)
    await fs.writeFile(path, file.data, { mode: 0o600, flag: 'wx' })
    return { path, mimeType: file.mimeType, bytes: file.data.byteLength }
  }

  async read(path: string): Promise<Uint8Array | null> {
    if (!this.inside(path)) return null
    try {
      return new Uint8Array(await fs.readFile(path))
    } catch {
      return null
    }
  }

  async list(before: string): Promise<string[]> {
    const cutoff = Date.parse(before)
    const found: string[] = []
    for (const account of await entries(this.root)) {
      const dir = join(this.root, account)
      for (const name of await entries(dir)) {
        const path = join(dir, name)
        const stat = await fs.stat(path).catch(() => null)
        if (stat?.isFile() && stat.mtimeMs < cutoff) found.push(path)
      }
    }
    return found
  }

  async remove(path: string): Promise<void> {
    if (this.inside(path)) await fs.rm(path, { force: true })
  }

  async keepOnly(accountIds: readonly string[]): Promise<void> {
    const kept = new Set(accountIds.map((id) => encodeURIComponent(id)))
    for (const account of await entries(this.root)) {
      if (!kept.has(account)) await fs.rm(join(this.root, account), { recursive: true, force: true })
    }
  }

  /** Only files below the root are read or removed, whatever a stored path says. */
  private inside(path: string): boolean {
    return resolve(path).startsWith(`${this.root}${sep}`)
  }
}

async function entries(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir)
  } catch {
    return []
  }
}
