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

export type LinkThreadResult = { kind: 'linked'; accountId: string } | { kind: 'refused'; reason: 'no_account' | 'several_accounts'; retryable: false }

/** An agent wrote in a thread for a task. The space needs exactly one chat account: of several, which one it was sent with is not known. */
export async function linkThread(deps: LinkThreadDeps, request: LinkThreadRequest): Promise<LinkThreadResult> {
  const accounts = deps.threadAccounts.filter((account) => account.spaces.includes(request.space))
  const [account] = accounts
  if (!account) return { kind: 'refused', reason: 'no_account', retryable: false }
  if (accounts.length > 1) return { kind: 'refused', reason: 'several_accounts', retryable: false }
  const { ts, ...thread } = request
  await deps.threads.link({ ...thread, accountId: account.accountId, lastSeenTs: ts, linkedAt: deps.clock.now() })
  return { kind: 'linked', accountId: account.accountId }
}
