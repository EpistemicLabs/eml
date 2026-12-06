import { describe, it, expect } from 'vitest'
import { openBridgeDatabase } from '../src/adapters/sqlite/bridge-database'
import { SqliteAccountStateStore } from '../src/adapters/sqlite/sqlite-account-state'

const bytes = (text: string) => new TextEncoder().encode(text)
const text = (value: Uint8Array | undefined) => (value === undefined ? undefined : new TextDecoder().decode(value))

describe('SqliteAccountStateStore', () => {
  it('keeps each account apart and gives back what was set', async () => {
    const store = new SqliteAccountStateStore(openBridgeDatabase(':memory:'))
    await store.forAccount('wa-1').set({ creds: bytes('one') })
    await store.forAccount('wa-2').set({ creds: bytes('two') })
    expect(text((await store.forAccount('wa-1').get(['creds', 'missing'])).creds)).toBe('one')
    expect(Object.keys(await store.forAccount('wa-1').get(['creds', 'missing']))).toEqual(['creds'])
    expect(text((await store.forAccount('wa-2').get(['creds'])).creds)).toBe('two')
  })

  it('replaces a value, deletes one set to null, and clears one account only', async () => {
    const store = new SqliteAccountStateStore(openBridgeDatabase(':memory:'))
    const one = store.forAccount('wa-1')
    await one.set({ a: bytes('1'), b: bytes('2') })
    await one.set({ a: bytes('3'), b: null })
    expect(text((await one.get(['a'])).a)).toBe('3')
    expect(await one.get(['b'])).toEqual({})
    await store.forAccount('wa-2').set({ a: bytes('x') })
    await one.clear()
    expect(await one.get(['a'])).toEqual({})
    expect(text((await store.forAccount('wa-2').get(['a'])).a)).toBe('x')
  })
})
