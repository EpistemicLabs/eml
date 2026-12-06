import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import type * as http from 'node:http'
import { MAX_FILE_BYTES, sanitizeFileName, UPLOAD_ID } from './domain/chat-attachments.js'
import { CHAT_FILES_DIR } from './paths.js'

/**
 * Files of any type attached to chat messages (POST /api/sessions/<id>/files). The body is the raw file, no
 * multipart, streamed to disk: <home>/chat-files/<session id>/<upload id>/<its sanitized name>, owner-only. The
 * message names the file by its upload id; the agent gets its absolute path (domain/chat-attachments.ts). The folder
 * goes with the session (the ledger's remove), and at boot a folder whose session nobody knows goes too.
 */

export class ChatFileError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

/** A file as a message shows it; `size` null: it is gone. */
export interface ChatFileRef {
  name: string
  size: number | null
  path: string
}

const DIR_MODE = 0o700
// How long the files of a session nobody knows are kept: a new chat is in the ledger only once its message is sent.
const UNKNOWN_KEPT_MS = 24 * 60 * 60 * 1000
const FILE_MODE = 0o600
// Where a file is written until it is complete.
const PART = '.part'

const tooLarge = () => new ChatFileError(413, 'FILE_TOO_LARGE', 'A file can be at most 50 MB.')
const gone = () => new ChatFileError(404, 'NOT_FOUND', 'That file is gone. Attach it again.')

export class ChatFileStore {
  constructor(private readonly root = CHAT_FILES_DIR, private readonly log: (line: string) => void = () => {}) {}

  /** The session's folder, as the paths of its files start: its real path once it exists. */
  sessionDir(sessionId: string): string {
    const dir = this.folderOf(sessionId)
    try {
      return fs.realpathSync(dir)
    } catch {
      return dir
    }
  }

  /** The session's folder, made when it is not there yet. */
  ensureDir(sessionId: string): string {
    fs.mkdirSync(this.folderOf(sessionId), { recursive: true, mode: DIR_MODE })
    return this.sessionDir(sessionId)
  }

  /** Store the request's body under its name; refuses an empty one and one over 50 MB, and then keeps nothing. */
  async save(sessionId: string, name: string, req: http.IncomingMessage): Promise<{ id: string; name: string; size: number }> {
    // Announced too large: drained, not cut off, so the client gets a clean 413 instead of a reset connection.
    if (Number(req.headers['content-length']) > MAX_FILE_BYTES) {
      req.resume()
      throw tooLarge()
    }
    const stored = sanitizeFileName(name)
    const id = randomUUID()
    const dir = path.join(this.ensureDir(sessionId), id)
    fs.mkdirSync(dir, { mode: DIR_MODE })
    try {
      const size = await receive(req, path.join(dir, PART))
      if (size === 0) throw new ChatFileError(400, 'INVALID_INPUT', 'The file is empty.')
      fs.renameSync(path.join(dir, PART), path.join(dir, stored))
      return { id, name: stored, size }
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true })
      throw error
    }
  }

  /** A stored file of this session by its upload id; anything else is gone. */
  resolve(sessionId: string, id: string): ChatFileRef {
    if (!UPLOAD_ID.test(id)) throw gone()
    const dir = path.join(this.sessionDir(sessionId), id)
    let names: string[]
    try {
      names = fs.readdirSync(dir).filter((entry) => entry !== PART)
    } catch {
      throw gone()
    }
    const file = names.length === 1 ? path.join(dir, names[0]) : null
    const ref = file ? this.describe(file) : null
    if (!ref || ref.size === null) throw gone()
    return ref
  }

  /** A file a message names, as it is now. */
  describe(file: string): ChatFileRef {
    const name = path.basename(file)
    try {
      const stat = fs.statSync(file)
      return { name, size: stat.isFile() ? stat.size : null, path: file }
    } catch {
      return { name, size: null, path: file }
    }
  }

  /** The session is gone: its files go too. */
  remove(sessionId: string): void {
    let dir: string
    try {
      dir = this.folderOf(sessionId)
    } catch {
      return
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch (err) {
      this.log(`[chat] the files of ${sessionId} could not be removed: ${(err as NodeJS.ErrnoException).code}`)
    }
  }

  /** At boot: the folders of sessions `known` does not know go once they are a day old (a new chat whose message was never sent). */
  sweep(known: (sessionId: string) => boolean, now = Date.now()): void {
    let folders: string[]
    try {
      folders = fs.readdirSync(this.root)
    } catch {
      return
    }
    for (const folder of folders) {
      let sessionId: string
      try {
        sessionId = decodeURIComponent(folder)
      } catch {
        continue
      }
      if (!known(sessionId) && this.olderThan(folder, now - UNKNOWN_KEPT_MS)) this.remove(sessionId)
    }
  }

  private olderThan(folder: string, at: number): boolean {
    try {
      return fs.statSync(path.join(this.root, folder)).mtimeMs < at
    } catch {
      return false
    }
  }

  private folderOf(sessionId: string): string {
    const folder = encodeURIComponent(sessionId)
    // One folder per session, never the one above or the root itself.
    if (/^\.*$/.test(folder)) throw gone()
    return path.join(this.root, folder)
  }
}

/** Writes the body to `file` as it comes, with backpressure; resolves with its size once it is complete. */
function receive(req: http.IncomingMessage, file: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file, { flags: 'wx', mode: FILE_MODE })
    let size = 0
    let over = false
    let settled = false
    // Settles once the file is closed, so the caller can remove its folder (Windows keeps an open file).
    const settle = (outcome: () => void) => {
      if (settled) return
      settled = true
      if (out.closed) outcome()
      else { out.once('close', outcome); out.destroy() }
    }
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (over) return
      if (size > MAX_FILE_BYTES) {
        // The rest is drained, not cut off: the client gets its 413 once it has sent everything.
        over = true
        out.destroy()
        req.resume()
        return
      }
      if (!out.write(chunk)) {
        req.pause()
        out.once('drain', () => req.resume())
      }
    })
    req.on('end', () => {
      if (over) settle(() => reject(tooLarge()))
      else out.end(() => settle(() => resolve(size)))
    })
    req.on('close', () => {
      if (!req.complete) settle(() => reject(new ChatFileError(400, 'INVALID_INPUT', 'The upload broke off.')))
    })
    req.on('error', () => { /* a broken-off upload: its close settles it */ })
    // A write still under way when an oversized body stopped the file fails: that body is answered as too large.
    out.on('error', (error) => { if (!over) settle(() => reject(error)) })
  })
}
