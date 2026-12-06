import { z } from 'zod'
import type { ChannelUnavailable, ThreadAccount, ThreadListener, ThreadMessage, ThreadRead, ThreadRef } from '@engramprotocol/channel-bridge-sdk'
import { SlackApi, unavailable } from './slack-api'
import { isAnswer, senderKind, slackMessageSchema, slackUserSchema, textOf } from './slack-mapping'
import type { SlackMessage } from './slack-mapping'

const selfSchema = z.looseObject({ user_id: z.string(), team_id: z.string() })
const userAnswerSchema = z.looseObject({ user: slackUserSchema })
const connectionSchema = z.looseObject({ url: z.string().url() })
const repliesSchema = z.looseObject({ messages: z.array(z.unknown()), response_metadata: z.looseObject({ next_cursor: z.string().default('') }).optional() })
const envelopeSchema = z.looseObject({
  type: z.string(),
  envelope_id: z.string().optional(),
  payload: z.looseObject({ event: z.looseObject({ type: z.string(), channel: z.string().optional() }).optional() }).optional(),
})

/** A connection that says nothing after opening counts as broken. */
const HELLO_MS = 30_000
/** A connection is replaced after this time: a broken one can look open, and only a new one catches up. */
const RENEW_MS = 60 * 60_000
const FIRST_RECONNECT_MS = 1_000
const MAX_RECONNECT_MS = 60_000
/** A sender's role can change; it is asked for again after this time. */
const SENDER_MEMORY_MS = 60 * 60_000

export interface SlackAccountOptions {
  accountId: string
  spaces: readonly string[]
  /** Reads messages as the user who installed the app. */
  userToken: string
  /** Opens the connection, and can do nothing else. */
  appToken: string
  apiBase?: string
  reconnectMs?: number
  helloMs?: number
  renewMs?: number
  senderMemoryMs?: number
  sleep?: (ms: number) => Promise<void>
}

type Sender = ThreadMessage['sender']

/** A Slack workspace as one user sees it: answers are pushed over Socket Mode, missed ones are read per thread. */
export class SlackAccount implements ThreadAccount {
  readonly channel = 'slack'
  readonly accountId: string
  readonly spaces: readonly string[]
  private readonly api: SlackApi
  private readonly senders = new Map<string, { sender: Sender; until: number }>()
  private self: { userId: string; teamId: string } | null = null

  constructor(private readonly options: SlackAccountOptions) {
    this.accountId = options.accountId
    this.spaces = options.spaces
    this.api = new SlackApi(options.apiBase ?? 'https://slack.com/api', options.sleep)
  }

  listen(listener: ThreadListener): { stop(): void } {
    const first = this.options.reconnectMs ?? FIRST_RECONNECT_MS
    let stopped = false
    let socket: WebSocket | null = null
    let timer: NodeJS.Timeout | null = null
    let wait = first
    const again = () => {
      if (stopped) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void connect(), wait)
      wait = Math.min(wait * 2, MAX_RECONNECT_MS)
    }
    const connect = async (): Promise<void> => {
      const opened = await this.api.call('apps.connections.open', this.options.appToken)
      const connection = opened.kind === 'ok' ? connectionSchema.safeParse(opened.body) : null
      if (stopped) return
      if (!connection?.success) return again()
      const ws = new WebSocket(connection.data.url)
      socket = ws
      // A failed handshake brings only an error, and a close on a dead line takes minutes: whichever comes first ends it, once.
      let over = false
      const end = () => {
        if (over) return
        over = true
        clearTimeout(guard)
        ws.close()
        again()
      }
      let guard = setTimeout(end, this.options.helloMs ?? HELLO_MS)
      // Pushed messages wait until what was missed is fetched, and go one after the other: a later one that is stored first would hide an earlier one from the next catch-up.
      let queue: Promise<void> = Promise.resolve()
      ws.onmessage = ({ data }) => {
        const parsed = parseEnvelope(data)
        if (!parsed || over) return
        if (parsed.type === 'hello') {
          clearTimeout(guard)
          guard = setTimeout(end, this.options.renewMs ?? RENEW_MS)
          // A connection that cannot be caught up counts as a failed one, so the next waits longer.
          queue = listener.onConnected().then(() => { wait = first })
          queue.catch(end)
        } else if (parsed.type === 'disconnect') end()
        else if (parsed.envelope_id !== undefined) {
          const envelopeId = parsed.envelope_id
          // One that could not be stored is not acknowledged and ends the connection: the next one's catch-up brings it.
          queue = queue.then(() => this.handle(parsed.payload?.event, listener)).then(() => ws.send(JSON.stringify({ envelope_id: envelopeId })))
          queue.catch(end)
        }
      }
      ws.onerror = end
      ws.onclose = end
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
    const messages: ThreadMessage[] = []
    let cursor = ''
    do {
      const answer = await this.api.call('conversations.replies', this.options.userToken, { channel: thread.channelId, ts: thread.threadTs, oldest: after, limit: '200', ...(cursor ? { cursor } : {}) })
      if (answer.kind === 'missing') return { kind: 'gone' }
      if (answer.kind === 'unavailable') return answer
      const page = repliesSchema.safeParse(answer.body)
      if (!page.success) return unavailable('bad_answer')
      for (const raw of page.data.messages) {
        // One message of a shape that cannot be read hides no other.
        const parsed = slackMessageSchema.safeParse(raw)
        if (!parsed.success) continue
        const message = parsed.data
        // Slack returns the thread's first message with every page, also when it is older than what was asked for.
        if (message.ts <= after || !isAnswer(message)) continue
        const sender = await this.sender(message)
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
    const thread = { channelId: channel.data.channel, threadTs: message.data.thread_ts }
    if (!(await listener.wants(thread))) return
    const sender = await this.sender(message.data)
    if ('reason' in sender) throw new Error(sender.reason)
    await listener.onMessage({ thread, ts: message.data.ts, sender, text: textOf(message.data) })
  }

  private async sender(message: SlackMessage): Promise<Sender | ChannelUnavailable> {
    if (message.user === undefined) return message.bot_id !== undefined ? { kind: 'bot', name: 'a bot' } : { kind: 'unknown', name: 'unknown' }
    const known = this.senders.get(message.user)
    if (known && known.until > Date.now()) return known.sender
    if (!this.self) {
      const answer = await this.api.call('auth.test', this.options.userToken)
      if (answer.kind === 'unavailable') return answer
      if (answer.kind === 'missing') return unavailable('bad_answer')
      const self = selfSchema.safeParse(answer.body)
      if (!self.success) return unavailable('bad_answer')
      this.self = { userId: self.data.user_id, teamId: self.data.team_id }
    }
    const answer = await this.api.call('users.info', this.options.userToken, { user: message.user })
    if (answer.kind === 'unavailable') return answer
    if (answer.kind === 'missing') return this.remember(message.user, { kind: 'unknown', name: 'unknown' })
    const found = userAnswerSchema.safeParse(answer.body)
    if (!found.success) return unavailable('bad_answer')
    const { user } = found.data
    return this.remember(message.user, { kind: senderKind(user, this.self), name: user.profile?.real_name || user.name || 'unknown' })
  }

  private remember(userId: string, sender: Sender): Sender {
    this.senders.set(userId, { sender, until: Date.now() + (this.options.senderMemoryMs ?? SENDER_MEMORY_MS) })
    return sender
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
