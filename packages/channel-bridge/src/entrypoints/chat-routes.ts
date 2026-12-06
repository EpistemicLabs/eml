import { z } from 'zod'
import { isChatAccount } from '@engramprotocol/channel-bridge-sdk'
import type { ChatAccount, LinkStatus } from '@engramprotocol/channel-bridge-sdk'
import { linkChat } from '../application/link-chat'
import type { LinkChatDeps, LinkChatResult } from '../application/link-chat'
import { sendChatMessage } from '../application/send-chat-message'
import type { SendChatMessageDeps, SendChatMessageResult } from '../application/send-chat-message'
import { readChat } from '../application/read-chat'
import type { ReadChatResult } from '../application/read-chat'
import { findContact } from '../application/find-contact'
import type { FindContactResult } from '../application/find-contact'
import type { MediaFiles } from '../ports/media-files'
import type { Log } from './bridge-api'

export type ChatRouteDeps = LinkChatDeps & SendChatMessageDeps & { media: MediaFiles }

const id = z.string().min(1).max(200)
const channel = z.literal('whatsapp')
const chat = z.string().min(1).max(200)
const linkSchema = z.object({ space: id, taskId: id, sessionId: z.string().max(200), channel, chat, adopt: z.enum(['wake', 'quiet']), accountId: id.optional() })
/** The messages a person was shown: what arrived after stays and brings the entry back. */
const ignoreSchema = z.object({ space: id, accountId: id, chatId: chat, messageIds: z.array(id).min(1).max(200) })
const sendSchema = z.object({ space: id, taskId: id.nullable(), sessionId: id, channel, to: chat, text: z.string().min(1).max(4096), idempotencyKey: id })
const readSchema = z.object({ space: id, taskId: id.nullable(), channel, chat: chat.nullable().default(null), limit: z.number().int().min(1).max(200).default(30), waiting: z.boolean().default(false) })
const contactsSchema = z.object({ space: id, channel, query: z.string().min(1).max(200) })
const startLinkSchema = z.object({ method: z.enum(['qr', 'code']), phoneNumber: z.string().regex(/^\+?\d{6,15}$/).optional() })

type Refused = { kind: 'refused'; reason: string; retryable: false }
export type ChatRouteResult =
  | Refused
  | LinkChatResult
  | SendChatMessageResult
  | ReadChatResult
  | FindContactResult
  | { kind: 'unlinked_chats'; chats: UnlinkedChatView[] }
  | { kind: 'ignored'; count: number }
  | { kind: 'file'; mimeType: string; data: Uint8Array }
  | { kind: 'accounts'; accounts: AccountView[] }
  | { kind: 'link'; status: LinkStatus }
  | { kind: 'unlinked' }

export interface UnlinkedChatView {
  accountId: string
  channel: ChatAccount['channel']
  chatId: string
  address: string | null
  name: string
  count: number
  firstAt: string
  lastAt: string
  lastTs: string
  spaces: string[]
  earlierTaskId: string | null
}

export interface AccountView {
  accountId: string
  channel: string
  spaces: string[]
  /** A chat account's link, without a code to link with; null for another account. */
  link: Pick<LinkStatus, 'state' | 'phone'> | null
}

const refused = (reason: string): Refused => ({ kind: 'refused', reason, retryable: false })

