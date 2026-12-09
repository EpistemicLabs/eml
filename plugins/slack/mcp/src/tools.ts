import { z } from 'zod'
import { decodeText, formatMessage, mentionedUserIds, permalinkOf, utcTime, type NameOf, type SlackMessage } from './mrkdwn'
import { refusalText, type ApiResult, type Refusal, type SlackMethod, type SlackWebApi } from './slack-web-api'

// The shapes of the Slack answers the tools read; Slack may add fields, so reads are loose. Only
// what a send needs to name its message is strict.
const next = z.looseObject({ next_cursor: z.string().optional() }).optional()
const messageSchema = z.looseObject({
  ts: z.string(),
  user: z.string().optional(),
  bot_id: z.string().optional(),
  username: z.string().optional(),
  text: z.string().optional(),
  thread_ts: z.string().optional(),
  reply_count: z.number().optional(),
  files: z.array(z.looseObject({ name: z.string().optional(), title: z.string().optional(), permalink: z.string().optional() })).optional(),
})
const messagesSchema = z.looseObject({ messages: z.array(messageSchema), has_more: z.boolean().optional(), response_metadata: next })
const userSchema = z.looseObject({
  id: z.string(),
  name: z.string().optional(),
  real_name: z.string().optional(),
  deleted: z.boolean().optional(),
  is_bot: z.boolean().optional(),
  profile: z.looseObject({ display_name: z.string().optional(), real_name: z.string().optional() }).optional(),
})
type SlackUser = z.infer<typeof userSchema>
const authSchema = z.looseObject({ url: z.string(), user: z.string(), user_id: z.string() })
const userInfoSchema = z.looseObject({ user: userSchema })
const usersSchema = z.looseObject({ members: z.array(userSchema), response_metadata: next })
const searchSchema = z.looseObject({
  messages: z.looseObject({
    paging: z.looseObject({ page: z.number().optional(), pages: z.number().optional() }).optional(),
    total: z.number().optional(),
    matches: z.array(z.looseObject({
      channel: z.looseObject({ id: z.string().optional(), name: z.string().optional() }).optional(),
      user: z.string().optional(),
      username: z.string().optional(),
      ts: z.string(),
      text: z.string().optional(),
      permalink: z.string().optional(),
    })),
  }),
})
const channelsSchema = z.looseObject({
  channels: z.array(z.looseObject({
    id: z.string(),
    name: z.string().optional(),
    is_private: z.boolean().optional(),
    is_member: z.boolean().optional(),
    is_im: z.boolean().optional(),
    user: z.string().optional(),
  })),
  response_metadata: next,
})
const postedSchema = z.object({ channel: z.string().min(1), ts: z.string().regex(/^\d{10}\.\d{6}$/) })

const THREAD_TS = /^\d{10}\.\d{6}$/
const USER_ID = /^[UW][A-Z0-9]+$/
const PAGE_SIZE = 200
const MAX_PAGES = 5
export const MAX_MESSAGE_LENGTH = 12_000

type Identity = z.infer<typeof authSchema>

/**
 * The tools of the slack plugin's MCP part, for one workspace on one user token. Their names, arguments
 * and answers are a contract: skills call them by name and read their text, and the cockpit reads the
 * send tool's answer to follow a thread. Each answers with text, also when Slack refuses: what went
 * wrong is an answer, not an exception.
 */
export class Workspace {
  private identityLoaded: Identity | null = null
  private readonly names = new Map<string, string>()
  private readonly unknownUsers = new Set<string>()

  constructor(private readonly api: SlackWebApi) {}

  private call<T>(method: SlackMethod, params: Record<string, string | number | boolean | undefined>, schema: z.ZodType<T>): Promise<ApiResult<T>> {
    return this.api.call(method, params, schema)
  }

  /** Who the token is and where the workspace lives; asked once, and again only after a failure. */
  private async identity(): Promise<ApiResult<Identity>> {
    if (this.identityLoaded) return { ok: true, value: this.identityLoaded }
    const found = await this.call('auth.test', {}, authSchema)
    if (found.ok) this.identityLoaded = found.value
    return found
  }

  private nameOfUser(user: SlackUser): string {
    return user.profile?.display_name || user.profile?.real_name || user.real_name || user.name || user.id
  }

