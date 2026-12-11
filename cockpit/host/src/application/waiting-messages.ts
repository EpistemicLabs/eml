import { randomUUID } from 'node:crypto'
import type { DeliveryOutcome } from '../domain/session-delivery.js'
import { inOrder, type InLine } from '../domain/waiting-line.js'
import type { WaitingMessageStore, WaitingMessage } from '../waiting-message-store.js'
import type { MessageOrigin } from '../domain/message-origin.js'
import type { MessageRequest } from './deliver-message.js'
import type { Place } from './start-line.js'

/** Who wrote a message kept by a cockpit that did not note it: no sender of the user's words asks for a place in the line. */
const keptOrigin = ({ origin, caller, from }: MessageRequest): MessageOrigin => origin ?? (caller === 'outside' ? 'outside' : from ? 'session' : 'notice')

export interface WaitingMessagesDeps {
  store: WaitingMessageStore
  take(one: InLine): Place | null
  /** running: a message reaches it without a place; stopped: it can be resumed; busy: not now (a terminal, switching); gone: put away, or it takes no messages. */
  state(sessionId: string): 'running' | 'stopped' | 'busy' | 'gone'
  /** Tell the sender, by its address, that its message cannot arrive any more. */
  returned(address: string, message: WaitingMessage): void
  /** Hand it over now, past the line (application/deliver-message.ts). */
  deliver(request: MessageRequest): Promise<DeliveryOutcome>
  /** The task its session works on. */
  taskOf(sessionId: string): string | null
  /** One left the line: the next may go. */
  left(): void
  log: (line: string) => void
  now?: () => number
}

// A session that could not take its message (in a terminal, or switching) is tried again after this; until then it holds nobody up.
const ASIDE_MS = 30_000
const ASIDE_MAX_MS = 30 * 60_000

/**
 * The messages that wait for a place because their session had stopped. Each is handed over when its turn comes, or as
 * soon as its session runs for another reason. One that can never arrive is dropped and said in the log.
 */
export class WaitingMessages {
  private readonly aside = new Map<string, { until: number; wait: number }>()
  private passing: Promise<void> | null = null
  private readonly now: () => number

  constructor(private deps: WaitingMessagesDeps) {
    this.now = deps.now ?? Date.now
  }

  /** A place for a message that just came, or null: it has to wait. One for the same session that waits goes first. */
  place(sessionId: string): Place | null {
    if (this.deps.store.list().some((m) => m.sessionId === sessionId)) return null
    return this.deps.take({ key: `message:${randomUUID()}`, since: this.now(), kind: 'message' })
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
    return this.deps.store.list().filter((m) => (this.aside.get(m.id)?.until ?? 0) <= now).map(({ id, since, sessionId }) => {
      const taskId = this.deps.taskOf(sessionId)
      return { key: id, since, kind: 'message' as const, ...(taskId ? { taskId } : {}) }
    })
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
      const state = this.deps.state(message.sessionId)
      if (state === 'gone') {
        this.giveUp(message, 'its session was put away')
        continue
      }
      // Looked at before a place is taken: nothing is stopped for a session that cannot take its message.
      if (state === 'busy') {
        this.setAside(message.id)
        continue
      }
      const place = state === 'running' ? null : this.deps.take(one)
      if (!place && state !== 'running') continue
      // A crash between the two hands it over once more after the restart: twice rather than never.
      const outcome = await this.deps.deliver({ ...message.request, origin: keptOrigin(message.request) })
        .catch((err: Error) => { this.deps.log(`[line] a message for ${message.sessionId} failed: ${err.message}`); return 'busy' as const })
      place?.done(outcome === 'resumed')
      if (outcome === 'delivered' || outcome === 'resumed') this.forget(message.id)
      else if (outcome === 'unknown' || outcome === 'refused') this.giveUp(message, outcome)
      else this.setAside(message.id)
    }
  }

  private setAside(id: string): void {
    const wait = Math.min((this.aside.get(id)?.wait ?? ASIDE_MS / 2) * 2, ASIDE_MAX_MS)
    this.aside.set(id, { until: this.now() + wait, wait })
  }

  private forget(id: string): void {
    this.aside.delete(id)
    this.deps.store.remove(id)
    this.deps.left()
  }

  /** The sender was told it would arrive, so it hears that it does not. */
  private giveUp(message: WaitingMessage, why: string): void {
    this.forget(message.id)
    this.deps.log(`[line] a message for ${message.sessionId} cannot arrive any more (${why})`)
    if (message.request.from) this.deps.returned(message.request.from, message)
  }
}