/** The cockpit's side of the chats and of linking a chat account. Logs carry ids, outcomes and sizes, never a chat or a number. */
export async function handleChatRoute(deps: ChatRouteDeps, log: Log, method: string, path: string, body: unknown): Promise<ChatRouteResult> {
  const route = `${method} ${path}`
  if (route === 'GET /v1/chats/unlinked') {
    const accounts = deps.threadAccounts.filter((account): account is ChatAccount => isChatAccount(account) && account.spaces.length > 0)
    const entries = await deps.threads.unlinkedChats(accounts.map((account) => account.accountId))
    const chats = entries.flatMap((entry) => {
      const account = accounts.find((candidate) => candidate.accountId === entry.accountId)
      if (!account) return []
      return [{
        accountId: entry.accountId, channel: account.channel, chatId: entry.thread.channelId, address: account.addressOf(entry.thread), name: entry.name,
        count: entry.count, firstAt: entry.firstAt, lastAt: entry.lastAt, lastTs: entry.lastTs, spaces: [...account.spaces], earlierTaskId: entry.earlierTaskId,
      }]
    })
    return { kind: 'unlinked_chats', chats }
  }
  if (route === 'POST /v1/chats/link') {
    const parsed = linkSchema.safeParse(body)
    if (!parsed.success) return refused('invalid_request')
    const result = await linkChat(deps, parsed.data)
    log('chat.link', { taskId: parsed.data.taskId, adopt: parsed.data.adopt, outcome: result.kind === 'refused' ? result.reason : result.kind })
    return result
  }
  if (route === 'POST /v1/chats/ignore') {
    const parsed = ignoreSchema.safeParse(body)
    if (!parsed.success) return refused('invalid_request')
    // Only a chat of an account that is on in the space the person ignored it in.
    const on = deps.threadAccounts.some((account) => account.accountId === parsed.data.accountId && isChatAccount(account) && account.spaces.includes(parsed.data.space))
    if (!on) return refused('unknown_chat')
    const count = await deps.threads.ignore(parsed.data.accountId, { channelId: parsed.data.chatId, threadTs: '' }, parsed.data.messageIds)
    log('chat.ignore', { accountId: parsed.data.accountId, count })
    return { kind: 'ignored', count }
  }
  if (route === 'POST /v1/chats/send') {
    const parsed = sendSchema.safeParse(body)
    if (!parsed.success) return refused('invalid_request')
    const result = await sendChatMessage(deps, parsed.data)
    log('chat.send', { outcome: result.kind === 'sent' ? 'sent' : result.reason, length: parsed.data.text.length })
    return result
  }
  if (route === 'POST /v1/chats/read') {
    const parsed = readSchema.safeParse(body)
    if (!parsed.success) return refused('invalid_request')
    const result = await readChat(deps, parsed.data)
    log('chat.read', { outcome: result.kind === 'messages' ? 'messages' : result.reason, count: result.kind === 'messages' ? result.messages.length : 0 })
    return result
  }
  if (route === 'POST /v1/chats/contacts') {
    const parsed = contactsSchema.safeParse(body)
    if (!parsed.success) return refused('invalid_request')
    const result = await findContact(deps, parsed.data)
    log('chat.contacts', { outcome: result.kind === 'contacts' ? 'contacts' : result.reason, count: result.kind === 'contacts' ? result.contacts.length : 0 })
    return result
  }
  const file = method === 'GET' ? path.match(/^\/v1\/chats\/files\/([^/]+)$/) : null
  if (file?.[1]) {
    const stored = await deps.threads.file(decodeURIComponent(file[1]))
    const data = stored ? await deps.media.read(stored.path) : null
    if (!stored || !data) return refused('unknown_file')
    return { kind: 'file', mimeType: stored.mimeType, data }
  }
  if (route === 'GET /v1/accounts') {
    return {
      kind: 'accounts',
      accounts: deps.threadAccounts.map((account) => ({
        accountId: account.accountId, channel: account.channel, spaces: [...account.spaces],
        link: isChatAccount(account) ? linkView(account.link.status()) : null,
      })),
    }
  }
  const linking = path.match(/^\/v1\/accounts\/([^/]+)\/(link|unlink)$/)
  if (!linking?.[1]) return refused('unknown_route')
  const accountId = decodeURIComponent(linking[1])
  const account = deps.threadAccounts.find((candidate): candidate is ChatAccount => candidate.accountId === accountId && isChatAccount(candidate))
  if (!account) return refused('unknown_account')
  switch (`${method} ${linking[2]}`) {
    case 'GET link':
      return { kind: 'link', status: account.link.status() }
    case 'POST link': {
      const parsed = startLinkSchema.safeParse(body)
      if (!parsed.success || (parsed.data.method === 'code' && !parsed.data.phoneNumber)) return refused('invalid_request')
      const status = await account.link.start(parsed.data.method, parsed.data.phoneNumber)
      log('account.link', { accountId, method: parsed.data.method, state: status.state })
      return { kind: 'link', status }
    }
    case 'POST unlink':
      await account.link.unlink()
      log('account.unlink', { accountId })
      return { kind: 'unlinked' }
    default:
      return refused('unknown_route')
  }
}

function linkView(status: LinkStatus): AccountView['link'] {
  return { state: status.state, ...(status.phone ? { phone: status.phone } : {}) }
}
