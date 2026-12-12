import { describe, expect, it } from 'vitest'
import {
  isLongWindow, levelOf, mergeWindows, roundedPercent, settle, usageSupported, windowLabel, worstLong, type UsageWindow,
} from '../src/domain/plan-usage.js'

// The plan-limit windows of a subscription (domain/plan-usage.ts): labels, levels, merging and settling.

const window = (over: Partial<UsageWindow> = {}): UsageWindow => ({ key: 'five_hour', minutes: 300, model: null, usedPercent: 10, resetsAt: null, ...over })

describe('a usage window', () => {
  it('is labelled by its length, a per-model one with its model', () => {
    expect(windowLabel(window({ minutes: 300 }))).toBe('5 hours')
    expect(windowLabel(window({ minutes: 10080 }))).toBe('Week')
    expect(windowLabel(window({ minutes: 43200 }))).toBe('Month')
    expect(windowLabel(window({ minutes: 1440 }))).toBe('1 day')
    expect(windowLabel(window({ minutes: 2880 }))).toBe('2 days')
    expect(windowLabel(window({ minutes: 60 }))).toBe('1 hour')
    expect(windowLabel(window({ minutes: 100 }))).toBe('2 hours')
    expect(windowLabel(window({ minutes: null }))).toBe('Limit')
    expect(windowLabel(window({ minutes: 10080, model: 'Opus' }))).toBe('Week · Opus')
  })

  it('is long from a week on', () => {
    expect(isLongWindow(window({ minutes: 300 }))).toBe(false)
    expect(isLongWindow(window({ minutes: 10080 }))).toBe(true)
    expect(isLongWindow(window({ minutes: 43200 }))).toBe(true)
    expect(isLongWindow(window({ minutes: null }))).toBe(false)
  })

  it('is near its limit from 80 % and reached at 100 %', () => {
    expect(levelOf(79)).toBe('ok')
    expect(levelOf(80)).toBe('near')
    expect(levelOf(99.6)).toBe('near')
    expect(levelOf(100)).toBe('reached')
    expect(levelOf(120)).toBe('reached')
  })

  it('shows its percent rounded down, so a window short of its limit never reads 100 %', () => {
    expect(roundedPercent(99.6)).toBe(99)
    expect(roundedPercent(0.29 * 100)).toBe(29)
    expect(roundedPercent(100)).toBe(100)
  })
})

describe('the windows of a subscription', () => {
  it('settle: a window whose reset has passed is empty again, and its reset unknown', () => {
    const now = 1_000_000
    expect(settle([window({ usedPercent: 90, resetsAt: now }), window({ key: 'seven_day', usedPercent: 40, resetsAt: now + 1 })], now)).toEqual([
      window({ usedPercent: 0, resetsAt: null }),
      window({ key: 'seven_day', usedPercent: 40, resetsAt: now + 1 }),
    ])
  })

  it('merge by key: a newer one replaces, one the update leaves out is kept', () => {
    const last = [window({ key: 'five_hour', usedPercent: 5 }), window({ key: 'seven_day', minutes: 10080, usedPercent: 20 })]
    const next = [window({ key: 'five_hour', usedPercent: 7 }), window({ key: 'seven_day_opus', minutes: 10080, model: 'Opus', usedPercent: 1 })]
    expect(mergeWindows(last, next)).toEqual([
      window({ key: 'five_hour', usedPercent: 7 }),
      window({ key: 'seven_day', minutes: 10080, usedPercent: 20 }),
      window({ key: 'seven_day_opus', minutes: 10080, model: 'Opus', usedPercent: 1 }),
    ])
  })

  it('the banner speaks about the fullest long window, never the 5-hour one', () => {
    const five = window({ usedPercent: 100 })
    const week = window({ key: 'seven_day', minutes: 10080, usedPercent: 60 })
    const opus = window({ key: 'seven_day_opus', minutes: 10080, model: 'Opus', usedPercent: 85 })
    expect(worstLong([five, week, opus])).toEqual(opus)
    expect(worstLong([five])).toBeNull()
  })
})

describe('which subscriptions have plan limits to show', () => {
  it('only a browser sign-in of Claude Code or Codex', () => {
    expect(usageSupported({ kind: 'signin', cli: 'claude' })).toBe(true)
    expect(usageSupported({ kind: 'signin', cli: 'codex' })).toBe(true)
    expect(usageSupported({ kind: 'token', cli: 'claude' })).toBe(false)
    expect(usageSupported({ kind: 'api', cli: 'claude' })).toBe(false)
    expect(usageSupported({ kind: 'api', cli: 'codex' })).toBe(false)
    expect(usageSupported({ kind: 'signin', cli: 'qwen' })).toBe(false)
    expect(usageSupported({ kind: 'api', cli: 'qwen' })).toBe(false)
  })
})
