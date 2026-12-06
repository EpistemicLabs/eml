import { isChatAccount } from '@engramprotocol/channel-bridge-sdk'
import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import type { Clock } from '../ports/clock'
import type { ThreadStore } from '../ports/thread-store'

export interface LinkThreadDeps {
  threads: ThreadStore
  threadAccounts: readonly ThreadAccount[]
  clock: Clock
}

export interface LinkThreadRequest {
  space: string
  taskId: string
  sessionId: string
  channelId: string
  threadTs: string
  /** The message the agent sent; answers count from it. */
  ts: string
  url: string | null
}

export type LinkThreadResult = { kind: 'linked' } | { kind: 'refused'; reason: 'no_account' | 'several_accounts'; retryable: false }

/**
 * An agent wrote in a thread for a task. The space needs exactly one account of a channel with threads: of several,
 * which one it was sent with is not known. A chat account links its chats itself (link-chat).
 */
export async function linkThread(deps: LinkThreadDeps, request: LinkThreadRequest): Promise<LinkThreadResult> {
  const accounts = deps.threadAccounts.filter((account) => !isChatAccount(account) && account.spaces.includes(request.space))
  const [account] = accounts
  if (!account) return { kind: 'refused', reason: 'no_account', retryable: false }
  if (accounts.length > 1) return { kind: 'refused', reason: 'several_accounts', retryable: false }
  const { ts, ...thread } = request
  await deps.threads.link({ ...thread, accountId: account.accountId, lastSeenTs: ts, linkedAt: deps.clock.now() }, 'quiet')
  return { kind: 'linked' }
}
