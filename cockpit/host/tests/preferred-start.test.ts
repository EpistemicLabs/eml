import { describe, it, expect } from 'vitest'
import { preferredStart } from '../src/brain-space.js'

// The CLI a new session of a space starts with (the registry's `preferred`): the space's agent's "Starts with" from
// its record, else the cockpit-wide choice of before; before the spaces are open, that choice too.

type Spaces = Parameters<typeof preferredStart>[0]
const spacesOf = (byId: Record<string, { kind: 'own'; start?: 'claude' | 'codex' | 'qwen' } | { kind: 'home' }>): Spaces =>
  ({ resolve: (id?: string | null) => ({ runtime: byId[id ?? 'main'] }) }) as unknown as Spaces

describe('the CLI a space\'s new session starts with', () => {
  const spaces = spacesOf({ main: { kind: 'own', start: 'codex' }, work: { kind: 'home' }, bare: { kind: 'own' } })

  it('is its agent\'s "Starts with"', () => {
    expect(preferredStart(spaces, 'main', () => 'qwen')).toBe('codex')
    expect(preferredStart(spaces, null, () => 'qwen')).toBe('codex')
  })

  it('is the choice of before for a space whose agent has no record of its own, or one that names none', () => {
    expect(preferredStart(spaces, 'work', () => 'qwen')).toBe('qwen')
    expect(preferredStart(spaces, 'bare', () => undefined)).toBeUndefined()
  })

  it('is the choice of before while the spaces are not open yet', () => {
    expect(preferredStart(null, 'main', () => 'claude')).toBe('claude')
  })
})
