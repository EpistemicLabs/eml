import { createPublicKey, verify } from 'crypto'

/** This plugin's id: the audience a caller assertion must be made for. */
export const PLUGIN_ID = 'whatsapp'

/** The header the cockpit's relay names the caller in, and the tools hand on to the cockpit. */
export const CALLER_HEADER = 'x-eml-caller'

/** The session that calls, its space and its task, as the cockpit signed them. */
export interface Caller {
  sessionId: string
  space: string
  taskId: string | null
}

const HEADER = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url')

/**
 * The caller a caller assertion names (the cockpit's caller-assertion.ts): signed with the cockpit's Ed25519 key,
 * whose public half (base64url SPKI DER) the cockpit gives this process at start, made for this plugin and not run
 * out. Null for anything else; there is no other way to learn who calls.
 */
export function verifyCaller(token: string | undefined, publicKey: string, now: number = Date.now()): Caller | null {
  const parts = (token ?? '').split('.')
  if (parts.length !== 3 || parts[0] !== HEADER) return null
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' })
    if (!verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'))) return null
    const claims: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    if (typeof claims !== 'object' || claims === null) return null
    const { sub, space, task, aud, exp } = claims as Record<string, unknown>
    if (aud !== PLUGIN_ID || typeof exp !== 'number' || exp * 1000 <= now) return null
    if (typeof sub !== 'string' || !sub || typeof space !== 'string' || !space) return null
    if (task !== undefined && (typeof task !== 'string' || !task)) return null
    return { sessionId: sub, space, taskId: task ?? null }
  } catch {
    return null
  }
}
