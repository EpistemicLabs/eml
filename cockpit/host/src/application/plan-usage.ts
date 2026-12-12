import type { ProviderId } from '../domain/agent-provider.js'
import {
  isLongWindow, levelOf, mergeWindows, roundedPercent, settle, usageSupported, windowLabel,
  type ExtraUsage, type UsageLevel, type UsageWindow,
} from '../domain/plan-usage.js'
import type { Subscription } from '../domain/subscription.js'

/**
 * The plan limits of each browser sign-in (Settings › Subscriptions & APIs, the cockpit's usage banner;
 * domain/plan-usage.ts), as sessions report them: each reads them once as it starts, through its own process, then
 * reports every update (record). The cockpit never starts a process of its own for them, and the page reads nothing:
 * a sign-in no session ran on yet has nothing to show.
 */

/** A window as the page shows it. `usedPercent` whole, as shown; `long`: the banner speaks of it. */
export interface UsageWindowView {
  key: string
  label: string
  usedPercent: number
  resetsAt: number | null
  long: boolean
  level: UsageLevel
}

/** The plan limits of one browser sign-in as the page shows them, as of `asOf` (epoch ms, the last report). */
export interface SubscriptionUsage {
  subscriptionId: string
  asOf: number
  windows: UsageWindowView[]
  extra?: ExtraUsage
}

export interface PlanUsageDeps {
  subscriptions: { list(): ReadonlyArray<Pick<Subscription, 'id' | 'cli' | 'kind'>> }
  now: () => number
}

export interface PlanUsage {
  /** What a session on the subscription reported; ignored for one without plan limits or of another CLI. */
  record(subscriptionId: string | null, cli: ProviderId, windows: UsageWindow[], extra?: ExtraUsage): void
  /** Each browser sign-in a session reported on. */
  view(): SubscriptionUsage[]
  /** Called when what the page shows changed; returns the unsubscribe. */
  onChange(listener: () => void): () => void
}

/** What is known of one sign-in: its windows, its extra usage, when it was last reported, and when each window was. */
export interface KnownUsage {
  windows: UsageWindow[]
  extra?: ExtraUsage
  at: number
  reported: Record<string, number>
}

const windowView = (w: UsageWindow): UsageWindowView => ({
  key: w.key, label: windowLabel(w), usedPercent: roundedPercent(w.usedPercent), resetsAt: w.resetsAt, long: isLongWindow(w), level: levelOf(w.usedPercent),
})

/** What a change is told by: what the page shows, without the time it was reported. */
const shownOf = (views: SubscriptionUsage[]): string =>
  JSON.stringify(views.map((u) => [u.subscriptionId, u.windows.map((w) => [w.key, w.usedPercent, w.resetsAt]), u.extra ?? null]))

export function createPlanUsage(deps: PlanUsageDeps): PlanUsage {
  const known = new Map<string, KnownUsage>()
  const listeners = new Set<() => void>()

  const view = (): SubscriptionUsage[] => {
    const now = deps.now()
    return deps.subscriptions.list().filter(usageSupported).flatMap((sub) => {
      const entry = known.get(sub.id)
      if (!entry) return []
      return [{
        subscriptionId: sub.id, asOf: entry.at,
        windows: settle(entry.windows, now).map(windowView),
        ...(entry.extra ? { extra: entry.extra } : {}),
      }]
    })
  }

  let shown = shownOf(view())
  const changed = () => {
    let now: string
    try {
      now = shownOf(view())
    } catch {
      return
    }
    if (now === shown) return
    shown = now
    for (const listener of listeners) {
      // A listener's failure is its own: the others still hear it.
      try { listener() } catch { /* its own */ }
    }
  }

  return {
    record(subscriptionId, cli, windows, extra) {
      const sub = subscriptionId ? deps.subscriptions.list().find((s) => s.id === subscriptionId) : undefined
      if (!sub || sub.cli !== cli || !usageSupported(sub)) return
      const last = known.get(sub.id)
      const at = deps.now()
      const reported = { ...last?.reported }
      for (const w of windows) reported[w.key] = at
      // The extra usage is replaced only by a report that carries it.
      const kept = extra ?? last?.extra
      known.set(sub.id, { windows: mergeWindows(last?.windows ?? [], windows), at, reported, ...(kept ? { extra: kept } : {}) })
      changed()
    },
    view,
    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
