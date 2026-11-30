import { z } from 'zod'
import type { ChannelUnavailable } from '@engramprotocol/channel-bridge-sdk'

const TIMEOUT_MS = 10_000
const answerSchema = z.looseObject({ ok: z.boolean(), error: z.string().optional() })
const ACCESS_ERRORS: ReadonlySet<string> = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'missing_scope'])

/** The read methods the account calls; it has no way to call any other. */
export type SlackMethod = 'auth.test' | 'users.info' | 'conversations.replies' | 'apps.connections.open'

export type SlackAnswer = { kind: 'ok'; body: unknown } | ChannelUnavailable

/** Slack's Web API, read only. A failed call says why and never carries what Slack answered. */
export class SlackApi {
  constructor(private readonly base: string) {}

  async call(method: SlackMethod, token: string, params: Record<string, string> = {}): Promise<SlackAnswer> {
    let response: Response
    try {
      response = await fetch(`${this.base}/${method}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: new URLSearchParams(params),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      return unavailable('unreachable')
    }
    if (response.status === 429) return unavailable('rate_limited')
    if (!response.ok) return unavailable('unreachable')
    const parsed = answerSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) return unavailable('bad_answer')
    if (parsed.data.ok) return { kind: 'ok', body: parsed.data }
    if (parsed.data.error === 'ratelimited') return unavailable('rate_limited')
    return unavailable(ACCESS_ERRORS.has(parsed.data.error ?? '') ? 'access_revoked' : 'bad_answer')
  }
}

export function unavailable(reason: ChannelUnavailable['reason']): ChannelUnavailable {
  return { kind: 'unavailable', reason, retryable: reason !== 'access_revoked' }
}
