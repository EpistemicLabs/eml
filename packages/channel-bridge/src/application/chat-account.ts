import { isChatAccount } from '@engramprotocol/channel-bridge-sdk'
import type { ChatAccount, ThreadAccount } from '@engramprotocol/channel-bridge-sdk'

export type ChatChannel = ChatAccount['channel']

export type ChatAccountRefusal = { kind: 'refused'; reason: 'no_account' | 'several_accounts'; retryable: false }

/** The space's one account of the chat channel: of several, which one is meant is not known. */
export function chatAccountIn(accounts: readonly ThreadAccount[], space: string, channel: ChatChannel): ChatAccount | ChatAccountRefusal {
  const found = accounts.filter((account): account is ChatAccount => isChatAccount(account) && account.channel === channel && account.spaces.includes(space))
  const [account] = found
  if (!account) return { kind: 'refused', reason: 'no_account', retryable: false }
  if (found.length > 1) return { kind: 'refused', reason: 'several_accounts', retryable: false }
  return account
}

export function isRefusal(found: ChatAccount | ChatAccountRefusal): found is ChatAccountRefusal {
  return 'kind' in found && found.kind === 'refused'
}
