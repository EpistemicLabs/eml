import type { ChannelUnavailable } from './account'
import type { ThreadAccount, ThreadRef } from './threads'

/**
 * Why a chat message could not be sent. `outcome_unknown`: the channel failed after the text went out to it, so it may
 * have arrived; sending it again could send it twice.
 */
export type ChatSendFailure = 'not_on_channel' | 'invalid_recipient' | 'not_connected' | 'logged_out' | 'unreachable' | 'outcome_unknown'

/** `thread`: the chat it went to; `ts`: the sent message's id; `address`: the recipient's number (E.164). */
export type ChatSendOutcome =
  | { kind: 'sent'; thread: ThreadRef; ts: string; address: string }
  | { kind: 'failed'; reason: ChatSendFailure; retryable: boolean }

/** Whether a number can be written to on the channel, and as which chat. */
export type ChatLookup =
  | { kind: 'found'; thread: ThreadRef; address: string }
  | { kind: 'not_on_channel' }
  | ChannelUnavailable

/**
 * unlinked    no device link: nothing is received or sent
 * linking     a link attempt waits for the phone (a QR code or a pairing code to enter)
 * connecting  linked, the connection is being opened
 * connected   linked and connected
 * logged_out  the phone ended the link; it starts again from unlinked
 * replaced    another program took the link over; the account stopped
 */
export type LinkState = 'unlinked' | 'linking' | 'connecting' | 'connected' | 'logged_out' | 'replaced'

/** `qr` and `pairingCode` only while linking; `phone` (E.164) once linked. */
export interface LinkStatus {
  state: LinkState
  qr?: string
  pairingCode?: string
  phone?: string
}

export type LinkMethod = 'qr' | 'code'

/** Linking the account as a device of the user's phone. */
export interface ChatLink {
  status(): LinkStatus
  /** Starts a link attempt: a QR code to scan, or a pairing code for the phone number given. */
  start(method: LinkMethod, phoneNumber?: string): Promise<LinkStatus>
  /** Ends the link and deletes the account's keys. */
  unlink(): Promise<void>
}

/**
 * One account on a chat channel without threads (WhatsApp): each chat is one thread (`threadTs` is `''`). It keeps
 * the messages of chats no task holds (`keepsUnlinked`), so a person can take them on; it sends itself.
 */
export interface ChatAccount extends ThreadAccount {
  readonly keepsUnlinked: true
  /** The chat of a number (E.164 or digits) or a chat id, without asking the channel; null for neither. */
  chatOf(to: string): ThreadRef | null
  /** The number (E.164) a chat is with, when the chat id names it. */
  addressOf(thread: ThreadRef): string | null
  /** Sends the text. Asked twice, it sends twice: the bridge keeps a send's outcome by its idempotency key. */
  send(to: string, text: string): Promise<ChatSendOutcome>
  /** Asks the channel whether the number is on it. */
  lookup(number: string): Promise<ChatLookup>
  readonly link: ChatLink
}

export function isChatAccount(account: ThreadAccount): account is ChatAccount {
  return 'keepsUnlinked' in account && account.keepsUnlinked === true
}
