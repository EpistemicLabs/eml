import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import type { ChannelUnavailable } from '../ports/channel'
import type { ThreadStore } from '../ports/thread-store'
import { chatAccountIn, isRefusal } from './chat-account'
import type { ChatAccountRefusal, ChatChannel } from './chat-account'

export interface FindContactDeps {
  threads: ThreadStore
  threadAccounts: readonly ThreadAccount[]
}

export interface FindContactRequest {
  space: string
  channel: ChatChannel
  /** A name or a number. */
  query: string
}

export interface FoundContact {
  chatId: string
  address: string | null
  name: string
  lastAt: string
}

export type ContactLookup = { kind: 'found'; chatId: string; address: string } | { kind: 'not_on_channel' } | ChannelUnavailable

export type FindContactResult = { kind: 'contacts'; contacts: FoundContact[]; lookup: ContactLookup | null } | ChatAccountRefusal

const MAX_CONTACTS = 20

/** The chats of the space's chat account the bridge holds whose name or number matches; for a number, also whether it is on the channel. */
export async function findContact(deps: FindContactDeps, request: FindContactRequest): Promise<FindContactResult> {
  const account = chatAccountIn(deps.threadAccounts, request.space, request.channel)
  if (isRefusal(account)) return account
  // A number or a chat id, as the channel reads it; else a name.
  const thread = account.chatOf(request.query)
  const address = thread ? account.addressOf(thread) : null
  const query = request.query.trim().toLowerCase()
  const contacts = (await deps.threads.knownChats(account.accountId))
    .map((chat) => ({ chatId: chat.thread.channelId, address: account.addressOf(chat.thread), name: chat.name, lastAt: chat.lastAt }))
    .filter((chat) => (thread !== null ? chat.chatId === thread.channelId || (address !== null && chat.address === address) : query !== '' && chat.name.toLowerCase().includes(query)))
    .slice(0, MAX_CONTACTS)
  if (address === null) return { kind: 'contacts', contacts, lookup: null }
  const found = await account.lookup(address)
  const lookup: ContactLookup = found.kind === 'found' ? { kind: 'found', chatId: found.thread.channelId, address: found.address } : found
  return { kind: 'contacts', contacts, lookup }
}
