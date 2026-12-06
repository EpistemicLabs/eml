import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto'
import { CALLER_JWT_HEADER, CALLER_TTL_S, type CallerClaims } from '@engramprotocol/mcp-server'

/**
 * The signing half of the caller assertion (its format and the one verifier: @engramprotocol/mcp-server
 * caller-assertion.ts). The relay signs one per request to a plugin that needs its caller; a plugin acts only for the
 * session that called it. The key pair is made per boot and its private half never leaves the host.
 */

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
    const signed = `${CALLER_JWT_HEADER}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`
    return `${signed}.${sign(null, Buffer.from(signed), this.privateKey).toString('base64url')}`
  }
}
