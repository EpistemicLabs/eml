import type Database from 'better-sqlite3'
import type { ChatSendOutcome } from '@engramprotocol/channel-bridge-sdk'
import type { ChatStore, SendReservation } from '../../ports/chat-store'
import { parseChatSendOutcome } from './stored-shapes'

/** A send takes far less than this; a key taken longer ago and never settled is one the bridge stopped during. */
const SENDING_MS = 2 * 60_000

const UNKNOWN: ChatSendOutcome = { kind: 'failed', reason: 'outcome_unknown', retryable: false }

/** The outcomes of chat sends in the bridge's database, by account and idempotency key; null while one is under way. */
export class SqliteChatStore implements ChatStore {
  constructor(private readonly db: Database.Database) {}

  async reserve(accountId: string, idempotencyKey: string, fingerprint: string, at: string): Promise<SendReservation> {
    return this.db.transaction((): SendReservation => {
      const taken = this.db.prepare('INSERT INTO chat_sends (account_id, idempotency_key, fingerprint, outcome, at) VALUES (?, ?, ?, NULL, ?) ON CONFLICT (account_id, idempotency_key) DO NOTHING')
        .run(accountId, idempotencyKey, fingerprint, at)
      if (taken.changes > 0) return { kind: 'reserved' }
      const row = this.db.prepare('SELECT fingerprint, outcome, at FROM chat_sends WHERE account_id = ? AND idempotency_key = ?').get(accountId, idempotencyKey) as { fingerprint: string; outcome: string | null; at: string }
      if (row.fingerprint !== fingerprint) return { kind: 'mismatch' }
      if (row.outcome !== null) {
        const outcome = parseChatSendOutcome(row.outcome)
        if (outcome.kind === 'sent' || !outcome.retryable) return { kind: 'known', outcome }
        // A kept failure before anything went out (its key could not be freed): the key is taken again.
        this.db.prepare('UPDATE chat_sends SET outcome = NULL, at = ? WHERE account_id = ? AND idempotency_key = ?').run(at, accountId, idempotencyKey)
        return { kind: 'reserved' }
      }
      if (Date.parse(at) - Date.parse(row.at) < SENDING_MS) return { kind: 'in_progress' }
      this.db.prepare('UPDATE chat_sends SET outcome = ? WHERE account_id = ? AND idempotency_key = ?').run(JSON.stringify(UNKNOWN), accountId, idempotencyKey)
      return { kind: 'known', outcome: UNKNOWN }
    })()
  }

  async settle(accountId: string, idempotencyKey: string, outcome: ChatSendOutcome): Promise<void> {
    this.db.prepare('UPDATE chat_sends SET outcome = ? WHERE account_id = ? AND idempotency_key = ?').run(JSON.stringify(outcome), accountId, idempotencyKey)
  }

  async release(accountId: string, idempotencyKey: string): Promise<void> {
    this.db.prepare('DELETE FROM chat_sends WHERE account_id = ? AND idempotency_key = ? AND outcome IS NULL').run(accountId, idempotencyKey)
  }

  async forgetBefore(at: string): Promise<number> {
    return this.db.prepare('DELETE FROM chat_sends WHERE at < ?').run(at).changes
  }
}
