import { describe, it, expect } from 'vitest'
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { CALLER_HEADER, CALLER_JWT_HEADER, verifyCaller } from '../src/server'

// The one verifier of the caller assertion (caller-assertion.ts): the cockpit verifies with it when a plugin calls
// back, a plugin when the relay calls it. Tokens here are made the way the cockpit's signer makes them.

const pair = generateKeyPairSync('ed25519')
const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
const T0 = 1_800_000_000_000
const base = { sub: 'session-1', space: 'space-1', task: 'task-1', aud: 'whatsapp', iat: T0 / 1000, exp: T0 / 1000 + 60, jti: 'jti-1' }
function token(claims: Record<string, unknown> = base, key: KeyObject = pair.privateKey, header = CALLER_JWT_HEADER): string {
  const signed = `${header}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`
  return `${signed}.${sign(null, Buffer.from(signed), key).toString('base64url')}`
}

describe('verifyCaller', () => {
  it('names the session, its space and task for the audience it was made for', () => {
    expect(CALLER_HEADER).toBe('x-eml-caller')
    expect(verifyCaller(token(), publicKey, 'whatsapp', T0)).toEqual({ sessionId: 'session-1', space: 'space-1', taskId: 'task-1', jti: 'jti-1', expiresAt: T0 + 60_000 })
    const { task: _task, ...noTask } = base
    expect(verifyCaller(token(noTask), publicKey, 'whatsapp', T0)).toMatchObject({ sessionId: 'session-1', space: 'space-1', taskId: null })
  })

  it('refuses another audience, an expired one, a changed one, another key\'s, an unsigned one and none', () => {
    expect(verifyCaller(token(), publicKey, 'gmail', T0)).toBeNull()
    expect(verifyCaller(token(), publicKey, 'whatsapp', T0 + 60_000)).toBeNull()
    const [header, , signature] = token().split('.')
    expect(verifyCaller(`${header}.${Buffer.from(JSON.stringify({ ...base, sub: 'session-2' })).toString('base64url')}.${signature}`, publicKey, 'whatsapp', T0)).toBeNull()
    expect(verifyCaller(token(base, generateKeyPairSync('ed25519').privateKey), publicKey, 'whatsapp', T0)).toBeNull()
    expect(verifyCaller(token(base, pair.privateKey, Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')), publicKey, 'whatsapp', T0)).toBeNull()
    expect(verifyCaller(undefined, publicKey, 'whatsapp', T0)).toBeNull()
    expect(verifyCaller('a.b', publicKey, 'whatsapp', T0)).toBeNull()
  })

  it('refuses claims of the wrong shape', () => {
    expect(verifyCaller(token({ ...base, sub: '' }), publicKey, 'whatsapp', T0)).toBeNull()
    expect(verifyCaller(token({ ...base, space: 7 }), publicKey, 'whatsapp', T0)).toBeNull()
    expect(verifyCaller(token({ ...base, task: '' }), publicKey, 'whatsapp', T0)).toBeNull()
    const { jti: _jti, ...noJti } = base
    expect(verifyCaller(token(noJti), publicKey, 'whatsapp', T0)).toBeNull()
  })
})
