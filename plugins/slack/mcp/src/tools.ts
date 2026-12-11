import { z } from 'zod'
import { readAttachments } from './attachments'
import {
  COCKPIT_STALLED_TEXT, EMPTY_TEXT, EXPIRED_TEXT, GONE_TEXT, MAX_DOWNLOAD_BYTES, NOT_STORED_TEXT, NOT_VISIBLE_TEXT, REFUSED_TEXT, SIGN_IN_PAGE_TEXT, SLACK_STALLED_TEXT,
  downloadRefusal, looksLikeHtml, savedText, tooLargeText,
} from './download'
import type { SessionFiles, StoreResult } from './host-client'
import { decodeText, fileLine, formatMessage, mentionedUserIds, permalinkOf, utcTime, type NameOf, type SlackMessage } from './mrkdwn'
import { DownloadLate, DownloadStalled, DownloadTooLarge, refusalText, type ApiResult, type Budget, type Refusal, type SlackMethod, type SlackWebApi } from './slack-web-api'

// The shapes of the Slack answers the tools read; Slack may add fields, so reads are loose. Only
// what a send needs to name its message is strict.
const next = z.looseObject({ next_cursor: z.string().optional() }).optional()
const fileSchema = z.looseObject({
  id: z.string().optional(),
  name: z.string().optional(),
  title: z.string().optional(),
  mimetype: z.string().optional(),
  size: z.number().optional(),
  permalink: z.string().optional(),
  file_access: z.string().optional(),
})
const messageSchema = z.looseObject({
  ts: z.string(),
  user: z.string().optional(),
  bot_id: z.string().optional(),
  username: z.string().optional(),
  text: z.string().optional(),
  thread_ts: z.string().optional(),
  reply_count: z.number().optional(),
  files: z.array(fileSchema).optional(),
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
      files: z.array(fileSchema).optional(),
    })),
  }),
})
const fileInfoSchema = z.looseObject({
  file: z.looseObject({
    name: z.string().optional(),
    title: z.string().optional(),
    mimetype: z.string().optional(),
    size: z.number().optional(),
    url_private_download: z.string().optional(),
    is_external: z.boolean().optional(),
    external_type: z.string().optional(),
    mode: z.string().optional(),
    is_tombstoned: z.boolean().optional(),
    is_hidden_by_limit: z.boolean().optional(),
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
const uploadUrlSchema = z.object({ upload_url: z.string().min(1), file_id: z.string().min(1) })
const completedSchema = z.looseObject({ files: z.array(z.looseObject({ id: z.string().optional() })).optional() })
const postedSchema = z.object({ channel: z.string().min(1), ts: z.string().regex(/^\d{10}\.\d{6}$/) })

// Slack's codes for a file this user may not get, beside the ones the client already counts as not found.
const FILE_NOT_VISIBLE = new Set(['not_visible', 'access_denied'])
// What must be left of a caller assertion's life when the upload to the cockpit starts, for the request to arrive in it.
const ASSERTION_MARGIN_MS = 5_000
const THREAD_TS = /^\d{10}\.\d{6}$/
const USER_ID = /^[UW][A-Z0-9]+$/
const PAGE_SIZE = 200
const MAX_PAGES = 5
export const MAX_MESSAGE_LENGTH = 12_000
// Slack does not say when a message with files shows up in a channel; this is how long the lookup waits for it.
const LOOKUP_WAITS_MS = [0, 500, 1000, 2000, 3000]
const LOOKUP_THREAD_WINDOW_SECONDS = 300
const LOOKUP_CHANNEL_LIMIT = 20
const LOOKUP_THREAD_LIMIT = 100

type Identity = z.infer<typeof authSchema>

/** What downloads need: where files go (the cockpit), the cap, and the clock a caller assertion's life is read on. */
export interface DownloadOptions {
  files: SessionFiles
  capBytes?: number
  now?: () => number
}

/** The caller of one download: the assertion of its request and when that runs out (epoch ms). */
export interface DownloadCaller {
  assertion: string
  expiresAt: number
}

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

  constructor(
    private readonly api: SlackWebApi,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    /** What a download needs; without it nothing can be downloaded. */
    private readonly downloads: DownloadOptions | null = null,
  ) {}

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
      return [`${where} | ${author} | ${utcTime(m.ts)} | ts=${m.ts}`, m.permalink ?? '', decodeText(m.text ?? '', nameOf), ...(m.files ?? []).map(fileLine)].filter((line) => line !== '').join('\n')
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

  /**
   * Downloads one file into the calling session's files folder: files.info first, then the bytes from Slack, streamed
   * on to the cockpit with the caller assertion of this call as they come. The cockpit stores them for that caller;
   * this process cannot choose where they go. Every step before the upload must leave it starting while the assertion
   * still holds; a step that would not is not begun. Nothing is kept when the bytes pass the cap, turn out to be a
   * sign-in page, Slack or the cockpit stall, or the cockpit refuses; the download from Slack stops then too.
   */
  async downloadFile(args: { file_id: string }, caller: DownloadCaller): Promise<string> {
    if (!this.downloads) return NOT_STORED_TEXT
    const { files, capBytes = MAX_DOWNLOAD_BYTES, now = Date.now } = this.downloads
    const budget: Budget = { remainingMs: () => caller.expiresAt - ASSERTION_MARGIN_MS - now() }
    if (budget.remainingMs() <= 0) return EXPIRED_TEXT
    const found = await this.api.call('files.info', { file: args.file_id }, fileInfoSchema, budget)
    if (!found.ok) {
      // A call the budget cut short says nothing about the file.
      if (found.reason === 'unreachable' && budget.remainingMs() <= 0) return EXPIRED_TEXT
      if (found.reason === 'not_found' || (found.reason === 'refused' && FILE_NOT_VISIBLE.has(found.error))) return NOT_VISIBLE_TEXT
      return refusalText(found)
    }
    const file = found.value.file
    const refusal = downloadRefusal(file, capBytes)
    const address = file.url_private_download
    if (refusal !== null || !address) return refusal ?? GONE_TEXT
    if (budget.remainingMs() <= 0) return EXPIRED_TEXT
    const got = await this.api.download(address, capBytes, budget.remainingMs())
    if (budget.remainingMs() <= 0) {
      if (got.ok) await got.body.cancel().catch(() => undefined)
      return EXPIRED_TEXT
    }
    if (!got.ok) {
      if (got.reason === 'redirected') return SIGN_IN_PAGE_TEXT
      if (got.reason === 'denied') return NOT_VISIBLE_TEXT
      if (got.reason === 'timeout') return SLACK_STALLED_TEXT
      if (got.reason === 'late') return EXPIRED_TEXT
      return refusalText({ ok: false, reason: got.reason === 'foreign' ? 'bad_answer' : 'unreachable' })
    }
    const reader = got.body.getReader()
    const slackFailed = (err: unknown) => {
      if (err instanceof DownloadTooLarge) return tooLargeText(err.bytes)
      if (err instanceof DownloadStalled) return SLACK_STALLED_TEXT
      if (err instanceof DownloadLate) return EXPIRED_TEXT
      return `${refusalText({ ok: false, reason: 'unreachable' })} Nothing was saved.`
    }
    let first: Awaited<ReturnType<typeof reader.read>>
    try {
      first = await reader.read()
    } catch (err) {
      return err instanceof DownloadTooLarge || err instanceof DownloadStalled || err instanceof DownloadLate ? slackFailed(err) : refusalText({ ok: false, reason: 'unreachable' })
    }
    const stopSlack = () => reader.cancel().catch(() => undefined)
    if (budget.remainingMs() <= 0) {
      await stopSlack()
      return EXPIRED_TEXT
    }
    if (first.done) return EMPTY_TEXT
    if (looksLikeHtml(got.contentType, first.value, file.mimetype)) {
      await stopSlack()
      return SIGN_IN_PAGE_TEXT
    }
    // How the stream from Slack went while the cockpit read it.
    const firstChunk = first.value
    const transfer: { bytes: number; failed: unknown; cancelled: boolean } = { bytes: 0, failed: null, cancelled: false }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        transfer.bytes += firstChunk.byteLength
        controller.enqueue(firstChunk)
      },
      async pull(controller) {
        let chunk: Awaited<ReturnType<typeof reader.read>>
        try {
          chunk = await reader.read()
        } catch (err) {
          if (transfer.cancelled) return
          transfer.failed = err
          return controller.error(err)
        }
        // A read the cockpit's side cancelled meanwhile ends as done: nothing more goes into the stream then.
        if (transfer.cancelled) return
        if (chunk.done) return controller.close()
        transfer.bytes += chunk.value.byteLength
        controller.enqueue(chunk.value)
      },
      cancel: (reason) => {
        transfer.cancelled = true
        return reader.cancel(reason)
      },
    })
    const stored = await files.save(file.name?.trim() || file.title?.trim() || args.file_id, body, caller.assertion)
    await stopSlack()
    if (transfer.failed !== null) return slackFailed(transfer.failed)
    return stored.ok ? savedText(stored.name, file.mimetype || got.contentType || 'unknown type', stored.size, stored.path) : this.notStored(stored, file.size ?? transfer.bytes)
  }

  /** What a refusal or a failure of the cockpit tells the agent: a retry only where one can help. */
  private notStored(result: Exclude<StoreResult, { ok: true }>, bytes: number): string {
    if (result.status === null) return result.reason === 'timeout' ? COCKPIT_STALLED_TEXT : NOT_STORED_TEXT
    if (result.status === 413) return tooLargeText(bytes)
    if (result.status === 400 && result.code === 'EMPTY_FILE') return EMPTY_TEXT
    // A 2xx without a readable answer, another bad request (the upload broke off) or a failure of the cockpit.
    if (result.status < 300 || result.status === 400 || result.status >= 500) return NOT_STORED_TEXT
    return REFUSED_TEXT
  }

  /** Posts a message as the token's owner, with files when asked; answers with the link and where it went, or why it did not. */
  async sendMessage(args: { channel_id: string; message: string; thread_ts?: string; file_paths?: string[] }): Promise<string> {
    if (!args.channel_id) return 'channel_id is missing: nothing was sent.'
    if (args.message.length === 0) return 'The message is empty: nothing was sent.'
    if (args.message.length > MAX_MESSAGE_LENGTH) return `The message is longer than ${MAX_MESSAGE_LENGTH} characters: nothing was sent.`
    if (args.thread_ts !== undefined && !THREAD_TS.test(args.thread_ts)) return 'thread_ts must look like 1764480000.000100 (the ts of the thread\'s first message): nothing was sent.'
    if (args.file_paths !== undefined) return this.sendWithFiles({ ...args, file_paths: args.file_paths })
    const who = await this.identity()
    if (!who.ok) return refusalText(who)
    const posted = await this.call('chat.postMessage', { channel: args.channel_id, markdown_text: args.message, thread_ts: args.thread_ts }, postedSchema)
    if (!posted.ok) return refusalText(posted)
    return this.sentAnswer(who.value, posted.value.channel, posted.value.ts, args.thread_ts)
  }

  private sentAnswer(who: Identity, channel: string, ts: string, threadTs: string | undefined): string {
    return JSON.stringify({
      message_link: permalinkOf(who.url, channel, ts, threadTs),
      message_context: { message_ts: ts, channel_id: channel },
      sent_as: `${who.user} (${who.user_id})`,
    }, null, 2)
  }

  /**
   * One message with files. The paths are checked and each file is uploaded before anything is visible in
   * Slack, so a failure up to there leaves nothing and is safe to repeat. The message itself is made by one
   * completeUploadExternal, which is never repeated once it was tried.
   */
  private async sendWithFiles(args: { channel_id: string; message: string; thread_ts?: string; file_paths: string[] }): Promise<string> {
    const attachments = await readAttachments(args.file_paths)
    if (!attachments.ok) return attachments.text
    try {
      const who = await this.identity()
      if (!who.ok) return refusalText(who)
      const uploaded: Array<{ id: string; title: string }> = []
      for (const file of attachments.files) {
        const read = await file.read()
        if (!read.ok) return read.text
        const bytes = read.bytes
        const address = await this.call('files.getUploadURLExternal', { filename: file.name, length: bytes.length }, uploadUrlSchema)
        if (!address.ok) return `${refusalText(address)} Nothing was sent.`
        const stored = await this.api.upload(address.value.upload_url, bytes)
        if (!stored.ok) return `The file "${file.name}" could not be uploaded to Slack: nothing was sent, safe to call again.`
        uploaded.push({ id: address.value.file_id, title: file.name })
      }
      const done = await this.call('files.completeUploadExternal', {
        files: JSON.stringify(uploaded),
        channel_id: args.channel_id,
        thread_ts: args.thread_ts,
        blocks: JSON.stringify([{ type: 'markdown', text: args.message }]),
      }, completedSchema)
      if (!done.ok) return refusalText(done)
      const ts = await this.findPosted(args.channel_id, args.thread_ts, new Set(uploaded.map((file) => file.id)))
      if (ts === null) return `The files were posted to ${args.channel_id} as ${who.value.user} (${who.value.user_id}), but Slack has not shown the message yet, so its link is not known. Do not send again: read the channel or thread to find it. Answers in its thread will not wake this task.`
      return this.sentAnswer(who.value, args.channel_id, ts, args.thread_ts)
    } finally {
      await attachments.close()
    }
  }

  /**
   * The ts of the message that carries these files. Slack's answer to the upload names no message, so the
   * channel (or the thread) is read until a message with one of the files shows up; null when it does not
   * or the lookup is refused.
   */
  private async findPosted(channel: string, threadTs: string | undefined, fileIds: ReadonlySet<string>): Promise<string | null> {
    for (const wait of LOOKUP_WAITS_MS) {
      if (wait > 0) await this.sleep(wait)
      const found = threadTs === undefined
        ? await this.call('conversations.history', { channel, limit: LOOKUP_CHANNEL_LIMIT }, messagesSchema)
        : await this.call('conversations.replies', { channel, ts: threadTs, oldest: `${Math.floor(Date.now() / 1000) - LOOKUP_THREAD_WINDOW_SECONDS}.000000`, limit: LOOKUP_THREAD_LIMIT }, messagesSchema)
      if (!found.ok) return null
      const ours = found.value.messages.find((m) => THREAD_TS.test(m.ts) && m.files?.some((file) => file.id !== undefined && fileIds.has(file.id)))
      if (ours) return ours.ts
    }
    return null
  }
}
