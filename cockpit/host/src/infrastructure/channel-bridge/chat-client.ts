import { z } from 'zod'
import type { BridgeApiDeps } from '../../channel-bridge-api.js'
import { requestBridge, requestBridgeBytes } from './bridge-request.js'
import type { ContactEntry } from '../../domain/inbox.js'
import type { BridgeOff, BridgeRefusal, ChatBridge, ChatContacts, ChatIgnored, ChatLinked, ChatRead, ChatSent } from '../../application/chat-bridge.js'
import type { DeviceLinkBridge, LinkAnswer, LinkView } from '../../application/device-links.js'

const fileSchema = z.object({ id: z.string(), path: z.string(), mimeType: z.string(), bytes: z.number() })
const messageSchema = z.object({
  id: z.string(), ts: z.string(), sender: z.object({ kind: z.string(), name: z.string(), address: z.string().optional() }), text: z.string(), receivedAt: z.string(),
  files: z.array(fileSchema).default([]),
})
const unlinkedSchema = z.object({
  chats: z.array(z.object({
    accountId: z.string(), chatId: z.string(), address: z.string().nullable(), name: z.string(), count: z.number(), lastAt: z.string(),
    spaces: z.array(z.string()), earlierTaskId: z.string().nullable(),
  })),
})
const readSchema = z.object({ kind: z.literal('messages'), accountId: z.string(), chatId: z.string(), address: z.string().nullable(), messages: z.array(messageSchema) })
const refusedSchema = z.object({ kind: z.enum(['refused', 'failed', 'unavailable']), reason: z.string(), retryable: z.boolean().default(false) })
const linkedSchema = z.object({ kind: z.literal('linked'), accountId: z.string(), chatId: z.string() })
const ignoredSchema = z.object({ kind: z.literal('ignored'), count: z.number() })
const linkStateSchema = z.enum(['unlinked', 'linking', 'connecting', 'connected', 'logged_out', 'replaced'])
const linkSchema = z.object({
  kind: z.literal('link'),
  status: z.object({ state: linkStateSchema, qr: z.string().optional(), pairingCode: z.string().optional(), phone: z.string().optional() }),
})
const accountsSchema = z.object({
  accounts: z.array(z.object({ accountId: z.string(), link: z.object({ state: linkStateSchema, phone: z.string().optional() }).nullable() })),
})
const unlinkedAccountSchema = z.object({ kind: z.literal('unlinked') })
const sentSchema = z.object({ kind: z.literal('sent'), accountId: z.string(), chatId: z.string(), address: z.string(), ts: z.string() })
const contactsSchema = z.object({
  kind: z.literal('contacts'),
  contacts: z.array(z.object({ chatId: z.string(), address: z.string().nullable(), name: z.string(), lastAt: z.string() })),
  lookup: z.union([
    z.object({ kind: z.literal('found'), chatId: z.string(), address: z.string() }),
    z.object({ kind: z.literal('not_on_channel') }),
    z.object({ kind: z.literal('unavailable'), reason: z.string(), retryable: z.boolean() }),
  ]).nullable(),
})


/**
 * The cockpit's calls to the bridge's chat routes, with the token only the host holds. Ids and outcomes may be
 * logged by a caller; a message or a number never.
 */
export class ChatClient implements ChatBridge, DeviceLinkBridge {
  constructor(private readonly bridge: BridgeApiDeps) {}

  /** The chats no task holds; null while the bridge does not run or cannot be read. */
  async unlinked(): Promise<ContactEntry[] | null> {
    const answer = await this.call('GET', '/v1/chats/unlinked')
    const read = answer === null ? null : unlinkedSchema.safeParse(answer.body)
    return read?.success ? read.data.chats.map(({ name: _name, ...entry }) => entry) : null
  }

  async read(request: { space: string; taskId: string | null; chat: string | null; limit: number; waiting?: boolean }): Promise<ChatRead | BridgeRefusal | BridgeOff> {
    return this.parse(await this.call('POST', '/v1/chats/read', { ...request, channel: 'whatsapp' }), readSchema)
  }

  async link(request: { space: string; taskId: string; sessionId: string; chat: string; adopt: 'wake' | 'quiet'; accountId?: string }): Promise<ChatLinked | BridgeRefusal | BridgeOff> {
    return this.parse(await this.call('POST', '/v1/chats/link', { ...request, channel: 'whatsapp' }), linkedSchema)
  }

  async ignore(request: { space: string; accountId: string; chatId: string; messageIds: readonly string[] }): Promise<ChatIgnored | BridgeRefusal | BridgeOff> {
    return this.parse(await this.call('POST', '/v1/chats/ignore', { ...request, messageIds: [...request.messageIds] }), ignoredSchema)
  }

  async send(request: { space: string; taskId: string | null; sessionId: string; to: string; text: string; idempotencyKey: string }): Promise<ChatSent | BridgeRefusal | BridgeOff> {
    return this.parse(await this.call('POST', '/v1/chats/send', { ...request, channel: 'whatsapp' }), sentSchema)
  }

  async contacts(request: { space: string; query: string }): Promise<ChatContacts | BridgeRefusal | BridgeOff> {
    return this.parse(await this.call('POST', '/v1/chats/contacts', { ...request, channel: 'whatsapp' }), contactsSchema)
  }

  async accounts(): Promise<Array<{ accountId: string; link: LinkView | null }> | null> {
    const answer = await this.call('GET', '/v1/accounts')
    const read = answer === null ? null : accountsSchema.safeParse(answer.body)
    return read?.success ? read.data.accounts : null
  }

  async linkStatus(accountId: string): Promise<LinkAnswer | BridgeRefusal | BridgeOff> {
    return this.parse(await this.call('GET', `/v1/accounts/${encodeURIComponent(accountId)}/link`), linkSchema)
  }

  async startLink(accountId: string, method: 'qr' | 'code', phoneNumber?: string): Promise<LinkAnswer | BridgeRefusal | BridgeOff> {
    return this.parse(await this.call('POST', `/v1/accounts/${encodeURIComponent(accountId)}/link`, { method, ...(method === 'code' && phoneNumber ? { phoneNumber } : {}) }), linkSchema)
  }

  async unlinkAccount(accountId: string): Promise<{ kind: 'unlinked' } | BridgeRefusal | BridgeOff> {
    return this.parse(await this.call('POST', `/v1/accounts/${encodeURIComponent(accountId)}/unlink`, {}), unlinkedAccountSchema)
  }

  /** A stored file's bytes; null when there is none or the bridge cannot say. */
  async file(fileId: string): Promise<{ mimeType: string; data: Buffer } | null> {
    const answer = await requestBridgeBytes(this.bridge, `/v1/chats/files/${encodeURIComponent(fileId)}`)
    return answer && answer.status === 200 ? { mimeType: answer.contentType, data: answer.data } : null
  }

  private parse<T>(answer: { body: unknown } | null, schema: z.ZodType<T>): T | BridgeRefusal | BridgeOff {
    if (answer === null) return { kind: 'off' }
    const ok = schema.safeParse(answer.body)
    if (ok.success) return ok.data
    const refused = refusedSchema.safeParse(answer.body)
    return refused.success ? refused.data : { kind: 'off' }
  }

  private call(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<{ status: number; body: unknown } | null> {
    return requestBridge(this.bridge, method, path, body)
  }
}
