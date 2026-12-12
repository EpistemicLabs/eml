import { describe, expect, it } from 'vitest'
import { createPlanUsage, FRESH_MS, type PlanUsageDeps, type PlanUsageReader } from '../src/application/plan-usage.js'
import type { PlanUsageReading, UsageWindow } from '../src/domain/plan-usage.js'

/**
 * The plan limits per subscription (application/plan-usage.ts) with a clock and a reader that are none: what sessions
 * report, what the idle reads of Claude Code sign-ins add (Codex is never read: its usage comes from its sessions),
 * and when the page hears of a change.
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

interface Fakes {
  clock: { now: number }
  reads: string[]
  answers: Map<string, PlanUsageReading | null>
  gate: { open: (() => void) | null; held: boolean }
}

function setup(over: Partial<PlanUsageDeps> = {}) {
  const fakes: Fakes = { clock: { now: T0 }, reads: [], answers: new Map(), gate: { open: null, held: false } }
  const reader: PlanUsageReader = async (id) => {
    fakes.reads.push(id)
    if (fakes.gate.held) await new Promise<void>((resolve) => { fakes.gate.open = resolve })
    return fakes.answers.has(id) ? fakes.answers.get(id) ?? null : null
  }
  const usage = createPlanUsage({
    subscriptions: { list: () => SUBS },
    readers: { claude: reader },
    now: () => fakes.clock.now,
    ...over,
  })
  return { usage, fakes }
}

const of = (usage: ReturnType<typeof setup>['usage'], id: string) => usage.view().find((u) => u.subscriptionId === id)

describe('what sessions report', () => {
  it('is kept per browser sign-in, and shown with its label, level and whether the banner speaks of it', () => {
    const { usage } = setup()
    usage.record('sub-claude1', 'claude', [five(12), week(85)])
    expect(of(usage, 'sub-claude1')).toEqual({
      subscriptionId: 'sub-claude1', state: 'known', asOf: T0,
      windows: [
        { key: 'five_hour', label: '5 hours', usedPercent: 12, resetsAt: T0 + 2 * HOUR, long: false, level: 'ok' },
        { key: 'seven_day', label: 'Week', usedPercent: 85, resetsAt: T0 + 72 * HOUR, long: true, level: 'near' },
      ],
    })
  })

  it('is ignored for a setup-token, an API, an unknown subscription or another CLI\'s', () => {
    const { usage } = setup()
    usage.record('sub-token01', 'claude', [five(1)])
    usage.record('sub-api0001', 'codex', [five(1)])
    usage.record('sub-gone0001', 'claude', [five(1)])
    usage.record('sub-claude1', 'codex', [five(1)])
    usage.record(null, 'claude', [five(1)])
    expect(usage.view().map((u) => u.subscriptionId)).toEqual(['sub-claude1', 'sub-claude2', 'sub-codex01'])
    expect(usage.view().every((u) => u.state === 'unread' && u.windows.length === 0 && u.asOf === null)).toBe(true)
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
    const { usage, fakes } = setup()
    usage.record('sub-claude1', 'claude', [five(100), week(50)])
    fakes.clock.now = T0 + 3 * HOUR
    expect(of(usage, 'sub-claude1')?.windows).toEqual([
      { key: 'five_hour', label: '5 hours', usedPercent: 0, resetsAt: null, long: false, level: 'ok' },
      { key: 'seven_day', label: 'Week', usedPercent: 50, resetsAt: T0 + 72 * HOUR, long: true, level: 'ok' },
    ])
  })
})

describe('the idle reads', () => {
  it('read what is not fresh, and nothing that is', async () => {
    const { usage, fakes } = setup()
    fakes.answers.set('sub-claude1', { windows: [five(3)] })
    fakes.answers.set('sub-claude2', { windows: [week(4)] })
    usage.record('sub-claude1', 'claude', [five(2)])
    fakes.clock.now = T0 + FRESH_MS - 1
    await usage.refreshIdle()
    expect(fakes.reads).toEqual(['sub-claude2'])
    expect(of(usage, 'sub-claude2')).toMatchObject({ state: 'known', asOf: T0 + FRESH_MS - 1, windows: [{ key: 'seven_day', label: 'Week', usedPercent: 4, long: true }] })
    fakes.clock.now = T0 + FRESH_MS
    await usage.refreshIdle()
    expect(fakes.reads).toEqual(['sub-claude2', 'sub-claude1'])
    expect(of(usage, 'sub-claude1')?.windows[0].usedPercent).toBe(3)
  })

  it('never read a Codex sign-in: what its sessions reported stays, and one none reported stays unread', async () => {
    const { usage, fakes } = setup()
    await usage.refreshIdle()
    expect(of(usage, 'sub-codex01')).toMatchObject({ state: 'unread', asOf: null, windows: [] })
    usage.record('sub-codex01', 'codex', [month(20)])
    fakes.clock.now = T0 + 10 * FRESH_MS
    await usage.refreshIdle()
    expect(fakes.reads).not.toContain('sub-codex01')
    expect(of(usage, 'sub-codex01')).toMatchObject({ state: 'known', asOf: T0, windows: [{ usedPercent: 20 }] })
  })

  it('a read with nothing to say makes it unavailable, and keeps what was known', async () => {
    const { usage, fakes } = setup()
    usage.record('sub-claude1', 'claude', [week(30)])
    fakes.clock.now = T0 + 2 * FRESH_MS
    await usage.refreshIdle()
    expect(of(usage, 'sub-claude1')).toMatchObject({ state: 'unavailable', asOf: T0, windows: [{ key: 'seven_day', usedPercent: 30 }] })
    expect(of(usage, 'sub-claude2')).toMatchObject({ state: 'unavailable', asOf: null, windows: [] })
  })

  it('carry a plan\'s extra usage', async () => {
    const { usage, fakes } = setup()
    fakes.answers.set('sub-claude1', { windows: [five(1)], extra: { used: 250, limit: 14000, currency: 'EUR', decimals: 2 } })
    await usage.refreshIdle()
    expect(of(usage, 'sub-claude1')?.extra).toEqual({ used: 250, limit: 14000, currency: 'EUR', decimals: 2 })
  })

  it('run one at a time, and a sign-in read already is not read again', async () => {
    const { usage, fakes } = setup()
    fakes.gate.held = true
    const first = usage.refreshIdle()
    const second = usage.refreshIdle()
    await new Promise((resolve) => setImmediate(resolve))
    expect(fakes.reads).toEqual(['sub-claude1'])
    while (fakes.gate.open) {
      const open = fakes.gate.open
      fakes.gate.open = null
      open()
      await new Promise((resolve) => setImmediate(resolve))
    }
    await Promise.all([first, second])
    expect(fakes.reads).toEqual(['sub-claude1', 'sub-claude2'])
  })

  it('keep what a session reported while the read ran, and add only the windows it did not report', async () => {
    const { usage, fakes } = setup()
    fakes.gate.held = true
    fakes.answers.set('sub-claude1', { windows: [five(10), week(30)] })
    const reading = usage.refreshIdle()
    await new Promise((resolve) => setImmediate(resolve))
    expect(fakes.reads).toEqual(['sub-claude1'])
    usage.record('sub-claude1', 'claude', [five(50)])
    fakes.gate.held = false
    fakes.gate.open?.()
    await reading
    expect(of(usage, 'sub-claude1')?.windows.map((w) => [w.key, w.usedPercent])).toEqual([['five_hour', 50], ['seven_day', 30]])
  })

  it('go on after a read that failed', async () => {
    let fail = true
    const reads: string[] = []
    const flaky: PlanUsageReader = async (id) => {
      reads.push(id)
      if (fail) throw new Error('gone')
      return { windows: [five(4)] }
    }
    const { usage, fakes } = setup({ readers: { claude: flaky } })
    await usage.refreshIdle()
    fail = false
    fakes.clock.now = T0 + 2 * FRESH_MS
    await usage.refreshIdle()
    expect(reads.filter((id) => id === 'sub-claude1')).toEqual(['sub-claude1', 'sub-claude1'])
    expect(of(usage, 'sub-claude1')).toMatchObject({ state: 'known', windows: [{ usedPercent: 4 }] })
  })

  it('a reader that fails is a read with nothing to say', async () => {
    const failing: PlanUsageReader = async () => { throw new Error('gone') }
    const { usage } = setup({ readers: { claude: failing } })
    await usage.refreshIdle()
    expect(of(usage, 'sub-claude1')?.state).toBe('unavailable')
    // Codex is never read: nothing changes.
    expect(of(usage, 'sub-codex01')?.state).toBe('unread')
  })
})

describe('the page hears', () => {
  it('even when one listener throws: the others hear it, and the reads go on', async () => {
    const { usage, fakes } = setup()
    let heard = 0
    usage.onChange(() => { throw new Error('a broken listener') })
    usage.onChange(() => { heard += 1 })
    fakes.answers.set('sub-claude1', { windows: [five(3)] })
    expect(() => usage.record('sub-codex01', 'codex', [month(1)])).not.toThrow()
    await usage.refreshIdle()
    // The Codex report, the first sign-in read, the second one with nothing to say.
    expect(heard).toBe(3)
    fakes.clock.now = T0 + 2 * FRESH_MS
    fakes.answers.set('sub-claude1', { windows: [five(9)] })
    await usage.refreshIdle()
    expect(fakes.reads.filter((id) => id === 'sub-claude1')).toHaveLength(2)
    expect(of(usage, 'sub-claude1')?.windows[0].usedPercent).toBe(9)
  })

  it('only of a change it would show', async () => {
    const { usage, fakes } = setup()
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
    fakes.answers.set('sub-claude2', null)
    await usage.refreshIdle()
    expect(heard).toBe(4)
    stop()
    usage.record('sub-claude1', 'claude', [five(50)])
    expect(heard).toBe(4)
  })
})