  /** Looks the names of these users up (each once per process) and returns what is known; an id stays an id. */
  private async namesFor(ids: Iterable<string>): Promise<NameOf> {
    for (const id of new Set(ids)) {
      if (this.names.has(id) || this.unknownUsers.has(id)) continue
      const found = await this.call('users.info', { user: id }, userInfoSchema)
      if (found.ok) this.names.set(id, this.nameOfUser(found.value.user))
      else if (found.reason === 'not_found') this.unknownUsers.add(id)
      else break
    }
    return (id) => this.names.get(id)
  }

  private async showMessages(messages: SlackMessage[]): Promise<string[]> {
    const nameOf = await this.namesFor(messages.flatMap((m) => [...(m.user ? [m.user] : []), ...mentionedUserIds(m.text ?? '')]))
    return messages.map((m) => formatMessage(m, nameOf))
  }

  /** A channel's messages, oldest first. */
  async readChannel(args: { channel_id: string; limit?: number; cursor?: string; oldest?: string; latest?: string }): Promise<string> {
    const found = await this.call('conversations.history', { channel: args.channel_id, limit: args.limit ?? 50, cursor: args.cursor, oldest: args.oldest, latest: args.latest }, messagesSchema)
    if (!found.ok) return refusalText(found)
    const blocks = await this.showMessages([...found.value.messages].reverse())
    return this.withCursor(blocks, 'No messages in this range.', found.value.has_more, found.value.response_metadata?.next_cursor, 'older messages')
  }

  /** A thread: its parent and replies, oldest first. */
  async readThread(args: { channel_id: string; thread_ts: string; limit?: number; cursor?: string }): Promise<string> {
    const found = await this.call('conversations.replies', { channel: args.channel_id, ts: args.thread_ts, limit: args.limit ?? 100, cursor: args.cursor }, messagesSchema)
    if (!found.ok) return refusalText(found)
    const blocks = await this.showMessages(found.value.messages)
    return this.withCursor(blocks, 'No messages in this thread.', found.value.has_more, found.value.response_metadata?.next_cursor, 'later replies')
  }

  private withCursor(blocks: string[], empty: string, more: boolean | undefined, cursor: string | undefined, what: string): string {
    if (blocks.length === 0) return empty
    return more && cursor ? `${blocks.join('\n\n')}\n\nnext_cursor: ${cursor} (pass it as cursor for ${what})` : blocks.join('\n\n')
  }

  /** Messages the user can see, public and private, by Slack's search query. */
  async searchMessages(args: { query: string; limit?: number; page?: number }): Promise<string> {
    const found = await this.call('search.messages', { query: args.query, count: args.limit ?? 20, page: args.page ?? 1 }, searchSchema)
    if (!found.ok) return refusalText(found)
    const { matches, paging, total } = found.value.messages
    if (matches.length === 0) return 'No messages found.'
    const nameOf = await this.namesFor(matches.flatMap((m) => [...(m.user ? [m.user] : []), ...mentionedUserIds(m.text ?? '')]))
    const blocks = matches.map((m) => {
      const name = m.user ? nameOf(m.user) : undefined
      const author = m.user ? (name ? `${name} (${m.user})` : m.user) : (m.username ?? 'unknown')
      const where = m.channel?.name ? `#${m.channel.name}` : (m.channel?.id ?? 'unknown channel')
      return [`${where} | ${author} | ${utcTime(m.ts)} | ts=${m.ts}`, m.permalink ?? '', decodeText(m.text ?? '', nameOf)].filter((line) => line !== '').join('\n')
    })
    const where = paging?.page !== undefined && paging.pages !== undefined ? `page ${paging.page} of ${paging.pages}` : 'page 1'
    return `${blocks.join('\n\n')}\n\n${total ?? matches.length} messages in all (${where})`
  }

