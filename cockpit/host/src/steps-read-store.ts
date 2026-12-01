import * as fs from 'node:fs'
import * as path from 'node:path'
import type { RuntimeEvent } from './domain/session-runtime.js'
import { STEPS_READ_DIR } from './paths.js'

/** The line a chat shows for a read that went with a message: how many steps, when, and where they stood. */
export interface StepsReadLine {
  at: number
  count: number
  same: boolean
  lines: string[]
}

const isLine = (row: unknown): row is StepsReadLine & { id: string } => {
  const r = row as Partial<StepsReadLine & { id: string }> | null
  return !!r && typeof r === 'object' && typeof r.id === 'string' && typeof r.at === 'number' && typeof r.count === 'number'
    && Array.isArray(r.lines) && r.lines.every((l) => typeof l === 'string')
}

/**
 * The reads that went with a session's messages, by the message's id: a stored conversation does not show them, so the
 * lines are put back from here. One append-only file per session, owner-only; it goes with the session.
 */
export class StepsReadStore {
  constructor(private readonly dir = STEPS_READ_DIR, private readonly log: (line: string) => void = () => {}) {}

  add(sessionId: string, id: string, line: StepsReadLine): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      // The line break goes first: a line a crash cut off cannot swallow the next one.
      fs.appendFileSync(this.file(sessionId), `\n${JSON.stringify({ id, ...line })}`, { mode: 0o600 })
    } catch (err) {
      this.log(`[steps] a read of ${sessionId} could not be noted: ${(err as NodeJS.ErrnoException).code}`)
    }
  }

  /** A stored conversation with its reads put back, each after its message. */
  insert(sessionId: string, events: RuntimeEvent[]): RuntimeEvent[] {
    const known = this.read(sessionId)
    if (known.size === 0) return events
    return events.flatMap((event): RuntimeEvent[] => {
      const line = event.kind === 'user_message' ? known.get(event.id) : undefined
      return line && event.kind === 'user_message' ? [event, { kind: 'steps_read' as const, id: event.id, ...line }] : [event]
    })
  }

  remove(sessionId: string): void {
    try {
      fs.rmSync(this.file(sessionId), { force: true })
    } catch (err) {
      this.log(`[steps] the reads of ${sessionId} could not be removed: ${(err as NodeJS.ErrnoException).code}`)
    }
  }

  private read(sessionId: string): Map<string, StepsReadLine> {
    const lines = new Map<string, StepsReadLine>()
    let raw = ''
    try {
      raw = fs.readFileSync(this.file(sessionId), 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`[steps] the reads of ${sessionId} could not be read: ${(err as NodeJS.ErrnoException).code}`)
      return lines
    }
    for (const text of raw.split('\n')) {
      if (!text) continue
      try {
        const row = JSON.parse(text) as unknown
        if (isLine(row)) lines.set(row.id, { at: row.at, count: row.count, same: row.same === true, lines: row.lines })
      } catch { /* a line a crash cut off */ }
    }
    return lines
  }

  private file(sessionId: string): string {
    return path.join(this.dir, `${encodeURIComponent(sessionId)}.jsonl`)
  }
}
