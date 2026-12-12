import { describe, expect, it } from 'vitest'
import { createPlanUsage, type PlanUsageDeps } from '../src/application/plan-usage.js'
import type { UsageWindow } from '../src/domain/plan-usage.js'

/**
 * The plan limits per subscription (application/plan-usage.ts) with a clock that is none: what sessions report (each
 * reads them once as it starts, then hears every update), how the page sees them, and when it hears of a change.
 */

const SUBS = [
  { id: 'sub-claude1', cli: 'claude' as const, kind: 'signin' as const },
  { id: 'sub-claude2', cli: 'claude' as const, kind: 'signin' as const },
  { id: 'sub-codex01', cli: 'codex' as const, kind: 'signin' as const },
  { id: 'sub-token01', cli: 'claude' as const, kind: 'token' as const },
  { id: 'sub-api0001', cli: 'codex' as const, kind: 'api' as const },
]

const HOUR = 3_600_000
const T0 = Date.parse('2026-12-12T08:00:00Z')

const five = (usedPercent: number, resetsAt: number | null = T0 + 2 * HOUR): UsageWindow => ({ key: 'five_hour', minutes: 300, model: null, usedPercent, resetsAt })
const week = (usedPercent: number, resetsAt: number | null = T0 + 72 * HOUR): UsageWindow => ({ key: 'seven_day', minutes: 10080, model: null, usedPercent, resetsAt })
const month = (usedPercent: number): UsageWindow => ({ key: 'primary', minutes: 43200, model: null, usedPercent, resetsAt: T0 + 400 * HOUR })

function setup(over: Partial<PlanUsageDeps> = {}) {
  const clock = { now: T0 }
  const usage = createPlanUsage({ subscriptions: { list: () => SUBS }, now: () => clock.now, ...over })
  return { usage, clock }
}

const of = (usage: ReturnType<typeof setup>['usage'], id: string) => usage.view().find((u) => u.subscriptionId === id)

describe('what sessions report', () => {
  it('is kept per browser sign-in, and shown with its label, level and whether the banner speaks of it', () => {
    const { usage } = setup()
    usage.record('sub-claude1', 'claude', [five(12), week(85)])
    expect(of(usage, 'sub-claude1')).toEqual({
      subscriptionId: 'sub-claude1', asOf: T0,
      windows: [
        { key: 'five_hour', label: '5 hours', usedPercent: 12, resetsAt: T0 + 2 * HOUR, long: false, level: 'ok' },
        { key: 'seven_day', label: 'Week', usedPercent: 85, resetsAt: T0 + 72 * HOUR, long: true, level: 'near' },
      ],
    })
  })

  it('shows nothing of a sign-in no session reported yet', () => {
    const { usage } = setup()
    usage.record('sub-codex01', 'codex', [month(4)])
    expect(usage.view().map((u) => u.subscriptionId)).toEqual(['sub-codex01'])
  })

  it('is ignored for a setup-token, an API, an unknown subscription or another CLI\'s', () => {
    const { usage } = setup()
    usage.record('sub-token01', 'claude', [five(1)])
    usage.record('sub-api0001', 'codex', [five(1)])
    usage.record('sub-gone0001', 'claude', [five(1)])
    usage.record('sub-claude1', 'codex', [five(1)])
    usage.record(null, 'claude', [five(1)])
    expect(usage.view()).toEqual([])
  })

  it('keeps the extra usage a report carries, until a report carries another', () => {
    const { usage } = setup()
    const extra = { used: 250, limit: 14000, currency: 'EUR', decimals: 2 }
    usage.record('sub-claude1', 'claude', [five(2)], extra)
    usage.record('sub-claude1', 'claude', [five(3)])
    expect(of(usage, 'sub-claude1')?.extra).toEqual(extra)
    usage.record('sub-claude1', 'claude', [five(4)], { ...extra, used: 300 })
    expect(of(usage, 'sub-claude1')?.extra?.used).toBe(300)
  })

  it('merges into what was known: a window an update leaves out stays', () => {
    const { usage } = setup()
    usage.record('sub-claude1', 'claude', [five(12), week(40)])
    usage.record('sub-claude1', 'claude', [five(30)])
    expect(of(usage, 'sub-claude1')?.windows.map((w) => [w.key, w.usedPercent])).toEqual([['five_hour', 30], ['seven_day', 40]])
  })

  it('a window whose reset has passed shows empty', () => {
    const { usage, clock } = setup()
    usage.record('sub-claude1', 'claude', [five(100), week(50)])
    clock.now = T0 + 3 * HOUR
    expect(of(usage, 'sub-claude1')?.windows).toEqual([
      { key: 'five_hour', label: '5 hours', usedPercent: 0, resetsAt: null, long: false, level: 'ok' },
      { key: 'seven_day', label: 'Week', usedPercent: 50, resetsAt: T0 + 72 * HOUR, long: true, level: 'ok' },
    ])
  })
})

describe('the page hears', () => {
  it('even when one listener throws: the others hear it', () => {
    const { usage } = setup()
    let heard = 0
    usage.onChange(() => { throw new Error('a broken listener') })
    usage.onChange(() => { heard += 1 })
    expect(() => usage.record('sub-codex01', 'codex', [month(1)])).not.toThrow()
    usage.record('sub-claude1', 'claude', [five(3)])
    expect(heard).toBe(2)
  })

  it('only of a change it would show', () => {
    const { usage } = setup()
    let heard = 0
    const stop = usage.onChange(() => { heard += 1 })
    usage.record('sub-claude1', 'claude', [five(12.2)])
    expect(heard).toBe(1)
    usage.record('sub-claude1', 'claude', [five(12.7)])
    expect(heard).toBe(1)
    usage.record('sub-claude1', 'claude', [five(13)])
    expect(heard).toBe(2)
    usage.record('sub-claude1', 'claude', [five(13, T0 + 3 * HOUR)])
    expect(heard).toBe(3)
    usage.record('sub-claude1', 'claude', [five(13, T0 + 3 * HOUR)], { used: 1, limit: 2, currency: 'EUR', decimals: 2 })
    expect(heard).toBe(4)
    stop()
    usage.record('sub-claude1', 'claude', [five(50)])
    expect(heard).toBe(4)
  })
})
