import { describe, expect, it } from 'vitest'
import { expiredText } from '../src/infrastructure/providers/sign-in-log.js'

// The words for a sign-in that ended by itself, the same for every CLI's sign-in.

describe('expiredText', () => {
  it('says how long the sign-in was open, in minutes', () => {
    expect(expiredText(10 * 60_000)).toBe('This sign-in was open for more than 10 minutes.')
    expect(expiredText(15 * 60_000)).toBe('This sign-in was open for more than 15 minutes.')
  })
})
