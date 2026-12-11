import type { describe, expect, it } from 'vitest'
import type { ChannelAccount } from './account'
import type { AccountState } from './account-state'

/** A channel account under test, and a way to make a mail arrive on it. */
export interface ChannelHarness {
  account: ChannelAccount
  arrive(id: string): void
}

/** The test runner's functions; passed in, so this module loads in a CommonJS build without the runner. */
export interface TestApi {
  describe: typeof describe
  it: typeof it
  expect: typeof expect
}

/** What every channel account must do: run it in the tests of each plugin's channel part. */
export function channelAccountContract(test: TestApi, name: string, make: () => Promise<ChannelHarness>): void {
  const { describe, it, expect } = test
  describe(`ChannelAccount contract: ${name}`, () => {
    it('starts from now, then hands out each new message once', async () => {
      const { account, arrive } = await make()
      const first = await account.sync(null)
      if (first.kind !== 'synced') throw new Error('expected synced')
      expect(first.messages).toEqual([])
      arrive('n-1')
      arrive('n-2')
      const second = await account.sync(first.cursor)
      if (second.kind !== 'synced') throw new Error('expected synced')
      expect(second.messages.map((m) => m.channelMessageId)).toEqual(['n-1', 'n-2'])
      expect(second.messages.every((m) => m.accountId === account.accountId && m.channel === account.channel)).toBe(true)
      const third = await account.sync(second.cursor)
      expect(third).toMatchObject({ kind: 'synced', messages: [] })
    })

    it('sends a message once, however often it is asked with the same key', async () => {
      const { account } = await make()
      const message = { to: 'team@shop.example', threadKey: null, subject: 'Hello', text: 'Hi', idempotencyKey: 'k-1' }
      const first = await account.send(message)
      const second = await account.send(message)
      expect(first.kind).toBe('sent')
      expect(second).toEqual(first)
    })
  })
}

/** An account state in memory; `failNextSet` makes the next `set` fail, writing nothing. */
export function memoryAccountState(): AccountState & { failNextSet(): void } {
  const values = new Map<string, Uint8Array>()
  let failNext = false
  return {
    async get(keys) {
      const found: Record<string, Uint8Array> = {}
      for (const key of keys) {
        const value = values.get(key)
        if (value !== undefined) found[key] = Uint8Array.from(value)
      }
      return found
    },
    async set(entries) {
      if (failNext) {
        failNext = false
        throw new Error('the account state could not be written')
      }
      for (const [key, value] of Object.entries(entries)) {
        if (value === null) values.delete(key)
        else values.set(key, Uint8Array.from(value))
      }
    },
    async clear() {
      values.clear()
    },
    failNextSet() {
      failNext = true
    },
  }
}
