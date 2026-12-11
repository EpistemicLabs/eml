import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { parseHandoff } from '../src/domain/handoff.js'

// The brain server picks the newest handoff that has a result, the cockpit reads it: what one takes for a result, the other must.
const { isResult } = createRequire(import.meta.url)('../../../packages/server/dist/reads.js') as { isResult(text: string): boolean }

describe('a handoff with a result, as the server and as the cockpit read it', () => {
  it.each([
    '### Handoff\nResult: x', '# handoff:\nresult: x', '### Handoff\nResult:   x', '### Handoff\n**Result**:   x', '### Handoff\n- **Result:** x', '### Handoff\n-  Result: x',
    '### Handoff\nFailed: no access', 'Before.\n\n```\n### Handoff\nResult: x\n```\nafter', '### Handoff\nResult: a\n### Handoff\nChecked: b', '### Handoff\nChecked: b\n```\nResult: later',
    '### Handoff\nResult:', '### Handoff\nResult:\n  next line', 'Result: x', '### Handoff of the day\nResult: x', 'a note', '', '### Handoff\r\nResult: x\r\n', '  ## Handoff  \n * Result : x',
    '### Handoff\nDecided: the Result: x',
  ])('%j', (text) => {
    const handoff = parseHandoff(text)
    expect(isResult(text)).toBe(Boolean(handoff?.result || handoff?.failed))
  })
})
