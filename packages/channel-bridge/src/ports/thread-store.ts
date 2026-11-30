import type { ThreadMessage, ThreadRef } from '@engramprotocol/channel-bridge-sdk'
import type { AnswerRouting, ThreadLink } from '../domain/thread'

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
  /** Takes the thread off the task, with the answers it has not been woken for; false when it was not linked to it. */
  unlink(taskId: string, accountId: string, thread: ThreadRef): Promise<boolean>
  /**
   * Stores an answer once, moves the link's last seen message, and makes the wake pending, all or nothing.
   * False when the message was stored before.
   */
  saveAnswer(link: ThreadLink, message: ThreadMessage, routing: AnswerRouting, receivedAt: string): Promise<boolean>
  pending(): Promise<PendingAnswers[]>
  markWake(ids: string[], wake: AnswerWake): Promise<void>
  retryLater(ids: string[], attempts: number, retryAt: string): Promise<void>
  /** The task's answers and context not confirmed yet, oldest first; marks them as shown. */
  unread(taskId: string): Promise<StoredAnswer[]>
  confirm(taskId: string, ids: string[]): Promise<void>
  /** The task closed: its links end, unless they ended before. */
  endTask(taskId: string, at: string): Promise<void>
  /** Deletes links that ended before the time, with every message of their threads; how many messages went. */
  deleteEndedBefore(at: string): Promise<number>
  /** What no task is woken for, of these accounts, newest first. */
  inbox(accountIds: string[], limit: number): Promise<StoredAnswer[]>
}
