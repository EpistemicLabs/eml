import { z } from 'zod'
import type { ChannelUnavailable } from '@engramprotocol/channel-bridge-sdk'

const TIMEOUT_MS = 10_000
const answerSchema = z.looseObject({ ok: z.boolean(), error: z.string().optional() })
const ACCESS_ERRORS: ReadonlySet<string> = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'missing_scope'])

const MISSING_ERRORS: ReadonlySet<string> = new Set(['channel_not_found', 'thread_not_found', 'message_not_found', 'not_in_channel', 'is_archived', 'user_not_found', 'user_not_visible', 'users_not_found'])
/** Slack's own trouble, which passes. */
const PASSING_ERRORS: ReadonlySet<string> = new Set(['internal_error', 'fatal_error', 'service_unavailable', 'request_timeout', 'team_added_to_org'])
const MAX_WAITS = 3
const MAX_WAIT_MS = 60_000

/** The read methods the account calls; it has no way to call any other. */
export type SlackMethod = 'auth.test' | 'users.info' | 'conversations.replies' | 'apps.connections.open'

/** `missing`: what was asked for does not exist for this account; asking again cannot help. */
export type SlackAnswer = { kind: 'ok'; body: unknown } | { kind: 'missing' } | ChannelUnavailable

/** Slack's Web API, read only. A failed call says why and never carries what Slack answered. */
export class SlackApi {
  constructor(private readonly base: string, private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {}

  /** A rate limit is waited out as long as Slack asks for, a few times. */
  async call(method: SlackMethod, token: string, params: Record<string, string> = {}): Promise<SlackAnswer> {
    for (let waits = 0; ; waits++) {
      const { answer, retryAfterMs } = await this.ask(method, token, params)
      if (answer.kind !== 'unavailable' || answer.reason !== 'rate_limited' || retryAfterMs === null || waits >= MAX_WAITS) return answer
      await this.sleep(Math.min(retryAfterMs, MAX_WAIT_MS))
    }
  }

  private async ask(method: SlackMethod, token: string, params: Record<string, string>): Promise<{ answer: SlackAnswer; retryAfterMs: number | null }> {
    const of = (answer: SlackAnswer, retryAfterMs: number | null = null) => ({ answer, retryAfterMs })
    let response: Response
    try {
      response = await fetch(`${this.base}/${method}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: new URLSearchParams(params),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      return of(unavailable('unreachable'))
    }
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'))
      return of(unavailable('rate_limited'), seconds > 0 ? seconds * 1_000 : null)
    }
    if (!response.ok) return of(unavailable('unreachable'))
    const parsed = answerSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) return of(unavailable('unreachable'))
    if (parsed.data.ok) return of({ kind: 'ok', body: parsed.data })
    if (MISSING_ERRORS.has(parsed.data.error ?? '')) return of({ kind: 'missing' })
    if (parsed.data.error === 'ratelimited') return of(unavailable('rate_limited'))
    if (PASSING_ERRORS.has(parsed.data.error ?? '')) return of(unavailable('unreachable'))
    return of(unavailable(ACCESS_ERRORS.has(parsed.data.error ?? '') ? 'access_revoked' : 'bad_answer'))
  }
}

export function unavailable(reason: ChannelUnavailable['reason']): ChannelUnavailable {
  return { kind: 'unavailable', reason, retryable: reason === 'unreachable' || reason === 'rate_limited' }
}
