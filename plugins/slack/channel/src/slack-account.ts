import { readFileSync } from 'fs'
import { z } from 'zod'
import type { ChannelUnavailable, ThreadAccount, ThreadListener, ThreadMessage, ThreadRead, ThreadRef } from '@engramprotocol/channel-bridge-sdk'
import { SlackApi, unavailable } from './slack-api'
import { isAnswer, senderKind, slackMessageSchema, slackUserSchema, textOf } from './slack-mapping'
import type { SlackMessage } from './slack-mapping'

const tokensSchema = z.object({ userToken: z.string().startsWith('xoxp-'), appToken: z.string().startsWith('xapp-') })
const selfSchema = z.looseObject({ user_id: z.string(), team_id: z.string() })
const userAnswerSchema = z.looseObject({ user: slackUserSchema })
const connectionSchema = z.looseObject({ url: z.string().url() })
const repliesSchema = z.looseObject({ messages: z.array(slackMessageSchema), response_metadata: z.looseObject({ next_cursor: z.string().default('') }).optional() })
const envelopeSchema = z.looseObject({
  type: z.string(),
  envelope_id: z.string().optional(),
  payload: z.looseObject({ event: z.looseObject({ type: z.string(), channel: z.string().optional() }).optional() }).optional(),
})

const FIRST_RECONNECT_MS = 1_000
const MAX_RECONNECT_MS = 60_000
/** A sender's role can change; it is asked for again after this time. */
const SENDER_MEMORY_MS = 60 * 60_000

export interface SlackAccountOptions {
  accountId: string
  spaces: readonly string[]
  /** An owner-only file with the user token and the app token; only read. */
  tokensFile: string
  apiBase?: string
  reconnectMs?: number
}

type Sender = ThreadMessage['sender']

/** A Slack workspace as one user sees it: answers are pushed over Socket Mode, missed ones are read per thread. */
export class SlackAccount implements ThreadAccount {
  readonly accountId: string
  readonly spaces: readonly string[]
  private readonly api: SlackApi
  private readonly senders = new Map<string, { sender: Sender; until: number }>()
  private self: { userId: string; teamId: string } | null = null

  constructor(private readonly options: SlackAccountOptions) {
    this.accountId = options.accountId
    this.spaces = options.spaces
    this.api = new SlackApi(options.apiBase ?? 'https://slack.com/api')
  }

  listen(listener: ThreadListener): { stop(): void } {
    const first = this.options.reconnectMs ?? FIRST_RECONNECT_MS
    let stopped = false
    let socket: WebSocket | null = null
    let timer: NodeJS.Timeout | null = null
    let wait = first
    const again = () => {
      if (stopped) return
      timer = setTimeout(() => void connect(), wait)
      wait = Math.min(wait * 2, MAX_RECONNECT_MS)
    }
    const connect = async (): Promise<void> => {
      const tokens = this.tokens()
      const opened = tokens ? await this.api.call('apps.connections.open', tokens.appToken) : unavailable('access_revoked')
      const connection = opened.kind === 'ok' ? connectionSchema.safeParse(opened.body) : null
      if (stopped) return
      if (!connection?.success) return again()
      const ws = new WebSocket(connection.data.url)
      socket = ws
      // Pushed messages wait until what was missed is fetched: one that went first would hide an older one from the fetch.
      let ready: Promise<void> | null = null
      ws.onmessage = ({ data }) => {
        const parsed = parseEnvelope(data)
        if (!parsed) return
        if (parsed.type === 'hello') {
          // A connection that cannot be caught up counts as a failed one, so the next waits longer.
          ready = listener.onConnected().then(() => { wait = first })
          ready.catch(() => ws.close())
        } else if (parsed.type === 'disconnect') ws.close()
        else if (parsed.envelope_id !== undefined) {
          const envelopeId = parsed.envelope_id
          // Without an acknowledgement Slack sends the message again, so one that could not be stored is not lost.
          Promise.resolve(ready)
            .then(() => this.handle(parsed.payload?.event, listener))
            .then(() => ws.send(JSON.stringify({ envelope_id: envelopeId })))
            .catch(() => undefined)
        }
      }
      ws.onclose = again
    }
    void connect()
    return {
      stop: () => {
        stopped = true
        if (timer) clearTimeout(timer)
        socket?.close()
      },
    }
  }

