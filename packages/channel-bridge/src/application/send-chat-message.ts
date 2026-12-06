import { createHash } from 'crypto'
import type { ChatAccount, ChatSendFailure, ChatSendOutcome, ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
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

/** `in_progress`: another call with the same key is sending it now; `send_id_mismatch`: the key was used for another message. */
export type SendChatMessageResult =
  | { kind: 'sent'; accountId: string; chatId: string; address: string; ts: string }
  | { kind: 'failed'; reason: ChatSendFailure | 'in_progress' | 'send_id_mismatch'; retryable: boolean }
  | ChatAccountRefusal

/**
 * Sends a text from the space's chat account, once per idempotency key. Sent for a task, the chat is linked to it
 * quietly (its session wrote, so answers wake it) and the text is kept as the task's own message. Without a task it
 * is sent and nothing is linked.
 */
export async function sendChatMessage(deps: SendChatMessageDeps, request: SendChatMessageRequest): Promise<SendChatMessageResult> {
  const account = chatAccountIn(deps.threadAccounts, request.space, request.channel)
  if (isRefusal(account)) return account
  const reservation = await deps.chats.reserve(account.accountId, request.idempotencyKey, fingerprintOf(request), deps.clock.now())
  if (reservation.kind === 'in_progress') return { kind: 'failed', reason: 'in_progress', retryable: true }
  // A retry is the same message; another one under the key is refused, never answered with the first one's outcome.
  if (reservation.kind === 'mismatch') return { kind: 'failed', reason: 'send_id_mismatch', retryable: false }
  const outcome = reservation.kind === 'known' ? reservation.outcome : await sendSettled(deps, account, request)
  if (outcome.kind === 'failed') return outcome
  if (request.taskId !== null) {
    const now = deps.clock.now()
    const link = { ...outcome.thread, accountId: account.accountId, taskId: request.taskId, space: request.space, sessionId: request.sessionId, lastSeenTs: outcome.ts, url: null, linkedAt: now }
    await deps.threads.link(link, 'quiet')
    await deps.threads.saveAnswer({ ...link, endedAt: null }, { thread: outcome.thread, ts: outcome.ts, sender: { kind: 'self', name: 'you' }, text: request.text }, 'context', now)
  }
  return { kind: 'sent', accountId: account.accountId, chatId: outcome.thread.channelId, address: outcome.address, ts: outcome.ts }
}

/** What makes a send this message: its recipient and its text, as given. */
export function fingerprintOf(request: Pick<SendChatMessageRequest, 'to' | 'text'>): string {
  return createHash('sha256').update(JSON.stringify([request.to, request.text])).digest('hex')
}

const UNKNOWN: ChatSendOutcome = { kind: 'failed', reason: 'outcome_unknown', retryable: false }

/**
 * Sends under a reserved key and settles the key on every path. A failure before anything went out frees the key; when
 * it cannot be freed, that failure is kept, so a retry sends (the store takes a kept retryable failure again) and it
 * never turns into an unknown outcome. A channel that threw may have sent: that outcome is not known.
 */
async function sendSettled(deps: SendChatMessageDeps, account: ChatAccount, request: SendChatMessageRequest): Promise<ChatSendOutcome> {
  let outcome: ChatSendOutcome
  try {
    outcome = await account.send(request.to, request.text)
  } catch {
    outcome = UNKNOWN
  }
  const kept = outcome
  if (kept.kind === 'failed' && kept.retryable) {
    await deps.chats.release(account.accountId, request.idempotencyKey).catch(() => deps.chats.settle(account.accountId, request.idempotencyKey, kept))
  } else {
    await deps.chats.settle(account.accountId, request.idempotencyKey, kept)
  }
  return kept
}
