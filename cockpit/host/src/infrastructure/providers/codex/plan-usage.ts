import type { UsageWindow } from '../../../domain/plan-usage.js'

/**
 * Codex's plan limits in the domain's shape (domain/plan-usage.ts): its rate-limit snapshot, as
 * `account/rateLimits/read` answers it and `account/rateLimits/updated` updates it. An update is sparse: what it
 * leaves out or sends as null keeps the last value (the protocol's AccountRateLimitsUpdatedNotification). Tolerant of
 * anything it is handed: it reads only the windows, and a window without its percent is left out.
 * Codex meters more than one limit (`limitId`): only the main one counts, the one a read names (else "codex"); an update
 * of another limit is left out, so it never overwrites the main one's windows.
 * As in codex-cli 0.172.0 (`codex app-server generate-ts`: RateLimitSnapshot, RateLimitWindow).
 */

/** A window as Codex sends it: resetsAt in unix seconds. */
export interface CodexWindow {
  usedPercent: number | null
  windowDurationMins: number | null
  resetsAt: number | null
}

/** The windows of a snapshot, as far as they are known, and the limit they are of. */
export interface CodexSnapshot {
  limitId: string
  primary: CodexWindow | null
  secondary: CodexWindow | null
}

const KEYS = ['primary', 'secondary'] as const
const MAIN_LIMIT = 'codex'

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

/**
 * The last snapshot with a (sparse) one over it, field by field; `last` null: the first. A `read` names the main limit;
 * an `update` of another limit than the main one leaves the snapshot as it was.
 */
export function mergeSnapshot(last: CodexSnapshot | null, sparse: unknown, from: 'read' | 'update' = 'update'): CodexSnapshot {
  const given = isObject(sparse) ? sparse : {}
  const named = typeof given.limitId === 'string' && given.limitId ? given.limitId : null
  const main = last?.limitId ?? MAIN_LIMIT
  const limitId = from === 'read' ? named ?? main : main
  if (named !== null && named !== limitId) return last ?? { limitId, primary: null, secondary: null }
  return { limitId, primary: mergeWindow(last?.primary ?? null, given.primary), secondary: mergeWindow(last?.secondary ?? null, given.secondary) }
}

/** The windows of a snapshot, by primary and secondary. */
export function codexWindows(snapshot: CodexSnapshot): UsageWindow[] {
  return KEYS.flatMap((key) => {
    const window = snapshot[key]
    if (!window || window.usedPercent === null) return []
    return [{ key, minutes: window.windowDurationMins, model: null, usedPercent: window.usedPercent, resetsAt: window.resetsAt === null ? null : window.resetsAt * 1000 }]
  })
}
