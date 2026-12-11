import type { MessageRequest } from './application/deliver-message.js'
import { KeptRows } from './kept-rows.js'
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

/** waiting-messages.json (kept-rows.ts). */
export class WaitingMessageStore {
  private readonly kept: KeptRows<WaitingMessage>
  private messages: WaitingMessage[]

  constructor(file = WAITING_MESSAGES_FILE, log: (line: string) => void = () => {}) {
    this.kept = new KeptRows(file, isMessage, log)
    this.messages = this.kept.load()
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

  touch(): void {
    this.kept.touch()
  }

  /** What could not be written did not happen: memory and file say the same. */
  private change(messages: WaitingMessage[]): void {
    this.kept.save(messages)
    this.messages = messages
  }
}
