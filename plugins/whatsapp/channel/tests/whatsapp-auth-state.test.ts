import { describe, it, expect } from 'vitest'
import { memoryAccountState } from '@engramprotocol/channel-bridge-sdk/testing'
import { isLinked, loadWhatsAppAuth } from '../src/whatsapp-auth-state'

const creds = () => ({ noiseKey: { private: Buffer.from([1, 2, 3]), public: new Uint8Array([4, 5]) }, advSecretKey: 'c2VjcmV0', me: null, registered: false })

describe('the WhatsApp keys on the account state', () => {
  it('start empty, and come back as they were saved, bytes as bytes', async () => {
    const state = memoryAccountState()
    expect((await loadWhatsAppAuth(state)).creds).toBeNull()
    const auth = await loadWhatsAppAuth(state)
    await auth.saveCreds(creds())
    await auth.keys.set({ 'pre-key': { '1': { private: Buffer.from([9]), public: Buffer.from([8]) }, '2': { private: Buffer.from([7]), public: Buffer.from([6]) } }, session: { 'kim.0': Buffer.from([5]) } })
    const again = await loadWhatsAppAuth(state)
    expect(again.creds).toMatchObject({ advSecretKey: 'c2VjcmV0', me: null })
    const noise = (again.creds?.noiseKey ?? {}) as { private: Uint8Array; public: Uint8Array }
    expect(Buffer.isBuffer(noise.private)).toBe(true)
    expect([...noise.private]).toEqual([1, 2, 3])
    expect([...noise.public]).toEqual([4, 5])
    const keys = await again.keys.get('pre-key', ['1', '3'])
    expect(Object.keys(keys)).toEqual(['1'])
    expect([...((keys['1'] as { private: Uint8Array }).private)]).toEqual([9])
  })

  it('delete a key set to nothing, and write all of one transaction or none of it', async () => {
    const state = memoryAccountState()
    const auth = await loadWhatsAppAuth(state)
    await auth.keys.set({ session: { a: Buffer.from([1]), b: Buffer.from([2]) } })
    await auth.keys.set({ session: { a: null } })
    expect(Object.keys(await auth.keys.get('session', ['a', 'b']))).toEqual(['b'])
    state.failNextSet()
    await expect(auth.keys.set({ session: { b: Buffer.from([3]), c: Buffer.from([4]) } })).rejects.toThrow()
    const left = await auth.keys.get('session', ['b', 'c'])
    expect(Object.keys(left)).toEqual(['b'])
    expect([...(left.b as Uint8Array)]).toEqual([2])
  })

  it('are gone after clear', async () => {
    const state = memoryAccountState()
    const auth = await loadWhatsAppAuth(state)
    await auth.saveCreds(creds())
    await auth.keys.set({ session: { a: Buffer.from([1]) } })
    await auth.clear()
    expect(auth.creds).toBeNull()
    expect((await loadWhatsAppAuth(state)).creds).toBeNull()
    expect(await auth.keys.get('session', ['a'])).toEqual({})
  })

  it('tell a linked account by its own id, never by the registered flag', () => {
    expect(isLinked(null)).toBe(false)
    expect(isLinked({ registered: true })).toBe(false)
    expect(isLinked({ registered: false, me: { id: '4917000000:1@s.whatsapp.net' } })).toBe(true)
  })
})
