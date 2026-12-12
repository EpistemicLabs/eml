import type { ExtraUsage, PlanUsageReading, UsageWindow } from '../../../domain/plan-usage.js'

/**
 * Claude Code's plan limits in the domain's shape (domain/plan-usage.ts), from what it sends: a session's
 * rate_limit_event, and the answer of the usage read a session makes as it starts (session-usage.ts). Tolerant of
 * anything it is handed: it reads only the documented fields, and a window it does not know the length of is left out.
 *
 *   rate_limit_event  utilization 0–1, resetsAt in unix seconds; `unifiedWindows` (not in the SDK's types) names every
 *                     window, else the event names the one it is about (rateLimitType)
 *   usage read        utilization 0–100, resets_at an ISO time; rate_limits.extra_usage in the currency's minor units
 */

/** The windows Claude Code names whose length is known, with the model a per-model one counts. */
const WINDOWS: Record<string, { minutes: number; model: string | null }> = {
  five_hour: { minutes: 300, model: null },
  seven_day: { minutes: 10080, model: null },
  seven_day_opus: { minutes: 10080, model: 'Opus' },
  seven_day_sonnet: { minutes: 10080, model: 'Sonnet' },
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

// A fraction in percent, to the hundredth: 0.29 is 29, not 28.999….
const percentOf = (fraction: number): number => Math.round(fraction * 10_000) / 100

function eventWindow(key: string, utilization: unknown, resetsAt: unknown): UsageWindow | null {
  const known = WINDOWS[key]
  if (!known || !isNumber(utilization)) return null
  return { key, ...known, usedPercent: percentOf(utilization), resetsAt: isNumber(resetsAt) ? resetsAt * 1000 : null }
}

/** The windows a session's rate_limit_event names (its rate_limit_info); none for anything else. */
export function claudeEventWindows(info: unknown): UsageWindow[] {
  if (!isObject(info)) return []
  if (isObject(info.unifiedWindows)) {
    return Object.entries(info.unifiedWindows).flatMap(([key, value]) => {
      const window = isObject(value) ? eventWindow(key, value.utilization, value.resetsAt) : null
      return window ? [window] : []
    })
  }
  const window = typeof info.rateLimitType === 'string' ? eventWindow(info.rateLimitType, info.utilization, info.resetsAt) : null
  return window ? [window] : []
}

function readWindow(key: string, value: unknown): UsageWindow | null {
  const known = WINDOWS[key]
  if (!known || !isObject(value) || !isNumber(value.utilization)) return null
  const resetsAt = typeof value.resets_at === 'string' ? Date.parse(value.resets_at) : NaN
  return { key, ...known, usedPercent: value.utilization, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt }
}

function extraOf(value: unknown): ExtraUsage | null {
  if (!isObject(value) || !isNumber(value.monthly_limit) || typeof value.currency !== 'string' || !value.currency) return null
  return {
    used: isNumber(value.used_credits) ? value.used_credits : 0,
    limit: value.monthly_limit,
    currency: value.currency,
    decimals: isNumber(value.decimal_places) ? value.decimal_places : 2,
  }
}

/** What the usage read answered, in the domain's shape; null when the plan has no limits to read (a setup-token, an API). */
export function claudeReadWindows(response: unknown): PlanUsageReading | null {
  if (!isObject(response) || response.rate_limits_available === false || !isObject(response.rate_limits)) return null
  const limits = response.rate_limits
  const windows = Object.keys(WINDOWS).flatMap((key) => {
    const window = readWindow(key, limits[key])
    return window ? [window] : []
  })
  const extra = extraOf(response.rate_limits.extra_usage)
  return extra ? { windows, extra } : { windows }
}
