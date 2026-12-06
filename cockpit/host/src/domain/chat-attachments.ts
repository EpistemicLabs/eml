/**
 * Files of any type the user attaches to a chat message (chat-files.ts stores them). The agent gets each one as a
 * line with its absolute path after the user's text; the stored conversation keeps those lines, and reading it back
 * takes them out again, so the chat shows the user's own words and the files beside them.
 * Pure text work; whether a file exists is the caller's question.
 */

/** A file attached to a message, as the chat shows it; `size` null: it is gone. */
export interface AttachedFile {
  name: string
  size: number | null
  path: string
}

/** The most a file may hold. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024

/** The id of one upload, which the host makes (randomUUID); nothing else names a folder under a session's. */
export const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const LINE_PREFIX = 'Attached file: '
// What most file systems take for one name.
const MAX_NAME_BYTES = 255
// Longer than this after its last dot, it is no extension worth keeping.
const MAX_EXTENSION = 16
// Control characters, line breaks among them: a name stays on its line.
const CONTROL = /[\u0000-\u001f\u007f]/g
// What a Windows file name cannot hold.
const RESERVED = /[<>:"|?*]/g
const UUID_SOURCE = UPLOAD_ID.source.slice(1, -1)
const encoder = new TextEncoder()
const bytes = (text: string): number => encoder.encode(text).length

/** The original name as it is stored: its last path part, one line, not hidden, within the length a file system takes. */
export function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? ''
  const clean = base.replace(CONTROL, '').replace(RESERVED, '_').trim().replace(/^\.+/, '').trim()
  if (!clean) return 'file'
  return fitBytes(clean)
}

function fitBytes(name: string): string {
  if (bytes(name) <= MAX_NAME_BYTES) return name
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot <= MAX_EXTENSION ? name.slice(dot) : ''
  const room = MAX_NAME_BYTES - bytes(extension)
  let stem = ''
  for (const char of name.slice(0, name.length - extension.length)) {
    if (bytes(stem + char) > room) break
    stem += char
  }
  return stem + extension
}

/** The line that names one attached file for the agent. */
export function attachmentLine(path: string): string {
  return `${LINE_PREFIX}${path}`
}

/** The text the agent gets: the user's text, a blank line, then one line per file; the lines alone without text. */
export function withAttachmentLines(text: string, paths: string[]): string {
  if (paths.length === 0) return text
  const lines = paths.map(attachmentLine).join('\n')
  return text.trim() ? `${text}\n\n${lines}` : lines
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * A stored message split into the user's text and the files attached to it: every whole line that names a file
 * stored under this session's folder (`<sessionDir>/<upload id>/<name>`) is taken out. Any other line stays, also one
 * that names a path elsewhere, so a text the user wrote is never cut.
 */
export function splitAttachmentLines(text: string, sessionDir: string): { text: string; paths: string[] } {
  const line = new RegExp(`^${escapeRegExp(LINE_PREFIX + sessionDir)}[\\\\/]${UUID_SOURCE}[\\\\/]([^\\\\/]+)$`)
  const paths: string[] = []
  const kept = text.split('\n').filter((row) => {
    const name = line.exec(row)?.[1]
    if (!name || name.startsWith('.')) return true
    paths.push(row.slice(LINE_PREFIX.length))
    return false
  })
  if (paths.length === 0) return { text, paths }
  return { text: kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, ''), paths }
}
