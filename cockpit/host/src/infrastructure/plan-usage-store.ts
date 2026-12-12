import * as fs from 'node:fs'
import * as path from 'node:path'
import type { KnownUsage, PlanUsageStore } from '../application/plan-usage.js'
import type { ExtraUsage, UsageWindow } from '../domain/plan-usage.js'

/**
 * plan-usage.json: the last plan limits each browser sign-in's sessions reported (application/plan-usage.ts), by
 * subscription id, so they outlast a restart. Written whole (a temp file, then renamed), owner-only. Read tolerantly:
 * a missing or unreadable file is empty, and an entry or window it does not understand is left out. Nothing here is
 * secret: percentages, reset times and the month's extra spend.
 */

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const numberOrNull = (value: unknown): value is number | null => value === null || isNumber(value)

function windowOf(value: unknown): UsageWindow | null {
  if (!isObject(value) || typeof value.key !== 'string' || !isNumber(value.usedPercent)) return null
  if (!numberOrNull(value.minutes) || !numberOrNull(value.resetsAt) || !(value.model === null || typeof value.model === 'string')) return null
  return { key: value.key, minutes: value.minutes, model: value.model, usedPercent: value.usedPercent, resetsAt: value.resetsAt }
}

function extraOf(value: unknown): ExtraUsage | null {
  if (!isObject(value) || !isNumber(value.used) || !isNumber(value.limit) || typeof value.currency !== 'string' || !isNumber(value.decimals)) return null
  return { used: value.used, limit: value.limit, currency: value.currency, decimals: value.decimals }
}

function knownOf(value: unknown): KnownUsage | null {
  if (!isObject(value) || !Array.isArray(value.windows) || !isNumber(value.at)) return null
  const windows = value.windows.map(windowOf).filter((w): w is UsageWindow => w !== null)
  const reported = Object.fromEntries(Object.entries(isObject(value.reported) ? value.reported : {}).filter((entry): entry is [string, number] => isNumber(entry[1])))
  const extra = extraOf(value.extra)
  return { windows, at: value.at, reported, ...(extra ? { extra } : {}) }
}

export function filePlanUsageStore(file: string): PlanUsageStore {
  return {
    load() {
      let parsed: unknown = null
      try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* none yet, or unreadable: start empty */ }
      if (!isObject(parsed)) return {}
      return Object.fromEntries(Object.entries(parsed).flatMap(([id, value]) => {
        const known = knownOf(value)
        return known ? [[id, known]] : []
      }))
    },
    save(all) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 })
      fs.renameSync(`${file}.tmp`, file)
    },
  }
}
