import type { ThreadAccount, ThreadRef } from '@engramprotocol/channel-bridge-sdk'
import type { ChatMessage, ThreadStore } from '../ports/thread-store'
import { chatAccountIn, isRefusal } from './chat-account'
import type { ChatAccountRefusal, ChatChannel } from './chat-account'

export interface ReadChatDeps {
  threads: ThreadStore
  threadAccounts: readonly ThreadAccount[]
}

export interface ReadChatRequest {
  space: string
  /** The caller's task, whose messages the read confirms; null for none. */
  taskId: string | null
  channel: ChatChannel
  /** A number or a chat id; null for the one chat of the task. */
  chat: string | null
  limit: number
  /** Only the messages no task holds that wait for a person (the Inbox's contact), oldest first. */
  waiting?: boolean
}

export type ReadChatResult =
  | { kind: 'messages'; accountId: string; chatId: string; address: string | null; messages: (ChatMessage & { sender: { address?: string } })[] }
  | ChatAccountRefusal
  | { kind: 'refused'; reason: 'invalid_chat' | 'chat_needed' | 'not_allowed'; retryable: false }

/**
 * The last messages of a chat, oldest first, with their files: those a task of the caller's space holds and those no
 * task holds, never another space's. Allowed for a chat linked in the caller's space, and
 * for one no open task holds where the account is on. The caller's task has read its own messages among them.
 */
export async function readChat(deps: ReadChatDeps, request: ReadChatRequest): Promise<ReadChatResult> {
  const account = chatAccountIn(deps.threadAccounts, request.space, request.channel)
  if (isRefusal(account)) return account
  let thread: ThreadRef | null
  if (request.chat !== null) {
    thread = account.chatOf(request.chat)
    if (!thread) return { kind: 'refused', reason: 'invalid_chat', retryable: false }
  } else {
    const held = request.taskId === null ? [] : (await deps.threads.linksOfTask(request.taskId)).filter((link) => link.accountId === account.accountId && link.endedAt === null)
    if (held.length !== 1 || !held[0]) return { kind: 'refused', reason: 'chat_needed', retryable: false }
    thread = { channelId: held[0].channelId, threadTs: held[0].threadTs }
  }
  const link = await deps.threads.linkOf(account.accountId, thread)
  if (link && link.endedAt === null && link.space !== request.space) return { kind: 'refused', reason: 'not_allowed', retryable: false }
  const messages = request.waiting === true
    ? await deps.threads.waitingMessages(account.accountId, thread, request.limit)
    : await deps.threads.chatMessages(account.accountId, thread, request.space, request.limit)
  const own = request.taskId === null ? [] : messages.filter((message) => message.taskId === request.taskId).map((message) => message.id)
  if (request.taskId !== null && own.length > 0) await deps.threads.confirm(request.taskId, own)
  const address = account.addressOf(thread)
  return {
    kind: 'messages', accountId: account.accountId, chatId: thread.channelId, address,
    messages: messages.map((message) => (message.sender.kind === 'contact' && address ? { ...message, sender: { ...message.sender, address } } : message)),
  }
}
