import { describe, expect, it } from 'vitest'
import { claudeEventWindows, claudeReadWindows } from '../src/infrastructure/providers/claude/plan-usage.js'

/**
 * Claude Code's plan limits in the domain's shape (infrastructure/providers/claude/plan-usage.ts): from a session's
 * rate_limit_event and from the usage read. The payloads are shaped as Claude Code sends them; the numbers are made up.
 */

// A rate_limit_event's rate_limit_info as Claude Code sends it: utilization 0–1, resets in unix seconds.
const EVENT = {
  status: 'allowed', resetsAt: 1797058800, rateLimitType: 'five_hour', overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false,
  unifiedWindows: {
    five_hour: { utilization: 0.02, resetsAt: 1797058800, status: 'allowed' },
    seven_day: { utilization: 0.29, resetsAt: 1797541200, status: 'allowed' },
  },
}

describe('a session\'s rate_limit_event', () => {
  it('gives every window it names, in percent and epoch ms', () => {
    expect(claudeEventWindows(EVENT)).toEqual([
      { key: 'five_hour', minutes: 300, model: null, usedPercent: 2, resetsAt: 1797058800_000 },
      { key: 'seven_day', minutes: 10080, model: null, usedPercent: 29, resetsAt: 1797541200_000 },
    ])
  })

  it('without its windows, gives the one window it is about', () => {
    expect(claudeEventWindows({ status: 'allowed_warning', rateLimitType: 'seven_day_opus', utilization: 0.85, resetsAt: 1797541200 })).toEqual([
      { key: 'seven_day_opus', minutes: 10080, model: 'Opus', usedPercent: 85, resetsAt: 1797541200_000 },
    ])
    // Nothing says how full it is: no window.
    expect(claudeEventWindows({ status: 'allowed', rateLimitType: 'five_hour', resetsAt: 1797058800 })).toEqual([])
  })

  it('skips windows it does not know the length of', () => {
    expect(claudeEventWindows({
      unifiedWindows: { overage: { utilization: 0.5, resetsAt: 1 }, seven_day_overage_included: { utilization: 0.5, resetsAt: 1 }, seven_day_sonnet: { utilization: 0.1, resetsAt: null } },
    })).toEqual([{ key: 'seven_day_sonnet', minutes: 10080, model: 'Sonnet', usedPercent: 10, resetsAt: null }])
    expect(claudeEventWindows({ rateLimitType: 'overage', utilization: 0.4, resetsAt: 1 })).toEqual([])
  })

  it('gives nothing for anything else', () => {
    for (const garbage of [null, undefined, 'x', 42, [], {}, { unifiedWindows: 'x' }, { unifiedWindows: { five_hour: { utilization: 'a' } } }]) {
      expect(claudeEventWindows(garbage)).toEqual([])
    }
  })
})

// The answer of the usage read as Claude Code gives it: utilization 0–100, resets as ISO times; the rest left out here.
const READ = {
  session: { total_cost_usd: 0 },
  subscription_type: 'max',
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 2, resets_at: '2026-12-12T07:00:00.348375+00:00', codename_extra: true },
    seven_day: { utilization: 41, resets_at: '2026-12-17T21:00:00+00:00' },
    seven_day_opus: null,
    seven_day_sonnet: { utilization: 5, resets_at: null },
    seven_day_oauth_apps: { utilization: 90, resets_at: '2026-12-17T21:00:00+00:00' },
    some_codename_window: { utilization: 99, resets_at: '2026-12-17T21:00:00+00:00' },
    extra_usage: { is_enabled: false, monthly_limit: 14000, used_credits: 0, utilization: 0, currency: 'EUR', decimal_places: 2, disabled_reason: 'out_of_credits', user_disabled: false },
  },
}

describe('the usage read', () => {
  it('gives the windows it knows, in percent and epoch ms, and the month\'s extra usage', () => {
    expect(claudeReadWindows(READ)).toEqual({
      windows: [
        { key: 'five_hour', minutes: 300, model: null, usedPercent: 2, resetsAt: Date.parse('2026-12-12T07:00:00.348Z') },
        { key: 'seven_day', minutes: 10080, model: null, usedPercent: 41, resetsAt: Date.parse('2026-12-17T21:00:00Z') },
        { key: 'seven_day_sonnet', minutes: 10080, model: 'Sonnet', usedPercent: 5, resetsAt: null },
      ],
      extra: { used: 0, limit: 14000, currency: 'EUR', decimals: 2 },
    })
  })

  it('gives no extra usage without a monthly limit', () => {
    const limits = READ.rate_limits
    expect(claudeReadWindows({ ...READ, rate_limits: { ...limits, extra_usage: { ...limits.extra_usage, monthly_limit: null } } })).not.toHaveProperty('extra')
    expect(claudeReadWindows({ ...READ, rate_limits: { ...limits, extra_usage: null } })).not.toHaveProperty('extra')
    const { extra_usage: _left, ...without } = limits
    expect(claudeReadWindows({ ...READ, rate_limits: without })).not.toHaveProperty('extra')
  })

  it('is nothing where the plan has no limits to read (a setup-token, an API)', () => {
    expect(claudeReadWindows({ ...READ, rate_limits_available: false, rate_limits: null })).toBeNull()
    expect(claudeReadWindows({ ...READ, rate_limits: null })).toBeNull()
    expect(claudeReadWindows(null)).toBeNull()
    expect(claudeReadWindows('x')).toBeNull()
  })
})
