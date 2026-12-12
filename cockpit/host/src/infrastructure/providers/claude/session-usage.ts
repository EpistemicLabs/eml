import type { PlanUsageReading } from '../../../domain/plan-usage.js'
import { claudeReadWindows } from './plan-usage.js'

/**
 * The plan limits a Claude chat session reads once as it starts, on its own Query (sdk-runtime.ts): no process of its
 * own, no prompt, nothing spent of the plan. After that the session's rate_limit_events keep them up to date.
 *
 * The read is the SDK's experimental one: this is the only place that names it. A Claude Code without it, a refusal or
 * no answer in time is no reading (null), never an error.
 */

export const USAGE_METHOD = 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET'
const READ_TIMEOUT_MS = 15_000

/** What the read needs of a session's Query: the read itself, absent in a Claude Code without it. */
export interface UsageSource {
  [USAGE_METHOD]?: (opts: { skipBehaviors: boolean }) => Promise<unknown>
}

/** The plan limits and extra usage of the sign-in the session runs on; null when Claude Code has none to say in time. */
export async function readSessionUsage(source: UsageSource, timeoutMs = READ_TIMEOUT_MS): Promise<PlanUsageReading | null> {
  let timer: NodeJS.Timeout | undefined
  try {
    const read = source[USAGE_METHOD]
    if (typeof read !== 'function') return null
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs) })
    // Without the transcripts' scan: only the plan's limits are wanted.
    const answer = await Promise.race([read.call(source, { skipBehaviors: true }), timeout])
    return claudeReadWindows(answer)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
