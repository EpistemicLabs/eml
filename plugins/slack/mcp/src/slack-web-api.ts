import { z } from 'zod'

/** The Web API methods the tools use: nothing else can be called through this client. */
export type SlackMethod =
  | 'auth.test'
  | 'conversations.history'
  | 'conversations.replies'
  | 'conversations.list'
  | 'search.messages'
  | 'users.info'
  | 'users.list'
  | 'chat.postMessage'
  | 'files.getUploadURLExternal'
  | 'files.completeUploadExternal'
  | 'files.info'

/**
 * Why Slack gave no answer the tools can use. `unclear` is only for a send: the message may or may not
 * have gone out. Nothing here carries Slack's body or the token, only fixed words and Slack's own error code.
 */
export type Refusal =
  | { ok: false; reason: 'access_revoked' | 'not_in_channel' | 'not_found' | 'unreachable' | 'unclear' | 'bad_answer' }
  | { ok: false; reason: 'missing_scope'; scope: string | null }
  | { ok: false; reason: 'rate_limited'; seconds: number | null }
  | { ok: false; reason: 'refused'; error: string }

export type ApiResult<T> = { ok: true; value: T } | Refusal

/** What a refusal tells the person (through the agent), and what they can do about it. */
export function refusalText(refusal: Refusal): string {
  switch (refusal.reason) {
    case 'access_revoked': return 'Slack no longer accepts the saved token (it was revoked or has expired). Ask your user to save a new token in Settings > Plugins > Slack. Nothing was done.'
    case 'missing_scope': return `The saved Slack token lacks the permission ${refusal.scope ? `"${refusal.scope}"` : 'this needs'}. Ask your user to add it to their Slack app, reinstall the app and save the new token in Settings > Plugins > Slack.`
    case 'not_in_channel': return 'Your user is not a member of this channel, so Slack does not allow it. Your user must join the channel first.'
    case 'not_found': return 'Slack does not know this channel, thread, message or user, or it is archived. Check the id.'
    case 'rate_limited': return `Slack is limiting requests. Try again ${refusal.seconds === null ? 'in a while' : `in ${refusal.seconds} seconds`}.`
    case 'unreachable': return 'Slack cannot be reached right now; try again in a moment.'
    case 'unclear': return 'Slack gave no clear answer, so the message may have been posted: read the channel or thread before sending again.'
    case 'bad_answer': return 'Slack answered in a form this tool does not know. Retrying once may help.'
    case 'refused': return `Slack refused: ${refusal.error}. Do not retry: this will not change.`
  }
}

const REVOKED = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired'])
const NOT_FOUND = new Set(['channel_not_found', 'thread_not_found', 'message_not_found', 'user_not_found', 'users_not_found', 'is_archived', 'file_not_found', 'file_deleted'])
const SLACK_DOWN = new Set(['internal_error', 'fatal_error', 'service_unavailable', 'request_timeout'])
/** The methods that post something: their outcome can be unclear, and they are never sent again. */
const SENDS = new Set<SlackMethod>(['chat.postMessage', 'files.completeUploadExternal'])
const MAX_WAIT_SECONDS = 10
const MAX_RETRIES = 2
const SLACK_HOST_SUFFIX = '.slack.com'

/** Whether this address may be sent bytes or the token: an https Slack host, or the address of the API itself (a fake in tests). */
export function isSlackAddress(address: string, base: string): boolean {
  try {
    const url = new URL(address)
    if (url.protocol === 'https:' && url.hostname.toLowerCase().endsWith(SLACK_HOST_SUFFIX)) return true
    return url.origin === new URL(base).origin
  } catch {
    return false
  }
}

/** The seconds a Retry-After header asks for; null when it is absent, empty or not a number. */
const secondsIn = (header: string | null): number | null => {
  if (header === null || header.trim() === '') return null
  const seconds = Number(header)
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null
}

const envelope = z.looseObject({ ok: z.boolean(), error: z.string().optional(), needed: z.string().optional() })

type Params = Record<string, string | number | boolean | undefined>

/** A download's bytes passed the cap: the stream ends with this error. `bytes` is how many had come by then. */
export class DownloadTooLarge extends Error {
  constructor(readonly bytes: number) {
    super('The file is larger than the cap')
  }
}

/** The first bytes of a download did not come within the time the caller gave, shorter than the idle time. */
export class DownloadLate extends Error {
  constructor() {
    super('The first bytes did not come in time')
  }
}

