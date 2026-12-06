import type { ContactEntry } from '../domain/inbox.js'
import type { ChatMessageView } from './contact-brief.js'

/** The bridge does not run or did not answer: try again later. */
export type BridgeOff = { kind: 'off' }
/** The bridge said no, with a reason the caller can act on. */
export type BridgeRefusal = { kind: 'refused' | 'failed' | 'unavailable'; reason: string; retryable: boolean }

export interface ChatRead { kind: 'messages'; accountId: string; chatId: string; address: string | null; messages: ChatMessageView[] }
export interface ChatSent { kind: 'sent'; accountId: string; chatId: string; address: string; ts: string }
export interface ChatLinked { kind: 'linked'; accountId: string; chatId: string }
export interface ChatIgnored { kind: 'ignored'; count: number }
export interface ChatContacts {
  kind: 'contacts'
  contacts: { chatId: string; address: string | null; name: string; lastAt: string }[]
  lookup: { kind: 'found'; chatId: string; address: string } | { kind: 'not_on_channel' } | { kind: 'unavailable'; reason: string; retryable: boolean } | null
}

/** The channel bridge's chats, as the cockpit asks for them (infrastructure/channel-bridge/chat-client.ts). */
export interface ChatBridge {
  /** The chats no task holds; null while the bridge does not run or cannot be read. */
  unlinked(): Promise<ContactEntry[] | null>
  /** `waiting`: only the messages no task holds that wait for a person, oldest first. */
  read(request: { space: string; taskId: string | null; chat: string | null; limit: number; waiting?: boolean }): Promise<ChatRead | BridgeRefusal | BridgeOff>
  /** `accountId`: the account the chat belongs to, where the caller knows it; the bridge refuses another space's. */
  link(request: { space: string; taskId: string; sessionId: string; chat: string; adopt: 'wake' | 'quiet'; accountId?: string }): Promise<ChatLinked | BridgeRefusal | BridgeOff>
  /** A person ignored the messages they were shown (their ids); what came after stays. */
  ignore(request: { space: string; accountId: string; chatId: string; messageIds: readonly string[] }): Promise<ChatIgnored | BridgeRefusal | BridgeOff>
  send(request: { space: string; taskId: string | null; sessionId: string; to: string; text: string; idempotencyKey: string }): Promise<ChatSent | BridgeRefusal | BridgeOff>
  contacts(request: { space: string; query: string }): Promise<ChatContacts | BridgeRefusal | BridgeOff>
  /** A stored file's bytes; null when there is none or the bridge cannot say. */
  file(fileId: string): Promise<{ mimeType: string; data: Buffer } | null>
}
