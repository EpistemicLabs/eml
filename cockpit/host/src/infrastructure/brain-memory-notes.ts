import * as fs from 'node:fs'
import type { MemoryNote } from '../domain/runtime-migration.js'

/**
 * A Claude memory file as a note in its space's brain, over the brain server with the space's token (the runtime
 * migration, application/runtime-migration.ts MemoryPorts). Once by title: an engram's origin is one of core's own, so
 * the title is what tells these notes apart. The file stays where it is. Each request has a time limit, so a brain
 * that does not answer fails this note and holds up nothing else.
 */

export interface BrainMemoryNotesOptions {
  brainUrl: string
  /** The space's brain token; null when the cockpit has no such space. */
  tokenOf: (space: string) => Promise<string | null>
  timeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 15_000

/** Writes the note unless the space's brain has one of that title; true when it wrote it. */
export function brainMemoryNotes(options: BrainMemoryNotesOptions): (note: MemoryNote) => Promise<boolean> {
  const timeout = () => AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  return async (note) => {
    const token = await options.tokenOf(note.space)
    if (!token) throw new Error(`space ${note.space} has no token`)
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' }
    const query = new URLSearchParams({ type: 'note', title: note.title, limit: '1' })
    const listed = await fetch(`${options.brainUrl}/list?${query}`, { headers, signal: timeout() })
    if (!listed.ok) throw new Error(`brain /list → ${listed.status}`)
    if (((await listed.json()) as { engrams?: unknown[] }).engrams?.length) return false
    const content = fs.readFileSync(note.file, 'utf8').trim() || '(empty)'
    const made = await fetch(`${options.brainUrl}/engram/note`, {
      method: 'POST', headers, body: JSON.stringify({ scope: note.scope, title: note.title, content }), signal: timeout(),
    })
    if (made.status !== 201) throw new Error(`brain /engram/note → ${made.status} ${(await made.text()).slice(0, 300)}`)
    return true
  }
}
