import type { ChatSendOutcome } from '@engramprotocol/channel-bridge-sdk'

/** What a reservation of a send's key found: free to send, an outcome kept from before, or a send under way. */
export type SendReservation = { kind: 'reserved' } | { kind: 'known'; outcome: ChatSendOutcome } | { kind: 'in_progress' }

/** What came of a chat send, by its idempotency key, so asking again sends nothing twice. */
export interface ChatStore {
  /**
   * Takes the key before the send, so two calls with it cannot both send. A key taken long ago and never settled (the
   * bridge stopped during the send) is a send whose outcome is not known; a kept failure that may pass is taken again.
   */
  reserve(accountId: string, idempotencyKey: string, at: string): Promise<SendReservation>
  /** Keeps what came of the send under its key. */
  settle(accountId: string, idempotencyKey: string, outcome: ChatSendOutcome): Promise<void>
  /** Frees the key of a send that failed before anything went out: it may be tried again. */
  release(accountId: string, idempotencyKey: string): Promise<void>
  /** Forgets the keys taken before the time; how many. */
  forgetBefore(at: string): Promise<number>
}