/** Slack sent nothing for the idle time in the middle of a download: the stream ends with this error. */
export class DownloadStalled extends Error {
  constructor() {
    super('Slack sent nothing for too long')
  }
}

/**
 * A file's bytes as Slack sends them, or why not: `foreign` an address that is no Slack host (no request was made),
 * `redirected` Slack pointed elsewhere (not followed: a valid download answers 200), `denied` Slack refused it
 * (401, 403, 404), `timeout` no answer within the idle time, `late` none within the shorter time the caller gave,
 * `unreachable` anything else.
 */
export type Download =
  | { ok: true; contentType: string | null; body: ReadableStream<Uint8Array> }
  | { ok: false; reason: 'foreign' | 'redirected' | 'denied' | 'timeout' | 'late' | 'unreachable' }

/** How much time a caller has left for a call: rate-limit waits and requests that would outlast it are not started. */
export interface Budget {
  remainingMs(): number
}

/**
 * Slack's Web API on a user token. The token goes in the Authorization header and nowhere else. Every
 * answer is checked against the schema the caller names; what can go wrong comes back as a refusal, not
 * an exception. A rate limit is waited out when Slack asks for ten seconds or less (twice at most);
 * a message that may have gone out is never sent again.
 */
export class SlackWebApi {
  private lastScopes: string[] | null = null

  constructor(
    private readonly token: string,
    private readonly base = 'https://slack.com/api',
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    private readonly timeoutMs = 15_000,
    private readonly uploadTimeoutMs = 120_000,
    /** How long a download may go without a byte from Slack. */
    private readonly downloadIdleMs = 30_000,
  ) {}

  /** The scopes of the token, from the header of Slack's last answer; null while none has said. */
  get scopes(): string[] | null {
    return this.lastScopes
  }

  /** One method; with a budget, no request and no rate-limit wait is started that would outlast it. */
  async call<T>(method: SlackMethod, params: Params, schema: z.ZodType<T>, budget?: Budget): Promise<ApiResult<T>> {
    const sending = SENDS.has(method)
    const unsure: Refusal = sending ? { ok: false, reason: 'unclear' } : { ok: false, reason: 'unreachable' }
    for (let attempt = 0; ; attempt++) {
      const left = budget ? budget.remainingMs() : this.timeoutMs
      if (left <= 0) return { ok: false, reason: 'unreachable' }
      const reply = await this.post(method, params, Math.min(this.timeoutMs, left))
      if (reply === null) return unsure
      if (reply.status === 429) {
        const seconds = secondsIn(reply.retryAfter) ?? 30
        const outlasts = budget !== undefined && seconds * 1000 >= budget.remainingMs()
        if (seconds > MAX_WAIT_SECONDS || attempt >= MAX_RETRIES || outlasts) return { ok: false, reason: 'rate_limited', seconds }
        await this.sleep(seconds * 1000)
        continue
      }
      if (reply.status >= 500) return unsure
      let json: unknown
      try {
        json = JSON.parse(reply.text)
      } catch {
        return sending ? unsure : { ok: false, reason: 'bad_answer' }
      }
      const head = envelope.safeParse(json)
      if (!head.success) return sending ? unsure : { ok: false, reason: 'bad_answer' }
      if (!head.data.ok) return this.refusalFor(head.data.error ?? '', head.data.needed, reply.retryAfter, sending)
      const parsed = schema.safeParse(json)
      if (parsed.success) return { ok: true, value: parsed.data }
      return sending ? unsure : { ok: false, reason: 'bad_answer' }
    }
  }

