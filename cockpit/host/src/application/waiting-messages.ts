import { randomUUID } from 'node:crypto'
import type { DeliveryOutcome } from '../domain/session-delivery.js'
import { inOrder, type InLine } from '../domain/waiting-line.js'
import type { WaitingMessageStore, WaitingMessage } from '../waiting-message-store.js'
import type { MessageRequest } from './deliver-message.js'
import type { Place } from './start-line.js'

export interface WaitingMessagesDeps {
  store: WaitingMessageStore
  take(one: InLine): Place | null
  /** It runs now: a message reaches it without a place. */
  running(sessionId: string): boolean
  /** Hand it over now, past the line (application/deliver-message.ts). */
  deliver(request: MessageRequest): Promise<DeliveryOutcome>
  log: (line: string) => void
  now?: () => number
}

// A session that could not take its message (in a terminal, or switching) is tried again after this; until then it holds nobody up.
const ASIDE_MS = 30_000

/**
 * The messages that wait for a place because their session had stopped. Each is handed over when its turn comes, or as
 * soon as its session runs for another reason. One that can never arrive is dropped and said in the log.
 */
export class WaitingMessages {
  private readonly aside = new Map<string, number>()
  private passing: Promise<void> | null = null
  private readonly now: () => number

  constructor(private deps: WaitingMessagesDeps) {
    this.now = deps.now ?? Date.now
  }

  /** A place for a message that just came, or null: it has to wait. One for the same session that waits goes first. */
  place(sessionId: string): Place | null {
    if (this.deps.store.list().some((m) => m.sessionId === sessionId)) return null
    return this.deps.take({ key: `message:${randomUUID()}`, since: this.now() })
  }

  /** Keep it until its turn comes. */
  keep(sessionId: string, request: MessageRequest): void {
    const { line: _line, onlyIfStoppedFor: _only, ...rest } = request
    const message: WaitingMessage = { id: `message:${randomUUID()}`, sessionId, request: { ...rest, target: sessionId }, since: this.now() }
    this.deps.store.add(message)
    this.deps.log(`[line] a message for ${sessionId} waits for a place`)
  }

  waiting(): InLine[] {
    const now = this.now()
    return this.deps.store.list().filter((m) => (this.aside.get(m.id) ?? 0) <= now).map(({ id, since }) => ({ key: id, since }))
  }

  /** Hand over what can go; a pass under way is joined. */
  tick(): Promise<void> {
    if (!this.passing) this.passing = this.pass().finally(() => { this.passing = null })
    return this.passing
  }

  private async pass(): Promise<void> {
    for (const one of inOrder(this.waiting())) {
      const message = this.deps.store.list().find((m) => m.id === one.key)
      if (!message) continue
      const place = this.deps.running(message.sessionId) ? null : this.deps.take(one)
      if (!place && !this.deps.running(message.sessionId)) continue
      const outcome = await this.deps.deliver(message.request)
        .catch((err: Error) => { this.deps.log(`[line] a message for ${message.sessionId} failed: ${err.message}`); return 'busy' as const })
        .finally(() => place?.done())
      if (outcome === 'busy' || outcome === 'running' || outcome === 'waits') {
        this.aside.set(message.id, this.now() + ASIDE_MS)
        continue
      }
      this.aside.delete(message.id)
      this.deps.store.remove(message.id)
      if (outcome === 'unknown' || outcome === 'refused') this.deps.log(`[line] a message for ${message.sessionId} cannot arrive any more (${outcome})`)
    }
  }
}
