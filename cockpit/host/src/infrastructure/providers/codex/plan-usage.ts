import type { UsageWindow } from '../../../domain/plan-usage.js'

/**
 * Codex's plan limits in the domain's shape (domain/plan-usage.ts): its rate-limit snapshot, as
 * `account/rateLimits/read` answers it and `account/rateLimits/updated` updates it. An update is sparse: what it
 * leaves out or sends as null keeps the last value (the protocol's AccountRateLimitsUpdatedNotification). Tolerant of
 * anything it is handed: it reads only the windows, and a window without its percent is left out.
 * As in codex-cli 0.172.0 (`codex app-server generate-ts`: RateLimitSnapshot, RateLimitWindow).
 */

/** A window as Codex sends it: resetsAt in unix seconds. */
export interface CodexWindow {
  usedPercent: number | null
  windowDurationMins: number | null
  resetsAt: number | null
}

/** The windows of a snapshot, as far as they are known. */
export interface CodexSnapshot {
  primary: CodexWindow | null
  secondary: CodexWindow | null
}

const KEYS = ['primary', 'secondary'] as const

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const numberOr = (value: unknown, last: number | null): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : last)

function mergeWindow(last: CodexWindow | null, sparse: unknown): CodexWindow | null {
  if (!isObject(sparse)) return last
  return {
    usedPercent: numberOr(sparse.usedPercent, last?.usedPercent ?? null),
    windowDurationMins: numberOr(sparse.windowDurationMins, last?.windowDurationMins ?? null),
    resetsAt: numberOr(sparse.resetsAt, last?.resetsAt ?? null),
  }
}

/** The last snapshot with a (sparse) one over it, field by field; `last` null: the first. */
export function mergeSnapshot(last: CodexSnapshot | null, sparse: unknown): CodexSnapshot {
  const given = isObject(sparse) ? sparse : {}
  return { primary: mergeWindow(last?.primary ?? null, given.primary), secondary: mergeWindow(last?.secondary ?? null, given.secondary) }
}

/** The windows of a snapshot, by primary and secondary. */
export function codexWindows(snapshot: CodexSnapshot): UsageWindow[] {
  return KEYS.flatMap((key) => {
    const window = snapshot[key]
    if (!window || window.usedPercent === null) return []
    return [{ key, minutes: window.windowDurationMins, model: null, usedPercent: window.usedPercent, resetsAt: window.resetsAt === null ? null : window.resetsAt * 1000 }]
  })
}
