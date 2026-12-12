import { describe, expect, it } from 'vitest'
import { codexWindows, mergeSnapshot } from '../src/infrastructure/providers/codex/plan-usage.js'

/**
 * Codex's plan limits in the domain's shape (infrastructure/providers/codex/plan-usage.ts): a rate-limit snapshot as
 * `account/rateLimits/read` answers it, and the sparse updates (`account/rateLimits/updated`) merged into it.
 * Shaped as codex app-server sends them; the numbers are made up.
 */

// A ChatGPT Go plan: one 30-day window, nothing else.
const GO = { limitId: 'codex', limitName: null, primary: { usedPercent: 4, windowDurationMins: 43200, resetsAt: 1799054239 }, secondary: null, credits: null, planType: 'go' }

describe('a Codex rate-limit snapshot', () => {
  it('gives its windows, in epoch ms, by primary and secondary', () => {
    expect(codexWindows(mergeSnapshot(null, GO, 'read'))).toEqual([{ key: 'primary', minutes: 43200, model: null, usedPercent: 4, resetsAt: 1799054239_000 }])
    expect(codexWindows(mergeSnapshot(null, {
      primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1 }, secondary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: null },
    }))).toEqual([
      { key: 'primary', minutes: 300, model: null, usedPercent: 12, resetsAt: 1000 },
      { key: 'secondary', minutes: 10080, model: null, usedPercent: 30, resetsAt: null },
    ])
  })

  it('merges a sparse update into the last one: what it leaves out or sends as null stays', () => {
    const last = mergeSnapshot(null, GO, 'read')
    const next = mergeSnapshot(last, { primary: { usedPercent: 9, windowDurationMins: null, resetsAt: null }, secondary: null })
    expect(codexWindows(next)).toEqual([{ key: 'primary', minutes: 43200, model: null, usedPercent: 9, resetsAt: 1799054239_000 }])
    expect(codexWindows(mergeSnapshot(last, { planType: 'go' }))).toEqual(codexWindows(last))
  })

  it('keeps to the main limit: an update of another limit never overwrites its windows', () => {
    const last = mergeSnapshot(null, GO, 'read')
    const other = { limitId: 'codex_other', primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: 5 }, secondary: null }
    expect(codexWindows(mergeSnapshot(last, other))).toEqual(codexWindows(last))
    // An update that names no limit is the main one's.
    expect(codexWindows(mergeSnapshot(last, { limitId: null, primary: { usedPercent: 6 } }))[0].usedPercent).toBe(6)
    // Before any read, the main limit is 'codex'.
    expect(codexWindows(mergeSnapshot(null, other))).toEqual([])
    // A read names the main limit.
    const read = mergeSnapshot(null, other, 'read')
    expect(codexWindows(read)[0].usedPercent).toBe(99)
    expect(codexWindows(mergeSnapshot(read, GO))).toEqual(codexWindows(read))
  })

  it('drops a window without its percent, and gives nothing for anything else', () => {
    expect(codexWindows(mergeSnapshot(null, { primary: null, secondary: null }))).toEqual([])
    expect(codexWindows(mergeSnapshot(null, { primary: { windowDurationMins: 300, resetsAt: 1 } }))).toEqual([])
    for (const garbage of [null, undefined, 'x', 3, [], { primary: 'x' }]) expect(codexWindows(mergeSnapshot(null, garbage))).toEqual([])
  })
})
