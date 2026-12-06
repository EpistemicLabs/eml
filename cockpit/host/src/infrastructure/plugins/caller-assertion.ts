import { createPublicKey, generateKeyPairSync, randomUUID, sign, verify, type KeyObject } from 'node:crypto'

/**
 * The caller assertion: who calls a plugin server that needs its caller (a stdio part with `caller`). The relay
 * checks the calling session and signs a short-lived JWT (EdDSA, Ed25519) for that one request; the plugin verifies
 * it with the cockpit's public key and can never make one. When the plugin calls the cockpit back on that request,
 * it hands the assertion on, and the cockpit verifies it again: a plugin acts only for the session that called it.
 *
 * Claims: sub (the cockpit session), space, task (left out when the session works on none), aud (the plugin's id),
 * iat, exp (CALLER_TTL_S later), jti. The key pair is made per boot and its private half never leaves the host.
 */

/** The header the assertion travels in: relay → plugin, and plugin → cockpit. */
export const CALLER_HEADER = 'x-eml-caller'

/** How long an assertion holds: one tool call. */
export const CALLER_TTL_S = 60

/** A verified caller: the session, its space and its task. */
export interface CallerClaims {
  sessionId: string
  space: string
  taskId: string | null
}

const HEADER = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url')

/** The cockpit's signing key for this boot: mints assertions, hands out the public key (base64url SPKI DER). */
export class CallerSigner {
  readonly publicKey: string
  private readonly privateKey: KeyObject

  constructor(private readonly now: () => number = Date.now) {
    const pair = generateKeyPairSync('ed25519')
    this.privateKey = pair.privateKey
    this.publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  }

  /** An assertion that `caller` calls the plugin `audience`, good for CALLER_TTL_S. */
  mint(caller: CallerClaims, audience: string): string {
    const iat = Math.floor(this.now() / 1000)
    const payload = {
      sub: caller.sessionId,
      space: caller.space,
      ...(caller.taskId ? { task: caller.taskId } : {}),
      aud: audience,
      iat,
      exp: iat + CALLER_TTL_S,
      jti: randomUUID(),
    }
    const signed = `${HEADER}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`
    return `${signed}.${sign(null, Buffer.from(signed), this.privateKey).toString('base64url')}`
  }
}

/**
 * The caller an assertion names, when the public key's private half signed it, it is meant for `audience` and it
 * has not run out; null otherwise (a missing, changed, foreign or expired one alike).
 */
export function verifyCaller(token: string | undefined, publicKey: string, audience: string, now: number = Date.now()): CallerClaims | null {
  const parts = (token ?? '').split('.')
  if (parts.length !== 3 || parts[0] !== HEADER) return null
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' })
    if (!verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'))) return null
    const claims: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    if (typeof claims !== 'object' || claims === null) return null
    const { sub, space, task, aud, exp } = claims as Record<string, unknown>
    if (aud !== audience || typeof exp !== 'number' || exp * 1000 <= now) return null
    if (typeof sub !== 'string' || !sub || typeof space !== 'string' || !space) return null
    if (task !== undefined && (typeof task !== 'string' || !task)) return null
    return { sessionId: sub, space, taskId: task ?? null }
  } catch {
    return null
  }
}
