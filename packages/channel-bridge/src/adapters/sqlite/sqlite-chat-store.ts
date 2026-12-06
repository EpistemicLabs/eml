import type Database from 'better-sqlite3'
import type { ChatSendOutcome } from '@engramprotocol/channel-bridge-sdk'
import type { ChatStore } from '../../ports/chat-store'
import { parseChatSendOutcome } from './stored-shapes'

/** The outcomes of chat sends in the bridge's database, by account and idempotency key. */
export class SqliteChatStore implements ChatStore {
  constructor(private readonly db: Database.Database) {}

  async sent(accountId: string, idempotencyKey: string): Promise<ChatSendOutcome | null> {
    const row = this.db.prepare('SELECT outcome FROM chat_sends WHERE account_id = ? AND idempotency_key = ?').get(accountId, idempotencyKey) as { outcome: string } | undefined
    return row ? parseChatSendOutcome(row.outcome) : null
  }

  async remember(accountId: string, idempotencyKey: string, outcome: ChatSendOutcome, at: string): Promise<void> {
    this.db.prepare('INSERT INTO chat_sends (account_id, idempotency_key, outcome, at) VALUES (?, ?, ?, ?) ON CONFLICT (account_id, idempotency_key) DO NOTHING')
      .run(accountId, idempotencyKey, JSON.stringify(outcome), at)
  }

  async forgetBefore(at: string): Promise<number> {
    return this.db.prepare('DELETE FROM chat_sends WHERE at < ?').run(at).changes
  }
}
