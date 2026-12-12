import { beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPlanUsage } from '../src/application/plan-usage.js'
import type { KnownUsage } from '../src/application/plan-usage.js'
import { filePlanUsageStore } from '../src/infrastructure/plan-usage-store.js'

// The last plan limits per sign-in, kept in one small file so they outlast a restart (infrastructure/plan-usage-store.ts).

const T0 = Date.parse('2026-12-12T08:00:00Z')
const KNOWN: KnownUsage = {
  windows: [{ key: 'seven_day', minutes: 10080, model: null, usedPercent: 85, resetsAt: T0 + 3_600_000 }],
  extra: { used: 250, limit: 14000, currency: 'EUR', decimals: 2 },
  at: T0,
  reported: { seven_day: T0 },
}

let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cockpit-plan-usage-test-'))
  file = join(dir, 'plan-usage.json')
})

describe('the plan usage file', () => {
  it('keeps what it is given, owner-only, written whole', () => {
    filePlanUsageStore(file).save({ 'sub-claude1': KNOWN })
    expect(filePlanUsageStore(file).load()).toEqual({ 'sub-claude1': KNOWN })
    expect(readdirSync(dir)).toEqual(['plan-usage.json'])
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('is empty when there is none, or it cannot be read', () => {
    expect(filePlanUsageStore(file).load()).toEqual({})
    writeFileSync(file, '{ not json')
    expect(filePlanUsageStore(file).load()).toEqual({})
    writeFileSync(file, '[1, 2]')
    expect(filePlanUsageStore(file).load()).toEqual({})
  })

  it('leaves out an entry it does not understand, and keeps the others', () => {
    writeFileSync(file, JSON.stringify({
      'sub-claude1': KNOWN,
      'sub-broken1': { windows: 'x', at: T0 },
      'sub-nowhen1': { ...KNOWN, at: 'yesterday' },
      'sub-oddwin1': { ...KNOWN, windows: [{ key: 'five_hour', usedPercent: 'lots' }, KNOWN.windows[0]], extra: { used: 1 } },
    }))
    expect(filePlanUsageStore(file).load()).toEqual({
      'sub-claude1': KNOWN,
      'sub-oddwin1': { windows: KNOWN.windows, at: T0, reported: KNOWN.reported },
    })
  })
})

describe('the plan usage across a restart', () => {
  const SUBS = [
    { id: 'sub-claude1', cli: 'claude' as const, kind: 'signin' as const },
    { id: 'sub-codex01', cli: 'codex' as const, kind: 'signin' as const },
  ]

  it('shows after a restart what the sessions reported before it', () => {
    const before = createPlanUsage({ subscriptions: { list: () => SUBS }, now: () => T0, store: filePlanUsageStore(file) })
    before.record('sub-claude1', 'claude', KNOWN.windows, KNOWN.extra)
    const after = createPlanUsage({ subscriptions: { list: () => SUBS }, now: () => T0 + 1000, store: filePlanUsageStore(file) })
    expect(after.view()).toEqual(before.view())
    expect(after.view()[0]).toMatchObject({ subscriptionId: 'sub-claude1', asOf: T0, extra: KNOWN.extra, windows: [{ key: 'seven_day', usedPercent: 85 }] })
  })

  it('settles a reset that passed while it was down', () => {
    createPlanUsage({ subscriptions: { list: () => SUBS }, now: () => T0, store: filePlanUsageStore(file) }).record('sub-claude1', 'claude', KNOWN.windows)
    const after = createPlanUsage({ subscriptions: { list: () => SUBS }, now: () => T0 + 2 * 3_600_000, store: filePlanUsageStore(file) })
    expect(after.view()[0].windows[0]).toMatchObject({ usedPercent: 0, resetsAt: null })
  })

  it('forgets a subscription that is gone', () => {
    filePlanUsageStore(file).save({ 'sub-claude1': KNOWN, 'sub-gone0001': KNOWN })
    const store = filePlanUsageStore(file)
    const usage = createPlanUsage({ subscriptions: { list: () => SUBS }, now: () => T0, store })
    expect(usage.view().map((u) => u.subscriptionId)).toEqual(['sub-claude1'])
    usage.record('sub-codex01', 'codex', [{ key: 'primary', minutes: 43200, model: null, usedPercent: 4, resetsAt: null }])
    expect(Object.keys(filePlanUsageStore(file).load()).sort()).toEqual(['sub-claude1', 'sub-codex01'])
  })

  it('starts empty from a file it cannot read', () => {
    writeFileSync(file, 'garbage')
    const usage = createPlanUsage({ subscriptions: { list: () => SUBS }, now: () => T0, store: filePlanUsageStore(file) })
    expect(usage.view()).toEqual([])
    usage.record('sub-claude1', 'claude', KNOWN.windows)
    expect(existsSync(file)).toBe(true)
    expect(Object.keys(filePlanUsageStore(file).load())).toEqual(['sub-claude1'])
  })
})