  /** Channels the user can see, by name; private ones, group messages and DMs when the token's scopes allow. */
  async listChannels(args: { query?: string; cursor?: string }): Promise<string> {
    const who = await this.identity()
    if (!who.ok) return refusalText(who)
    const scopes = this.api.scopes
    const kinds: Array<[type: string, scope: string, label: string]> = [
      ['private_channel', 'groups:read', 'private channels'],
      ['im', 'im:read', 'direct messages'],
      ['mpim', 'mpim:read', 'group messages'],
    ]
    const missing = scopes === null ? [] : kinds.filter(([, scope]) => !scopes.includes(scope))
    const types = ['public_channel', ...kinds.filter((k) => !missing.includes(k)).map(([type]) => type)].join(',')
    const query = args.query?.trim().toLowerCase() ?? ''
    const lines: string[] = []
    let cursor = args.cursor
    let failure: Refusal | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const found = await this.call('conversations.list', { types, exclude_archived: true, limit: PAGE_SIZE, cursor }, channelsSchema)
      if (!found.ok) { failure = found; break }
      for (const channel of found.value.channels) {
        const person = channel.is_im && channel.user ? channel.user : null
        const label = person ? `direct message with ${this.names.get(person) ?? person}` : `#${channel.name ?? channel.id}`
        const haystack = person ? `${person} ${this.names.get(person) ?? ''}` : (channel.name ?? '')
        if (query && !haystack.toLowerCase().includes(query)) continue
        const flags = [channel.is_private && !person ? 'private' : null, channel.is_member ? 'member' : null].filter((f) => f !== null)
        lines.push(`${channel.id} ${label}${flags.length ? ` (${flags.join(', ')})` : ''}`)
      }
      cursor = found.value.response_metadata?.next_cursor || undefined
      if (!cursor) break
    }
    const out = [lines.length > 0 ? lines.join('\n') : 'No channels found.']
    if (failure) out.push(refusalText(failure))
    else if (cursor) out.push(`next_cursor: ${cursor} (more channels follow; pass it as cursor to go on)`)
    if (missing.length > 0) out.push(`Not searched: ${missing.map(([, scope, label]) => `${label} (needs the scope ${scope})`).join(', ')}. Save a token with them in Settings > Plugins > Slack to include them.`)
    return out.join('\n')
  }

  private userLine(user: SlackUser): string {
    const real = user.real_name || user.profile?.real_name || user.name || user.id
    const handle = user.profile?.display_name || user.name
    return `${user.id} ${real}${handle && handle !== real ? ` (@${handle})` : ''}${user.is_bot ? ' [bot]' : ''}${user.deleted ? ' [deactivated]' : ''}`
  }

  /** People by id, or by a part of their name, real name or display name. */
  async findUsers(args: { query: string }): Promise<string> {
    const query = args.query.trim()
    if (query === '') return 'Give a user id or part of a name.'
    if (USER_ID.test(query)) {
      const found = await this.call('users.info', { user: query }, userInfoSchema)
      if (found.ok) return this.userLine(found.value.user)
      if (found.reason !== 'not_found') return refusalText(found)
    }
    const wanted = query.toLowerCase()
    const lines: string[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const found = await this.call('users.list', { limit: PAGE_SIZE, cursor }, usersSchema)
      if (!found.ok) return lines.length > 0 ? `${lines.join('\n')}\n${refusalText(found)}` : refusalText(found)
      for (const user of found.value.members) {
        this.names.set(user.id, this.nameOfUser(user))
        const fields = [user.name, user.real_name, user.profile?.display_name, user.profile?.real_name]
        if (fields.some((field) => field?.toLowerCase().includes(wanted))) lines.push(this.userLine(user))
      }
      cursor = found.value.response_metadata?.next_cursor || undefined
      if (!cursor) break
    }
    const out = [lines.length > 0 ? lines.join('\n') : `No user matches "${query}".`]
    if (cursor) out.push(`Scanned the first ${MAX_PAGES * PAGE_SIZE} users only; the workspace has more, so this list may be incomplete. Search by user id or a longer name.`)
    return out.join('\n')
  }

  /** Posts a message as the token's owner; answers with the link and where it went, or why it did not. */
  async sendMessage(args: { channel_id: string; message: string; thread_ts?: string }): Promise<string> {
    if (!args.channel_id) return 'channel_id is missing: nothing was sent.'
    if (args.message.length === 0) return 'The message is empty: nothing was sent.'
    if (args.message.length > MAX_MESSAGE_LENGTH) return `The message is longer than ${MAX_MESSAGE_LENGTH} characters: nothing was sent.`
    if (args.thread_ts !== undefined && !THREAD_TS.test(args.thread_ts)) return 'thread_ts must look like 1764480000.000100 (the ts of the thread\'s first message): nothing was sent.'
    const who = await this.identity()
    if (!who.ok) return refusalText(who)
    const posted = await this.call('chat.postMessage', { channel: args.channel_id, markdown_text: args.message, thread_ts: args.thread_ts }, postedSchema)
    if (!posted.ok) return refusalText(posted)
    return JSON.stringify({
      message_link: permalinkOf(who.value.url, posted.value.channel, posted.value.ts, args.thread_ts),
      message_context: { message_ts: posted.value.ts, channel_id: posted.value.channel },
      sent_as: `${who.value.user} (${who.value.user_id})`,
    }, null, 2)
  }
}
