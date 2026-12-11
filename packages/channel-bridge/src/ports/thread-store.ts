import type { ThreadMessage, ThreadRef } from '@engramprotocol/channel-bridge-sdk'
import type { AnswerRouting, ThreadLink } from '../domain/thread'

export const READ_LIMIT = 200
export const CONTEXT_LIMIT = 20

/** How far the wake of an answer is; null for one that wakes nobody. */
export type AnswerWake = 'pending' | 'delivered' | 'dead'

export interface StoredAnswer extends Pick<ThreadMessage, 'ts' | 'sender' | 'text'> {
  id: string
  receivedAt: string
  /** A read showed it before, so the agent may have acted on it. */
  shown: boolean
}

/** A file of a message, as the bridge keeps it. */
export interface NewFile {
  path: string
  mimeType: string
  bytes: number
}

export interface StoredFile extends NewFile {
  id: string
}

/** A message of a chat as a read shows it: whose task holds it (null for none) and its files. */
export interface ChatMessage extends StoredAnswer {
  taskId: string | null
  files: StoredFile[]
}

/** The messages of one chat that no task holds and no person ignored yet. */
export interface UnlinkedChat {
  accountId: string
  thread: ThreadRef
  count: number
  firstAt: string
  lastAt: string
  /** The newest of them by WhatsApp's time. */
  lastTs: string
  /** The name the sender gave themselves, in the newest of them. */
  name: string
  /** The task that held the chat before, when one did. */
  earlierTaskId: string | null
}

/** A chat the bridge holds messages of. */
export interface KnownChat {
  accountId: string
  thread: ThreadRef
  /** The name the other side gave themselves, in their newest message. */
  name: string
  lastAt: string
}

/** How an existing message of a chat comes to the task it is linked to: woken for, or quietly, its session read them. */
export type Adopt = 'wake' | 'quiet'

/** The answers of one task that wait to wake it. */
export interface PendingAnswers {
  taskId: string
  space: string
  /** The session that wrote last in one of their threads. */
  sessionId: string
  ids: string[]
  /** The account of each answer, in the order of `ids`. */
  accountIds: string[]
  firstAt: string
  attempts: number
  retryAt: string | null
}

export interface ThreadStore {
  /**
   * Links a thread to a task. The task that wrote last has the thread; another task's link goes. The chat's messages
   * no task holds become the task's, and wake it when `adopt` says so.
   */
  link(link: Omit<ThreadLink, 'endedAt'>, adopt: Adopt): Promise<void>
  linkOf(accountId: string, thread: ThreadRef): Promise<ThreadLink | null>
  linksOfAccount(accountId: string): Promise<ThreadLink[]>
  /** Every link that has not ended. */
  openLinks(): Promise<ThreadLink[]>
  linksOfTask(taskId: string): Promise<ThreadLink[]>
  /** Takes the thread off the task and deletes every message of it; false when it was not linked to it. */
  unlink(taskId: string, accountId: string, thread: ThreadRef): Promise<boolean>
  /**
   * Stores an answer once, moves the link's last seen message, and makes the wake pending, all or nothing.
   * False when the message was stored before, or the thread was unlinked meanwhile.
   */
  saveAnswer(link: ThreadLink, message: ThreadMessage, routing: AnswerRouting, receivedAt: string): Promise<boolean>
  /** Stores a chat message no task holds, once; false when it was stored before. */
  saveUnlinked(accountId: string, message: ThreadMessage, receivedAt: string): Promise<boolean>
  /** The files of a stored message (by account, thread and message id), written after it was stored. */
  attachFiles(accountId: string, thread: ThreadRef, ts: string, files: readonly NewFile[]): Promise<void>
  /** How many files a stored message holds; null when it is not stored. */
  fileCount(accountId: string, thread: ThreadRef, ts: string): Promise<number | null>
  /** One entry per chat of these accounts with messages no task holds and no person ignored, newest first. */
  unlinkedChats(accountIds: readonly string[]): Promise<UnlinkedChat[]>
  /** A person ignored these messages of the chat, the ones they were shown; of them, those no task holds count. How many. */
  ignore(accountId: string, thread: ThreadRef, messageIds: readonly string[]): Promise<number>
  /** The last messages of a chat a task of the space holds or no task holds, oldest first, with their files. */
  chatMessages(accountId: string, thread: ThreadRef, space: string, limit: number): Promise<ChatMessage[]>
  /** The chat's messages no task holds and no person ignored yet, oldest first, at most `limit`, with their files. */
  waitingMessages(accountId: string, thread: ThreadRef, limit: number): Promise<ChatMessage[]>
  /** The chats of an account the bridge holds messages of, newest first. */
  knownChats(accountId: string): Promise<KnownChat[]>
  /** These answers' task closed before they woke it: no task holds them any more, and a person sees them again. */
  release(ids: readonly string[]): Promise<void>
  file(fileId: string): Promise<StoredFile | null>
  /** Forgets the files whose message is gone, and says where they were. */
  dropOrphanFiles(): Promise<string[]>
  /** Where every file a message holds is. */
  filePaths(): Promise<string[]>
  pending(): Promise<PendingAnswers[]>
  markWake(ids: string[], wake: AnswerWake): Promise<void>
  retryLater(ids: string[], attempts: number, retryAt: string): Promise<void>
  /**
   * What the task has not confirmed yet, oldest first: its answers, at most READ_LIMIT, and the newest context. Marks
   * them as shown. The accounts in `leaveOut` are read elsewhere (chats).
   */
  unread(taskId: string, leaveOut?: readonly string[]): Promise<StoredAnswer[]>
  confirm(taskId: string, ids: string[]): Promise<void>
  /** The task closed: its links end, unless they ended before. */
  endTask(taskId: string, at: string): Promise<void>
  /** Ends one link: its thread cannot be read any more. */
  end(accountId: string, thread: ThreadRef, at: string): Promise<void>
  /**
   * Deletes what is kept no longer: links that ended, or whose account went, before the time, with their messages; and
   * messages that came before it that their task has read, that are context, or that no link of their task holds. How
   * many messages went.
   */
  deleteBefore(at: string): Promise<number>
  /**
   * Which accounts there are now, and in which spaces they are on. A link of another one counts as gone from now; one
   * that is there again does not, so a space that could not be reached for a while loses nothing.
   */
  markPresent(accounts: readonly { accountId: string; spaces: readonly string[] }[], at: string): Promise<void>
  /** How many answers of the thread wait for a person. */
  waiting(link: ThreadLink): Promise<number>
}
