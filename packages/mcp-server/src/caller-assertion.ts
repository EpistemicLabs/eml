import { createPublicKey, verify } from 'node:crypto'

/**
 * The caller assertion: who calls a plugin MCP server that needs its caller (the EML cockpit's plugins). The
 * cockpit's relay checks the calling session and signs a short-lived JWT (EdDSA, Ed25519) for that one request; the
 * plugin verifies it with the cockpit's public key and can never make one. When the plugin calls the cockpit back on
 * that request, it hands the assertion on, and the cockpit verifies it again. Both verify here.
 *
 * Claims: sub (the cockpit session), space, task (left out when the session works on none), aud (the plugin's id),
 * iat, exp (CALLER_TTL_S later), jti.
 */

/** The header the assertion travels in: relay → plugin, and plugin → cockpit. */
export const CALLER_HEADER = 'x-eml-caller'

/** How long an assertion holds: one tool call. */
export const CALLER_TTL_S = 60

/** The JWT header of every assertion, base64url: the only one accepted. */
export const CALLER_JWT_HEADER = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url')

/** A verified caller: the session, its space and its task. */
export interface CallerClaims {
  sessionId: string
  space: string
  taskId: string | null
}

/** A verified assertion: its caller, its id and when it runs out (epoch ms), for a receiver that takes each once. */
export interface VerifiedCaller extends CallerClaims {
  jti: string
  expiresAt: number
}

/**
 * The caller an assertion names, when the private half of `publicKey` (base64url SPKI DER) signed it, it is made for
 * `audience` and it has not run out; null otherwise (a missing, changed, foreign or expired one alike).
 */
export function verifyCaller(token: string | undefined, publicKey: string, audience: string, now: number = Date.now()): VerifiedCaller | null {
  const parts = (token ?? '').split('.')
  if (parts.length !== 3 || parts[0] !== CALLER_JWT_HEADER) return null
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' })
    if (!verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'))) return null
    const claims: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    if (typeof claims !== 'object' || claims === null) return null
    const { sub, space, task, aud, exp, jti } = claims as Record<string, unknown>
    if (aud !== audience || typeof exp !== 'number' || exp * 1000 <= now) return null
    if (typeof sub !== 'string' || !sub || typeof space !== 'string' || !space) return null
    if (task !== undefined && (typeof task !== 'string' || !task)) return null
    if (typeof jti !== 'string' || !jti) return null
    return { sessionId: sub, space, taskId: task ?? null, jti, expiresAt: exp * 1000 }
  } catch {
    return null
  }
}
