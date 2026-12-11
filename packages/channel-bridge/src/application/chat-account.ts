import { isChatAccount } from '@engramprotocol/channel-bridge-sdk'
import type { ChatAccount, ThreadAccount } from '@engramprotocol/channel-bridge-sdk'

export type ChatChannel = ChatAccount['channel']

export type AccountRefusal = { kind: 'refused'; reason: 'no_account' | 'several_accounts'; retryable: false }
/** The name the chat use cases know it by. */
export type ChatAccountRefusal = AccountRefusal

/**
 * The space's one account of the kind `matches` names: of several, which one is meant is not known (a thread link or a
 * chat send names no account).
 */
export function oneAccountIn<A extends ThreadAccount>(accounts: readonly ThreadAccount[], space: string, matches: (account: ThreadAccount) => account is A): A | AccountRefusal {
  const found = accounts.filter((account): account is A => matches(account) && account.spaces.includes(space))
  const [account] = found
  if (!account) return { kind: 'refused', reason: 'no_account', retryable: false }
  if (found.length > 1) return { kind: 'refused', reason: 'several_accounts', retryable: false }
  return account
}

/** The space's one account of the chat channel. */
export function chatAccountIn(accounts: readonly ThreadAccount[], space: string, channel: ChatChannel): ChatAccount | AccountRefusal {
  return oneAccountIn(accounts, space, (account): account is ChatAccount => isChatAccount(account) && account.channel === channel)
}

export function isRefusal<A extends ThreadAccount>(found: A | AccountRefusal): found is AccountRefusal {
  return 'kind' in found && found.kind === 'refused'
}
