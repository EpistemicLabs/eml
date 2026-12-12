import type { ProviderId } from './agent-provider.js'
import type { SubscriptionKind } from './subscription.js'

/**
 * The plan limits of a subscription (Settings › Subscriptions & APIs, the cockpit's usage banner): the windows its
 * vendor counts usage in (5 hours, a week, a month), how full each is and when it resets. Only a browser sign-in
 * of Claude Code or Codex has them to read; sessions report them in this shape, never the vendor's.
 *
 * Domain layer: types and rules, no I/O.
 */

/** One window of a plan limit. `usedPercent` 0–100; `resetsAt` epoch ms, null when unknown. */
export interface UsageWindow {
  /** The vendor's name of the window ("five_hour", "seven_day_opus", "primary"): windows merge by it. */
  key: string
  /** Its length; null when the vendor does not say. */
  minutes: number | null
  /** The model a per-model window counts ("Opus"); null for one that counts every model. */
  model: string | null
  usedPercent: number
  resetsAt: number | null
}

/** What a plan spends beyond its limits this month, in the currency's minor units (cents). */
export interface ExtraUsage {
  used: number
  limit: number
  /** ISO 4217 ("EUR"). */
  currency: string
  /** Minor units per major one, as a power of ten (2: cents). */
  decimals: number
}

/** What a read of a subscription's usage got: its windows, and its extra usage when the vendor says. */
export interface PlanUsageReading {
  windows: UsageWindow[]
  extra?: ExtraUsage
}

export type UsageLevel = 'ok' | 'near' | 'reached'

export const WEEK_MINUTES = 7 * 24 * 60
const DAY_MINUTES = 24 * 60
const MONTH_MINUTES = 30 * DAY_MINUTES
export const NEAR_PERCENT = 80
export const REACHED_PERCENT = 100

/** Whether a subscription has plan limits to read: a browser sign-in of Claude Code or Codex. */
export function usageSupported(sub: { kind: SubscriptionKind; cli: ProviderId }): boolean {
  return sub.kind === 'signin' && (sub.cli === 'claude' || sub.cli === 'codex')
}

/** The windows of `last` with those of `next` over them, by key: a window `next` leaves out is kept. */
export function mergeWindows(last: readonly UsageWindow[], next: readonly UsageWindow[]): UsageWindow[] {
  const merged = new Map(last.map((w) => [w.key, w]))
  for (const w of next) merged.set(w.key, w)
  return [...merged.values()]
}

/** The windows as they stand at `now`: one whose reset has passed is empty again, its next reset unknown. */
export function settle(windows: readonly UsageWindow[], now: number): UsageWindow[] {
  return windows.map((w) => (w.resetsAt !== null && w.resetsAt <= now ? { ...w, usedPercent: 0, resetsAt: null } : w))
}

/** A window's name by its length ("5 hours", "Week", "Month", "2 days"), with its model for a per-model one. */
export function windowLabel(w: Pick<UsageWindow, 'minutes' | 'model'>): string {
  const length = lengthWords(w.minutes)
  return w.model ? `${length} · ${w.model}` : length
}

function lengthWords(minutes: number | null): string {
  if (minutes === null || minutes <= 0) return 'Limit'
  if (minutes === WEEK_MINUTES) return 'Week'
  if (minutes === MONTH_MINUTES) return 'Month'
  if (minutes % DAY_MINUTES === 0) return plural(minutes / DAY_MINUTES, 'day')
  return plural(Math.max(1, Math.round(minutes / 60)), 'hour')
}

const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`

/** Whether the banner speaks about a window: a week or longer. */
export function isLongWindow(w: Pick<UsageWindow, 'minutes'>): boolean {
  return w.minutes !== null && w.minutes >= WEEK_MINUTES
}

/** How close a percent is to the limit. */
export function levelOf(percent: number): UsageLevel {
  if (percent >= REACHED_PERCENT) return 'reached'
  if (percent >= NEAR_PERCENT) return 'near'
  return 'ok'
}

/** A percent as shown: whole, rounded down, so a window short of its limit never reads 100 %. */
export function roundedPercent(percent: number): number {
  // The vendors' fractions (0.29 × 100) land a hair below the whole number they mean.
  return Math.floor(percent + 1e-6)
}

/** The long window the banner speaks about: the fullest; null when there is none. */
export function worstLong(windows: readonly UsageWindow[]): UsageWindow | null {
  return windows.filter(isLongWindow).reduce<UsageWindow | null>((worst, w) => (worst === null || w.usedPercent > worst.usedPercent ? w : worst), null)
}
