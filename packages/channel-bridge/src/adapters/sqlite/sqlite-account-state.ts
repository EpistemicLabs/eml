import type Database from 'better-sqlite3'
import type { AccountState } from '@engramprotocol/channel-bridge-sdk'
import type { AccountStateStore } from '../../ports/account-state-store'

interface StateRow { key: string; value: Buffer }

/** The accounts' state in the bridge's database, one row per account and key. */
export class SqliteAccountStateStore implements AccountStateStore {
  constructor(private readonly db: Database.Database) {}

  forAccount(accountId: string): AccountState {
    const db = this.db
    return {
      async get(keys) {
        const statement = db.prepare('SELECT key, value FROM account_state WHERE account_id = ? AND key = ?')
        const found: Record<string, Uint8Array> = {}
        for (const key of keys) {
          const row = statement.get(accountId, key) as StateRow | undefined
          if (row) found[row.key] = new Uint8Array(row.value)
        }
        return found
      },
      async set(entries) {
        const put = db.prepare('INSERT INTO account_state (account_id, key, value) VALUES (?, ?, ?) ON CONFLICT (account_id, key) DO UPDATE SET value = excluded.value')
        const drop = db.prepare('DELETE FROM account_state WHERE account_id = ? AND key = ?')
        db.transaction(() => {
          for (const [key, value] of Object.entries(entries)) {
            if (value === null) drop.run(accountId, key)
            else put.run(accountId, key, Buffer.from(value))
          }
        })()
      },
      async clear() {
        db.prepare('DELETE FROM account_state WHERE account_id = ?').run(accountId)
      },
    }
  }

  async keepOnly(accountIds: readonly string[]): Promise<void> {
    const kept = new Set(accountIds)
    const drop = this.db.prepare('DELETE FROM account_state WHERE account_id = ?')
    this.db.transaction(() => {
      for (const { account_id: accountId } of this.db.prepare('SELECT DISTINCT account_id FROM account_state').all() as { account_id: string }[]) {
        if (!kept.has(accountId)) drop.run(accountId)
      }
    })()
  }
}
