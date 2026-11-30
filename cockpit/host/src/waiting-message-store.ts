import * as fs from 'node:fs'
import * as path from 'node:path'
import type { MessageRequest } from './application/deliver-message.js'
import { WAITING_MESSAGES_FILE } from './paths.js'

/** A message that waits for a place to resume its session. */
export interface WaitingMessage {
  id: string
  sessionId: string
  request: MessageRequest
  /** Epoch ms. */
  since: number
}

const isMessage = (m: unknown): m is WaitingMessage => {
  const message = m as Partial<WaitingMessage> | null
  return !!message && typeof message === 'object' && typeof message.id === 'string' && typeof message.sessionId === 'string'
    && typeof message.since === 'number' && typeof message.request?.text === 'string'
}

/**
 * waiting-messages.json: rewritten whole, owner-only. A file that cannot be read is set aside, never overwritten: its
 * messages are still owed to someone.
 */
export class WaitingMessageStore {
  private messages: WaitingMessage[] = []

  constructor(readonly file = WAITING_MESSAGES_FILE, now = Date.now()) {
    let raw: string | null = null
    try {
      raw = fs.readFileSync(file, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) throw new Error('not a list of messages')
      this.messages = parsed.filter(isMessage)
    } catch (err) {
      if (raw === null && (err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      if (raw !== null) fs.renameSync(file, `${file}.unreadable-${now}`)
    }
  }

  list(): readonly WaitingMessage[] {
    return this.messages
  }

  add(message: WaitingMessage): void {
    this.change([...this.messages, message])
  }

  remove(id: string): void {
    this.change(this.messages.filter((m) => m.id !== id))
  }

  /** What could not be written did not happen: memory and file say the same. */
  private change(messages: WaitingMessage[]): void {
    const before = this.messages
    this.messages = messages
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(messages, null, 2), { mode: 0o600 })
      fs.renameSync(`${this.file}.tmp`, this.file)
    } catch (err) {
      this.messages = before
      throw err
    }
  }
}
