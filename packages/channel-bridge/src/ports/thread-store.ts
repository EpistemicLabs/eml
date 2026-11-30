import type { ThreadMessage, ThreadRef } from '@engramprotocol/channel-bridge-sdk'
import type { AnswerRouting, ThreadLink } from '../domain/thread'

export const READ_LIMIT = 200

/** How far the wake of an answer is; null for one that wakes nobody. */
export type AnswerWake = 'pending' | 'delivered' | 'dead'

export interface StoredAnswer extends ThreadMessage {
  id: string
  accountId: string
  taskId: string
  routing: AnswerRouting
  receivedAt: string
  /** A read showed it before, so the agent may have acted on it. */
  shown: boolean
}

/** The answers of one task that wait to wake it. */
export interface PendingAnswers {
  taskId: string
  space: string
  /** The session that wrote last in one of their threads. */
  sessionId: string
  ids: string[]
  firstAt: string
  attempts: number
  retryAt: string | null
}

export interface ThreadStore {
  /** Links a thread to a task. The task that wrote last has the thread; another task's link goes. */
  link(link: Omit<ThreadLink, 'endedAt'>): Promise<void>
  linkOf(accountId: string, thread: ThreadRef): Promise<ThreadLink | null>
  linksOfAccount(accountId: string): Promise<ThreadLink[]>
  /** Every link that has not ended. */
  openLinks(): Promise<ThreadLink[]>
  linksOfTask(taskId: string): Promise<ThreadLink[]>
  /** Takes the thread off the task and deletes every message of it; false when it was not linked to it. */
  unlink(taskId: string, accountId: string, thread: ThreadRef): Promise<boolean>
  /**
   * Stores an answer once, moves the link's last seen message, and makes the wake pending, all or nothing.
   * False when the message was stored before.
   */
  saveAnswer(link: ThreadLink, message: ThreadMessage, routing: AnswerRouting, receivedAt: string): Promise<boolean>
  pending(): Promise<PendingAnswers[]>
  markWake(ids: string[], wake: AnswerWake): Promise<void>
  retryLater(ids: string[], attempts: number, retryAt: string): Promise<void>
  /** The task's oldest answers and context not confirmed yet, at most READ_LIMIT; marks them as shown. */
  unread(taskId: string): Promise<StoredAnswer[]>
  confirm(taskId: string, ids: string[]): Promise<void>
  /** The task closed: its links end, unless they ended before. */
  endTask(taskId: string, at: string): Promise<void>
  /** Ends one link: its thread cannot be read any more. */
  end(accountId: string, thread: ThreadRef, at: string): Promise<void>
  /**
   * Deletes what is kept no longer: links that ended before the time with their messages, and messages that came
   * before it and that their task has read or that no link of their task holds. How many messages went.
   */
  deleteBefore(at: string): Promise<number>
  /** Deletes all links and messages of accounts that are not among these, and links of a space their account is not on in. */
  keepOnly(accounts: readonly { accountId: string; spaces: readonly string[] }[]): Promise<void>
  /** How many answers of the thread wait for a person. */
  waiting(link: ThreadLink): Promise<number>
}
