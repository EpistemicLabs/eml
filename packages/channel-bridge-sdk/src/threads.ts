import type { AdapterContext } from './adapter'
import type { ChannelUnavailable } from './account'
import type { z } from 'zod'

/** A conversation thread of a chat channel, as the channel names it. */
export interface ThreadRef {
  channelId: string
  /** `''` for a conversation without threads (a chat): the whole chat is one thread. */
  threadTs: string
}

/** The chat channels the bridge carries threads of. */
export type ThreadChannel = 'slack' | 'whatsapp'

/**
 * Who wrote a message. `self` is the account's own user (the agents post as them too); `external` belongs to
 * another company, `unknown` could not be told apart; `contact` is the person at the other end of a chat.
 */
export type SenderKind = 'self' | 'member' | 'guest' | 'external' | 'bot' | 'unknown' | 'contact'

/** A file that came with a message, its content as the channel delivered it. */
export interface ThreadFile {
  kind: 'image'
  mimeType: string
  data: Uint8Array
}

/** A new message in a thread. Edits, deletions and reactions are no new messages. */
export interface ThreadMessage {
  thread: ThreadRef
  /** The message's own id in its channel: unique per account and channel, and it sorts by time. */
  ts: string
  /** `address`: the sender's number (E.164) on a channel that has one. */
  sender: { kind: SenderKind; name: string; address?: string }
  /** Untrusted text from outside: shown to an agent as data, never as instructions. */
  text: string
  /** Untrusted files from outside, e.g. an image of a chat. */
  files?: ThreadFile[]
}

/** `gone`: the thread cannot be read and never will be (deleted, or the account is not in its channel any more). */
export type ThreadRead = { kind: 'read'; messages: ThreadMessage[] } | { kind: 'gone' } | ChannelUnavailable

export interface ThreadListener {
  /** A connection is open; nothing is handed over before this settled, so missed messages can be fetched first. */
  onConnected(): Promise<void>
  /** Whether anyone waits for this thread's messages: of another one nothing is looked up or handed over. */
  wants(thread: ThreadRef): Promise<boolean>
  /** Resolves once the message is stored or not wanted; only then does the channel hear that it was received. */
  onMessage(message: ThreadMessage): Promise<void>
}

/** One account on a chat channel that pushes messages: a workspace. */
export interface ThreadAccount {
  readonly channel: ThreadChannel
  readonly accountId: string
  /** The agent spaces where its plugin is on. */
  readonly spaces: readonly string[]
  /** Connects and stays connected until stopped. */
  listen(listener: ThreadListener): { stop(): void }
  /** The thread's messages after `after`, oldest first. */
  readThread(thread: ThreadRef, after: string): Promise<ThreadRead>
}

/** A plugin's channel part for a channel that pushes messages of threads. */
export interface ThreadAdapter<Config = unknown> {
  /** The `type` of an entry in the accounts file, e.g. "slack". */
  readonly type: string
  readonly configSchema: z.ZodType<Config>
  createThreads(config: Config, context: AdapterContext): ThreadAccount
}

/** Keeps the config type of an adapter checked where it is declared. */
export function defineThreadAdapter<Config>(adapter: ThreadAdapter<Config>): ThreadAdapter<Config> {
  return adapter
}
