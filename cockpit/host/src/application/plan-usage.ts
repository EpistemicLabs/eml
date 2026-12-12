import type { ProviderId } from '../domain/agent-provider.js'
import {
  isLongWindow, levelOf, mergeWindows, roundedPercent, settle, usageSupported, windowLabel,
  type ExtraUsage, type PlanUsageReading, type UsageLevel, type UsageWindow,
} from '../domain/plan-usage.js'
import type { Subscription } from '../domain/subscription.js'

/**
 * The plan limits of each browser sign-in (Settings › Subscriptions & APIs, the cockpit's usage banner;
 * domain/plan-usage.ts). Sessions report them as they run (record); for a Claude Code sign-in no session reported
 * lately, Settings asks for an idle read (refreshIdle), one at a time. A Codex sign-in is never read: its usage comes
 * from its sessions only, as the cockpit never starts a Codex process of its own in a sign-in's folder (its refresh
 * tokens are single-use, so two processes in one folder can sign each other out). Kept in memory only.
 */

/** How long a value counts as fresh: no idle read before, and Settings shows no "as of". */
export const FRESH_MS = 60_000

/** An idle read of a subscription's plan limits; null when there is nothing to read. */
export type PlanUsageReader = (subscriptionId: string) => Promise<PlanUsageReading | null>

/** A window as the page shows it. `usedPercent` whole, as shown; `long`: the banner speaks of it. */
export interface UsageWindowView {
  key: string
  label: string
  usedPercent: number
  resetsAt: number | null
  long: boolean
  level: UsageLevel
}

/**
 * The plan limits of one browser sign-in as the page shows them. `state`: known (`asOf` when, epoch ms), unavailable
 * (the last read had nothing to say; older windows may stay), unread (nothing yet).
 */
export interface SubscriptionUsage {
  subscriptionId: string
  state: 'known' | 'unavailable' | 'unread'
  asOf: number | null
  windows: UsageWindowView[]
  extra?: ExtraUsage
}

export interface PlanUsageDeps {
  subscriptions: { list(): ReadonlyArray<Pick<Subscription, 'id' | 'cli' | 'kind'>> }
  /** The idle read of a Claude Code sign-in: the only one there is (Codex's usage comes from its sessions). */
  readers: { claude?: PlanUsageReader }
  now: () => number
}

export interface PlanUsage {
  /** What a session on the subscription reported; ignored for one without plan limits or of another CLI. */
  record(subscriptionId: string | null, cli: ProviderId, windows: UsageWindow[], extra?: ExtraUsage): void
  view(): SubscriptionUsage[]
  /** Reads each Claude Code sign-in whose value is not fresh, one at a time; a sign-in read already is not read twice. */
  refreshIdle(): Promise<void>
  /** Called when what the page shows changed; returns the unsubscribe. */
  onChange(listener: () => void): () => void
}

interface Known {
  windows: UsageWindow[]
  extra?: ExtraUsage
  /** When the windows were last reported or read; null: never. */
  at: number | null
  state: SubscriptionUsage['state']
  source: 'session' | 'read'
  /** When a session last reported each window, by key: a read that started before it does not overwrite it. */
  reported: Map<string, number>
}

const windowView = (w: UsageWindow): UsageWindowView => ({
  key: w.key, label: windowLabel(w), usedPercent: roundedPercent(w.usedPercent), resetsAt: w.resetsAt, long: isLongWindow(w), level: levelOf(w.usedPercent),
})

/** What a change is told by: what the page shows, without the time it was read. */
const shownOf = (views: SubscriptionUsage[]): string =>
  JSON.stringify(views.map((u) => [u.subscriptionId, u.state, u.windows.map((w) => [w.key, w.usedPercent, w.resetsAt]), u.extra ?? null]))

export function createPlanUsage(deps: PlanUsageDeps): PlanUsage {
  const known = new Map<string, Known>()
  const inFlight = new Map<string, Promise<void>>()
  const listeners = new Set<() => void>()
  // The reads in order: one runs at a time (a Claude Code read takes a process of its own).
  let chain: Promise<void> = Promise.resolve()

  const supported = () => deps.subscriptions.list().filter(usageSupported)

  const view = (): SubscriptionUsage[] => {
    const now = deps.now()
    return supported().map((sub) => {
      const entry = known.get(sub.id)
      if (!entry) return { subscriptionId: sub.id, state: 'unread', asOf: null, windows: [] }
      return {
        subscriptionId: sub.id, state: entry.state, asOf: entry.at,
        windows: settle(entry.windows, now).map(windowView),
        ...(entry.extra ? { extra: entry.extra } : {}),
      }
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
      // A listener's failure is its own: the others still hear it, and the reads go on.
      try { listener() } catch { /* its own */ }
    }
  }

  const fresh = (id: string) => {
    const at = known.get(id)?.at ?? null
    return at !== null && deps.now() - at < FRESH_MS
  }

  const readNow = async (sub: Pick<Subscription, 'id' | 'cli'>): Promise<void> => {
    const reader = sub.cli === 'claude' ? deps.readers.claude : undefined
    if (!reader || fresh(sub.id)) return
    const started = deps.now()
    const reading = await reader(sub.id).catch(() => null)
    const last = known.get(sub.id)
    const reported = last?.reported ?? new Map<string, number>()
    if (reading) {
      // What a session reported while the read ran is newer than the read: only the other windows come from it.
      const older = reading.windows.filter((w) => (reported.get(w.key) ?? -Infinity) < started)
      known.set(sub.id, {
        windows: mergeWindows(last?.windows ?? [], older), at: deps.now(), state: 'known', source: 'read', reported,
        ...(reading.extra ? { extra: reading.extra } : {}),
      })
    } else {
      known.set(sub.id, { windows: last?.windows ?? [], at: last?.at ?? null, state: 'unavailable', source: last?.source ?? 'read', reported, ...(last?.extra ? { extra: last.extra } : {}) })
    }
    changed()
  }

  const readOne = (sub: Pick<Subscription, 'id' | 'cli'>): Promise<void> => {
    const running = inFlight.get(sub.id)
    if (running) return running
    const task = chain.then(() => readNow(sub))
    // A read that failed never holds up the ones after it.
    chain = task.catch(() => {})
    inFlight.set(sub.id, task)
    void task.catch(() => {}).finally(() => { if (inFlight.get(sub.id) === task) inFlight.delete(sub.id) })
    return task
  }

  return {
    record(subscriptionId, cli, windows, extra) {
      const sub = subscriptionId ? deps.subscriptions.list().find((s) => s.id === subscriptionId) : undefined
      if (!sub || sub.cli !== cli || !usageSupported(sub)) return
      const last = known.get(sub.id)
      const at = deps.now()
      const reported = new Map(last?.reported)
      for (const w of windows) reported.set(w.key, at)
      // The extra usage is replaced only by a report that carries it.
      const kept = extra ?? last?.extra
      known.set(sub.id, { windows: mergeWindows(last?.windows ?? [], windows), at, state: 'known', source: 'session', reported, ...(kept ? { extra: kept } : {}) })
      changed()
    },
    view,
    async refreshIdle() {
      // A read that fails leaves the sign-in as it was: nothing for the caller to handle.
      for (const sub of supported()) await readOne(sub).catch(() => {})
    },
    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
