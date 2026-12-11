import { isChatAccount } from '@engramprotocol/channel-bridge-sdk'
import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import type { Clock } from '../ports/clock'
import type { ThreadStore } from '../ports/thread-store'
import { isRefusal, oneAccountIn } from './chat-account'
import type { AccountRefusal } from './chat-account'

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

export type LinkThreadResult = { kind: 'linked' } | AccountRefusal

/**
 * An agent wrote in a thread for a task. The space needs exactly one account of a channel with threads: of several,
 * which one it was sent with is not known. A chat account links its chats itself (link-chat).
 */
export async function linkThread(deps: LinkThreadDeps, request: LinkThreadRequest): Promise<LinkThreadResult> {
  const account = oneAccountIn(deps.threadAccounts, request.space, (candidate): candidate is ThreadAccount => !isChatAccount(candidate))
  if (isRefusal(account)) return account
  const { ts, ...thread } = request
  await deps.threads.link({ ...thread, accountId: account.accountId, lastSeenTs: ts, linkedAt: deps.clock.now() }, 'quiet')
  return { kind: 'linked' }
}
