import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { ProtocolError, applyMembership, memberHandles, newSigningKey, parseInviteLink, ready, signingKeyFromSeed, verifyDeviceCert } from '../src'
import { K, addMember, found, keyFor, person, sha } from './helpers'

// libsodium loads asynchronously: a call that needs it before ready() has
// resolved throws one clear error, never a ProtocolError a caller would take
// for a bad input. The one test file that does not await ready() at top level:
// each file gets its own modules, so here the library starts unloaded.

const I = JSON.parse(readFileSync(join(__dirname, '..', 'vectors', 'invite.json'), 'utf-8'))

const calls: Array<[string, () => unknown]> = [
  ['newSigningKey', () => newSigningKey()],
  ['signingKeyFromSeed', () => signingKeyFromSeed(sha('identity'))],
  ['verifyDeviceCert', () => verifyDeviceCert(K.device_cert.cert)],
  ['parseInviteLink', () => parseInviteLink(I.invite.link)],
]

function notReady(name: string, call: () => unknown): void {
  let error: unknown
  try {
    call()
  } catch (err) {
    error = err
  }
  expect(error, name).toBeInstanceOf(Error)
  expect(error, name).not.toBeInstanceOf(ProtocolError)
  expect((error as Error).message, name).toMatch(/await ready\(\)/)
}

describe('libsodium before and after ready()', () => {
  it('before ready(), a call that needs libsodium says to await ready()', () => {
    for (const [name, call] of calls) notReady(name, call)
  })

  it('after ready(), the same calls succeed', async () => {
    await ready()
    expect(newSigningKey().publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(signingKeyFromSeed(sha('identity')).publicKey).toBe(K.identity.public_key)
    expect(verifyDeviceCert(K.device_cert.cert)).toEqual(K.device_cert.cert)
    expect(parseInviteLink(I.invite.link).invite_id).toBe(I.invite.invite_id)
  })

  it('memberHandles does not read the error as a handle that does not open', async () => {
    await ready()
    const ada = person('ada')
    const bo = person('bo')
    const { set, keys } = found(ada)
    const two = applyMembership(set, addMember(set, keys, ada, bo))
    expect(memberHandles(two, keyFor(keys))[bo.identity.publicKey]).toBe('bo')
    vi.resetModules()
    const fresh = await import('../src')
    notReady('memberHandles', () => fresh.memberHandles(two, keyFor(keys)))
  })
})
