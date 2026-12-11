import * as fs from 'node:fs'
import * as path from 'node:path'
import { cockpitKindOf, type CockpitMark } from './domain/message-origin.js'
import type { RuntimeEvent } from './domain/session-runtime.js'
import { COCKPIT_MESSAGES_DIR } from './paths.js'

/**
 * Which messages of a session the cockpit wrote: their ids, kind and time, never their text. A stored conversation
 * holds no author, so its messages are matched by id here. One append-only file per session, owner-only, read once;
 * it goes with the session (the ledger's remove).
 */
export class CockpitMessageStore {
  private readonly sessions = new Map<string, Map<string, CockpitMark>>()
  /** What was noted while the session's file could not be read: the next look reads it and adds these. */
  private readonly unread = new Map<string, Map<string, CockpitMark>>()

  constructor(private readonly dir = COCKPIT_MESSAGES_DIR, private readonly log: (line: string) => void = () => {}) {}

  /** Before the message is sent: a crash in between leaves an id nothing uses. What cannot be written still holds until the host ends. */
  add(sessionId: string, id: string, mark: CockpitMark): void {
    this.of(sessionId).set(id, mark)
    const file = this.file(sessionId)
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      // The line break goes first: a line a crash cut off cannot swallow the next one.
      fs.appendFileSync(file, `\n${JSON.stringify({ id, ...mark })}`, { mode: 0o600 })
    } catch (err) {
      this.log(`[chat] a cockpit message of ${sessionId} could not be noted: ${(err as NodeJS.ErrnoException).code}`)
    }
  }

  get(sessionId: string, id: string): CockpitMark | null {
    return this.of(sessionId).get(id) ?? null
  }

  /** A stored conversation, with what the cockpit wrote marked. Any other message keeps no origin: it is the user's. */
  mark(sessionId: string, events: RuntimeEvent[]): RuntimeEvent[] {
    const known = this.of(sessionId)
    if (known.size === 0) return events
    return events.map((event) => {
      const origin = event.kind === 'user_message' ? known.get(event.id) : undefined
      return origin && event.kind === 'user_message' ? { ...event, origin } : event
    })
  }

  /** Whether a message of the cockpit may have this id; while its file cannot be read, any id may. */
  taken(sessionId: string, id: string): boolean {
    return this.of(sessionId).has(id) || this.unread.has(sessionId)
  }

  /** The session is gone. */
  remove(sessionId: string): void {
    this.sessions.delete(sessionId)
    this.unread.delete(sessionId)
    try {
      fs.rmSync(this.file(sessionId), { force: true })
    } catch (err) {
      this.log(`[chat] the cockpit messages of ${sessionId} could not be removed: ${(err as NodeJS.ErrnoException).code}`)
    }
  }

  private file(sessionId: string): string {
    return path.join(this.dir, `${encodeURIComponent(sessionId)}.jsonl`)
  }

  private of(sessionId: string): Map<string, CockpitMark> {
    const held = this.sessions.get(sessionId)
    if (held) return held
    const marks = new Map<string, CockpitMark>()
    const file = this.file(sessionId)
    let raw = ''
    try {
      raw = fs.readFileSync(file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.log(`[chat] the cockpit messages of ${sessionId} could not be read: ${(err as NodeJS.ErrnoException).code}`)
        const noted = this.unread.get(sessionId) ?? marks
        this.unread.set(sessionId, noted)
        return noted
      }
    }
    for (const line of raw.split('\n')) {
      if (!line) continue
      try {
        const row = JSON.parse(line) as { id?: unknown; kind?: unknown; at?: unknown }
        if (typeof row.id === 'string' && typeof row.kind === 'string' && typeof row.at === 'number') marks.set(row.id, { kind: cockpitKindOf(row.kind), at: row.at })
      } catch { /* a line a crash cut off */ }
    }
    for (const [id, mark] of this.unread.get(sessionId) ?? []) marks.set(id, mark)
    this.unread.delete(sessionId)
    this.sessions.set(sessionId, marks)
    return marks
  }
}