  async readThread(thread: ThreadRef, after: string): Promise<ThreadRead> {
    const tokens = this.tokens()
    if (!tokens) return unavailable('access_revoked')
    const messages: ThreadMessage[] = []
    let cursor = ''
    do {
      const answer = await this.api.call('conversations.replies', tokens.userToken, { channel: thread.channelId, ts: thread.threadTs, oldest: after, limit: '200', ...(cursor ? { cursor } : {}) })
      if (answer.kind === 'unavailable') return answer
      const page = repliesSchema.safeParse(answer.body)
      if (!page.success) return unavailable('bad_answer')
      for (const message of page.data.messages) {
        // Slack returns the thread's first message with every page, also when it is older than what was asked for.
        if (message.ts <= after || !isAnswer(message)) continue
        const sender = await this.sender(message, tokens.userToken)
        if ('reason' in sender) return sender
        messages.push({ thread, ts: message.ts, sender, text: textOf(message) })
      }
      cursor = page.data.response_metadata?.next_cursor ?? ''
    } while (cursor !== '')
    return { kind: 'read', messages: messages.sort((a, b) => (a.ts < b.ts ? -1 : 1)) }
  }

  /** Throws when the sender cannot be looked up now, so the message is not acknowledged. */
  private async handle(event: unknown, listener: ThreadListener): Promise<void> {
    const channel = z.looseObject({ type: z.literal('message'), channel: z.string() }).safeParse(event)
    const message = slackMessageSchema.safeParse(event)
    if (!channel.success || !message.success || !isAnswer(message.data)) return
    const tokens = this.tokens()
    if (!tokens) throw new Error('no tokens')
    const sender = await this.sender(message.data, tokens.userToken)
    if ('reason' in sender) throw new Error(sender.reason)
    await listener.onMessage({ thread: { channelId: channel.data.channel, threadTs: message.data.thread_ts }, ts: message.data.ts, sender, text: textOf(message.data) })
  }

  private async sender(message: SlackMessage, token: string): Promise<Sender | ChannelUnavailable> {
    if (message.user === undefined) return message.bot_id !== undefined ? { kind: 'bot', name: 'a bot' } : { kind: 'unknown', name: 'unknown' }
    const known = this.senders.get(message.user)
    if (known && known.until > Date.now()) return known.sender
    if (!this.self) {
      const answer = await this.api.call('auth.test', token)
      if (answer.kind === 'unavailable') return answer
      const self = selfSchema.safeParse(answer.body)
      if (!self.success) return unavailable('bad_answer')
      this.self = { userId: self.data.user_id, teamId: self.data.team_id }
    }
    const answer = await this.api.call('users.info', token, { user: message.user })
    if (answer.kind === 'unavailable') return answer
    const found = userAnswerSchema.safeParse(answer.body)
    if (!found.success) return unavailable('bad_answer')
    const { user } = found.data
    const sender: Sender = { kind: senderKind(user, this.self), name: user.profile?.real_name || user.name || 'unknown' }
    this.senders.set(message.user, { sender, until: Date.now() + SENDER_MEMORY_MS })
    return sender
  }

  private tokens(): z.infer<typeof tokensSchema> | null {
    try {
      const read = tokensSchema.safeParse(JSON.parse(readFileSync(this.options.tokensFile, 'utf8')))
      return read.success ? read.data : null
    } catch {
      return null
    }
  }
}

function parseEnvelope(data: unknown): z.infer<typeof envelopeSchema> | null {
  try {
    const parsed = envelopeSchema.safeParse(JSON.parse(String(data)))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
