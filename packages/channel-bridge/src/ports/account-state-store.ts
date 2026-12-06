import type { AccountState } from '@engramprotocol/channel-bridge-sdk'

/** What each account keeps between starts (a chat channel's keys), owner-only, never logged. */
export interface AccountStateStore {
  forAccount(accountId: string): AccountState
  /** Deletes what every account not listed keeps. */
  keepOnly(accountIds: readonly string[]): Promise<void>
}
