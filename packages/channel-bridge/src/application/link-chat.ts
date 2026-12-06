import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import type { Clock } from '../ports/clock'
import type { Adopt, ThreadStore } from '../ports/thread-store'
import { chatAccountIn, isRefusal } from './chat-account'
import type { ChatAccountRefusal, ChatChannel } from './chat-account'

export interface LinkChatDeps {
  threads: ThreadStore
  threadAccounts: readonly ThreadAccount[]
  clock: Clock
}

export interface LinkChatRequest {
  space: string
  taskId: string
  /** The session that wrote last for the task; '' when a person linked it. */
  sessionId: string
  channel: ChatChannel
  /** A number or a chat id. */
  chat: string
  /** `wake` when a person adds the chat to a task (the Inbox), `quiet` when the task's own session links it. */
  adopt: Adopt
  /** The account the chat belongs to, when the caller knows it (the Inbox): it must be the space's. */
  accountId?: string
}

export type LinkChatResult =
  | { kind: 'linked'; accountId: string; chatId: string }
  | ChatAccountRefusal
  | { kind: 'refused'; reason: 'invalid_chat' | 'unknown_chat'; retryable: false }

/**
 * Links a chat of the space's chat account to a task: the task that wrote last has the chat. Its messages no task
 * holds become the task's; answers count from the newest message the bridge holds of it.
 */
export async function linkChat(deps: LinkChatDeps, request: LinkChatRequest): Promise<LinkChatResult> {
  const account = chatAccountIn(deps.threadAccounts, request.space, request.channel)
  if (isRefusal(account)) return account
  if (request.accountId !== undefined && request.accountId !== account.accountId) return { kind: 'refused', reason: 'unknown_chat', retryable: false }
  const thread = account.chatOf(request.chat)
  if (!thread) return { kind: 'refused', reason: 'invalid_chat', retryable: false }
  const [newest] = (await deps.threads.chatMessages(account.accountId, thread, request.space, 1))
  await deps.threads.link({
    ...thread, accountId: account.accountId, taskId: request.taskId, space: request.space, sessionId: request.sessionId,
    lastSeenTs: newest?.ts ?? '', url: null, linkedAt: deps.clock.now(),
  }, request.adopt)
  return { kind: 'linked', accountId: account.accountId, chatId: thread.channelId }
}
