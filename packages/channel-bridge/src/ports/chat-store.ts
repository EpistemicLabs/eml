import type { ChatSendOutcome } from '@engramprotocol/channel-bridge-sdk'

/** What came of a chat send, by its idempotency key, so asking again sends nothing twice. */
export interface ChatStore {
  sent(accountId: string, idempotencyKey: string): Promise<ChatSendOutcome | null>
  remember(accountId: string, idempotencyKey: string, outcome: ChatSendOutcome, at: string): Promise<void>
  /** Forgets the keys remembered before the time; how many. */
  forgetBefore(at: string): Promise<number>
}