  /**
   * Sends the bytes of a file to the address Slack gave for it. This request never carries the token: it has
   * its own headers, and only a Slack address (or the API's own, for a fake) is accepted. A failure is a
   * refusal; nothing has been posted at this point, so the caller may try again.
   */
  async upload(address: string, bytes: Buffer): Promise<{ ok: true } | Refusal> {
    if (!isSlackAddress(address, this.base)) return { ok: false, reason: 'bad_answer' }
    try {
      const response = await fetch(address, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: bytes,
        redirect: 'error',
        signal: AbortSignal.timeout(this.uploadTimeoutMs),
      })
      await response.arrayBuffer()
      return response.status === 200 ? { ok: true } : { ok: false, reason: 'unreachable' }
    } catch {
      return { ok: false, reason: 'unreachable' }
    }
  }

  /**
   * Gets the bytes of a file from the address Slack gave for it, as a stream that ends with DownloadTooLarge once more
   * than `capBytes` came, with DownloadStalled when Slack sends nothing for the idle time while it is waited for, and
   * with DownloadLate when the first bytes do not come within `startWithinMs` where that is shorter.
   * Only a Slack address (or the API's own, for a fake) is asked, and only it gets the token; a redirect is never
   * followed, so the token and the request never reach another host. The answer and the first bytes are waited for
   * no longer than `startWithinMs`. Cancelling the stream closes the connection to Slack.
   */
  async download(address: string, capBytes: number, startWithinMs: number = this.downloadIdleMs): Promise<Download> {
    if (!isSlackAddress(address, this.base)) return { ok: false, reason: 'foreign' }
    const started = Date.now()
    const controller = new AbortController()
    let timer: NodeJS.Timeout | undefined
    const wait = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), Math.max(0, ms)) }
    const rest = () => clearTimeout(timer)
    // Whether the wait running now is the caller's shorter limit, not the idle time.
    let limited = startWithinMs < this.downloadIdleMs
    wait(Math.min(this.downloadIdleMs, startWithinMs))
    let response: Response
    try {
      response = await fetch(address, { method: 'GET', headers: { authorization: `Bearer ${this.token}` }, redirect: 'manual', signal: controller.signal })
    } catch {
      rest()
      return { ok: false, reason: controller.signal.aborted ? (limited ? 'late' : 'timeout') : 'unreachable' }
    }
    rest()
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel().catch(() => undefined)
      if (response.status >= 300 && response.status < 400) return { ok: false, reason: 'redirected' }
      if (response.status === 401 || response.status === 403 || response.status === 404) return { ok: false, reason: 'denied' }
      return { ok: false, reason: 'unreachable' }
    }
    const source = response.body.getReader()
    const idle = this.downloadIdleMs
    let count = 0
    let first = true
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      async pull(stream) {
        // The idle time runs only while Slack is waited for, not while the reader of this stream is slow.
        const left = startWithinMs - (Date.now() - started)
        limited = first && left < idle
        wait(limited ? left : idle)
        first = false
        let chunk: Awaited<ReturnType<typeof source.read>>
        try {
          chunk = await source.read()
        } catch (err) {
          rest()
          if (!cancelled) stream.error(controller.signal.aborted ? (limited ? new DownloadLate() : new DownloadStalled()) : err)
          return
        }
        rest()
        if (cancelled) return
        if (chunk.done) return stream.close()
        count += chunk.value.byteLength
        if (count > capBytes) {
          stream.error(new DownloadTooLarge(count))
          controller.abort()
          return
        }
        stream.enqueue(chunk.value)
      },
      cancel(reason) {
        cancelled = true
        rest()
        controller.abort()
        return source.cancel(reason).catch(() => undefined)
      },
    })
    return { ok: true, contentType: response.headers.get('content-type'), body }
  }

  /** One request; null when Slack could not be reached or took too long. */
  private async post(method: SlackMethod, params: Params, timeoutMs: number): Promise<{ status: number; text: string; retryAfter: string | null } | null> {
    const body = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) if (value !== undefined) body.set(key, String(value))
    try {
      const response = await fetch(`${this.base}/${method}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      })
      const header = response.headers.get('x-oauth-scopes')
      if (header !== null) this.lastScopes = header.split(',').map((scope) => scope.trim()).filter(Boolean)
      return { status: response.status, text: await response.text(), retryAfter: response.headers.get('retry-after') }
    } catch {
      return null
    }
  }

  private refusalFor(error: string, needed: string | undefined, retryAfter: string | null, sending: boolean): Refusal {
    if (REVOKED.has(error)) return { ok: false, reason: 'access_revoked' }
    if (error === 'missing_scope') return { ok: false, reason: 'missing_scope', scope: needed !== undefined && /^[a-z:._,-]+$/.test(needed) ? needed : null }
    if (error === 'not_in_channel') return { ok: false, reason: 'not_in_channel' }
    if (NOT_FOUND.has(error)) return { ok: false, reason: 'not_found' }
    if (error === 'ratelimited') {
      return { ok: false, reason: 'rate_limited', seconds: secondsIn(retryAfter) }
    }
    if (SLACK_DOWN.has(error)) return sending ? { ok: false, reason: 'unclear' } : { ok: false, reason: 'unreachable' }
    return { ok: false, reason: 'refused', error: /^[a-z_]+$/.test(error) ? error : 'unknown_error' }
  }
}
