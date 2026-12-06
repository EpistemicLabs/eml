import type { ChatSendFailure, ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import type { ChatStore } from '../ports/chat-store'
import type { Clock } from '../ports/clock'
import type { ThreadStore } from '../ports/thread-store'
import { chatAccountIn, isRefusal } from './chat-account'
import type { ChatAccountRefusal, ChatChannel } from './chat-account'

export interface SendChatMessageDeps {
  threads: ThreadStore
  chats: ChatStore
  threadAccounts: readonly ThreadAccount[]
  clock: Clock
}

export interface SendChatMessageRequest {
  space: string
  /** The task the session works on; null for a session without one. */
  taskId: string | null
  sessionId: string
  channel: ChatChannel
  to: string
  text: string
  idempotencyKey: string
}

export type SendChatMessageResult =
  | { kind: 'sent'; accountId: string; chatId: string; address: string; ts: string }
  | { kind: 'failed'; reason: ChatSendFailure; retryable: boolean }
  | ChatAccountRefusal

/**
 * Sends a text from the space's chat account, once per idempotency key. Sent for a task, the chat is linked to it
 * quietly (its session wrote, so answers wake it) and the text is kept as the task's own message. Without a task it
 * is sent and nothing is linked.
 */
export async function sendChatMessage(deps: SendChatMessageDeps, request: SendChatMessageRequest): Promise<SendChatMessageResult> {
  const account = chatAccountIn(deps.threadAccounts, request.space, request.channel)
  if (isRefusal(account)) return account
  const known = await deps.chats.sent(account.accountId, request.idempotencyKey)
  const outcome = known ?? (await account.send(request.to, request.text, request.idempotencyKey))
  // A failure that may pass is not kept: the same key may be sent again.
  if (!known && (outcome.kind === 'sent' || !outcome.retryable)) await deps.chats.remember(account.accountId, request.idempotencyKey, outcome, deps.clock.now())
  if (outcome.kind === 'failed') return outcome
  if (request.taskId !== null) {
    const now = deps.clock.now()
    const link = { ...outcome.thread, accountId: account.accountId, taskId: request.taskId, space: request.space, sessionId: request.sessionId, lastSeenTs: outcome.ts, url: null, linkedAt: now }
    await deps.threads.link(link, 'quiet')
    await deps.threads.saveAnswer({ ...link, endedAt: null }, { thread: outcome.thread, ts: outcome.ts, sender: { kind: 'self', name: 'you' }, text: request.text }, 'context', now)
  }
  return { kind: 'sent', accountId: account.accountId, chatId: outcome.thread.channelId, address: outcome.address, ts: outcome.ts }
}
