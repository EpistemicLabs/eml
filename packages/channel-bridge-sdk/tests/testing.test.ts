import { describe, it, expect } from 'vitest'
import { isChatAccount } from '../src/chats'
import { memoryAccountState } from '../src/testing'

const bytes = (text: string) => new TextEncoder().encode(text)
const text = (value: Uint8Array | undefined) => (value === undefined ? undefined : new TextDecoder().decode(value))

describe('memoryAccountState', () => {
  it('gives back what was set, only for the keys asked for', async () => {
    const state = memoryAccountState()
    await state.set({ creds: bytes('one'), 'session:a': bytes('two') })
    const found = await state.get(['creds', 'missing'])
    expect(Object.keys(found)).toEqual(['creds'])
    expect(text(found.creds)).toBe('one')
  })

  it('deletes a key set to null, and everything on clear', async () => {
    const state = memoryAccountState()
    await state.set({ a: bytes('1'), b: bytes('2') })
    await state.set({ a: null })
    expect(Object.keys(await state.get(['a', 'b']))).toEqual(['b'])
    await state.clear()
    expect(await state.get(['a', 'b'])).toEqual({})
  })

  it('writes nothing of a set that fails', async () => {
    const state = memoryAccountState()
    await state.set({ a: bytes('1') })
    state.failNextSet()
    await expect(state.set({ a: bytes('changed'), b: bytes('new') })).rejects.toThrow()
    const found = await state.get(['a', 'b'])
    expect(Object.keys(found)).toEqual(['a'])
    expect(text(found.a)).toBe('1')
    await state.set({ b: bytes('later') })
    expect(text((await state.get(['b'])).b)).toBe('later')
  })

  it('keeps a copy, so a caller changing its bytes afterwards changes nothing stored', async () => {
    const state = memoryAccountState()
    const value = bytes('x')
    await state.set({ a: value })
    value[0] = 0
    expect(text((await state.get(['a'])).a)).toBe('x')
  })
})

describe('isChatAccount', () => {
  it('tells a chat account from a thread account', () => {
    const thread = { channel: 'slack' as const, accountId: 's', spaces: [], listen: () => ({ stop: () => undefined }), readThread: async () => ({ kind: 'gone' as const }) }
    expect(isChatAccount(thread)).toBe(false)
    const chat = { ...thread, channel: 'whatsapp' as const, keepsUnlinked: true as const }
    expect(isChatAccount(chat)).toBe(true)
  })
})
