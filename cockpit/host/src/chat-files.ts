import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import type * as http from 'node:http'
import { MAX_FILE_BYTES, sanitizeFileName, UPLOAD_ID, type AttachedFile } from './domain/chat-attachments.js'
import { CHAT_FILES_DIR } from './paths.js'

/**
 * Files of any type attached to chat messages (POST /api/sessions/<id>/files). The body is the raw file, no
 * multipart, streamed to disk: <home>/chat-files/<session id>/<upload id>/<its sanitized name>, owner-only. The
 * message names the file by its upload id; the agent gets its absolute path (domain/chat-attachments.ts). The folder
 * goes with the session (the ledger's remove). A session that sent files marks its folder (SENT_MARK). At boot a
 * folder goes only when it has no mark, its session is not in the ledger and it is a day old: a chat that never sent.
 */

export class ChatFileError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

const DIR_MODE = 0o700
// How long the files of a chat that never sent them are kept: its message may still be on its way.
const UNSENT_KEPT_MS = 24 * 60 * 60 * 1000
// In a session's folder once a message took its files: only the session's removal takes the folder then.
const SENT_MARK = '.sent'
const FILE_MODE = 0o600
// Where a file is written until it is complete.
const PART = '.part'

/** What an empty upload is told; a route that names it apart from other bad requests compares against it. */
export const EMPTY_FILE_MESSAGE = 'The file is empty.'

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
      if (size === 0) throw new ChatFileError(400, 'INVALID_INPUT', EMPTY_FILE_MESSAGE)
      fs.renameSync(path.join(dir, PART), path.join(dir, stored))
      return { id, name: stored, size }
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true })
      throw error
    }
  }

  /** A stored file of this session by its upload id; anything else is gone. */
  resolve(sessionId: string, id: string): AttachedFile {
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
  describe(file: string): AttachedFile {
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

  /** A message took files of this session: its folder stays until the session goes. */
  markSent(sessionId: string): void {
    try {
      fs.writeFileSync(path.join(this.folderOf(sessionId), SENT_MARK), '', { mode: FILE_MODE })
    } catch (err) {
      this.log(`[chat] the files of ${sessionId} could not be marked as sent: ${(err as { code?: unknown }).code ?? 'unknown error'}`)
    }
  }

  /**
   * At boot: a folder goes when nothing keeps it: no sent mark, a session `known` does not know, and a day old. Cleaning
   * up a chat that never sent happens at the next boot; a known or marked folder goes only with its session.
   * Accepted: a marked folder of a session that left the ledger other than by its removal stays on disk.
   */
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
      const kept = fs.existsSync(path.join(this.root, folder, SENT_MARK)) || known(sessionId) || !this.olderThan(folder, now - UNSENT_KEPT_MS)
      if (!kept) this.remove(sessionId)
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
