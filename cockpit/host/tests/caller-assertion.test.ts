import { describe, it, expect } from 'vitest'
import { CALLER_TTL_S, verifyCaller } from '@engramprotocol/mcp-server'
import { CallerSigner } from '../src/infrastructure/plugins/caller-assertion.js'

// The signed caller assertion the relay gives a plugin server that needs its caller (caller-assertion.ts): the
// plugin verifies it with the cockpit's public key, and the cockpit verifies it again when the plugin calls back.
// Every id is a placeholder.

const T0 = 1_800_000_000_000
const claims = { sessionId: 'session-1', space: 'space-1', taskId: 'task-1' }

describe('the caller assertion', () => {
  const signer = new CallerSigner(() => T0)

  it('verifies with the public key for the plugin it was made for, and says who calls', () => {
    const token = signer.mint(claims, 'whatsapp')
    expect(verifyCaller(token, signer.publicKey, 'whatsapp', T0 + 1_000)).toMatchObject({ ...claims, expiresAt: T0 + CALLER_TTL_S * 1000 })
    const noTask = signer.mint({ ...claims, taskId: null }, 'whatsapp')
    expect(verifyCaller(noTask, signer.publicKey, 'whatsapp', T0)).toMatchObject({ ...claims, taskId: null })
    const payload = JSON.parse(Buffer.from(noTask.split('.')[1], 'base64url').toString('utf8')) as Record<string, unknown>
    expect(payload).not.toHaveProperty('task')
    expect(payload).toMatchObject({ sub: 'session-1', space: 'space-1', aud: 'whatsapp', iat: T0 / 1000, exp: T0 / 1000 + CALLER_TTL_S })
    expect(typeof payload.jti).toBe('string')
    expect(CALLER_TTL_S).toBeLessThanOrEqual(60)
  })

  it('is refused once expired', () => {
    const token = signer.mint(claims, 'whatsapp')
    expect(verifyCaller(token, signer.publicKey, 'whatsapp', T0 + CALLER_TTL_S * 1000)).toBeNull()
  })

  it('is refused for another plugin', () => {
    expect(verifyCaller(signer.mint(claims, 'gmail'), signer.publicKey, 'whatsapp', T0)).toBeNull()
  })

  it('is refused when changed', () => {
    const [header, , signature] = signer.mint(claims, 'whatsapp').split('.')
    const forged = Buffer.from(JSON.stringify({ sub: 'session-2', space: 'space-1', aud: 'whatsapp', iat: T0 / 1000, exp: T0 / 1000 + 60, jti: 'x' })).toString('base64url')
    expect(verifyCaller(`${header}.${forged}.${signature}`, signer.publicKey, 'whatsapp', T0)).toBeNull()
    const unsigned = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
    expect(verifyCaller(`${unsigned}.${forged}.`, signer.publicKey, 'whatsapp', T0)).toBeNull()
  })

  it('is refused when another key signed it', () => {
    const other = new CallerSigner(() => T0)
    expect(verifyCaller(other.mint(claims, 'whatsapp'), signer.publicKey, 'whatsapp', T0)).toBeNull()
  })

  it('is refused when missing or not one', () => {
    expect(verifyCaller(undefined, signer.publicKey, 'whatsapp', T0)).toBeNull()
    expect(verifyCaller('', signer.publicKey, 'whatsapp', T0)).toBeNull()
    expect(verifyCaller('a.b', signer.publicKey, 'whatsapp', T0)).toBeNull()
  })
})
