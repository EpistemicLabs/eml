import { describe, expect, it } from 'vitest'
import type { SignInTarget } from '../src/domain/agent-provider.js'
import { expiredText, signInTargetName } from '../src/infrastructure/providers/sign-in-log.js'

// The words for a sign-in that ended by itself, the same for every CLI's sign-in, and whose sign-in a log line names.

describe('expiredText', () => {
  it('says how long the sign-in was open, in minutes', () => {
    expect(expiredText(10 * 60_000)).toBe('This sign-in was open for more than 10 minutes.')
    expect(expiredText(15 * 60_000)).toBe('This sign-in was open for more than 15 minutes.')
  })
})

describe('signInTargetName', () => {
  const target = (id: string): SignInTarget => ({ runtime: { id, configDirs: {}, tempDir: '', chrome: false, problem: () => null, setProblem: () => {} } })

  it("names a browser subscription's folder by the subscription the target names, an agent's runtime by the agent, and none without one", () => {
    expect(signInTargetName({ ...target('sub-aaaaaaaaaaaa'), subscription: 'sub-aaaaaaaaaaaa' })).toBe('subscription:sub-aaaaaaaaaaaa')
    // Never guessed from the id's shape.
    expect(signInTargetName(target('sub-aaaaaaaaaaaa'))).toBe('agent:sub-aaaaaaaaaaaa')
    expect(signInTargetName(target('nova'))).toBe('agent:nova')
    expect(signInTargetName({ runtime: null })).toBe('none')
  })
})
