// The plan limits of the browser sign-ins of Claude Code and Codex (host GET /api/subscriptions/usage,
// application/plan-usage.ts): per window how full it is and when it resets, as sessions report them and as idle reads
// in Settings find them. Settings › Subscriptions & APIs shows them under each sign-in (SubscriptionUsage.tsx); the
// cockpit-wide banner (UsageBanner.tsx) speaks of a week or longer near or at its limit, for a sign-in a space runs on.
// The host says `usage` on /api/events when they changed (cockpit:usage); a window that resets reads again then.
import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { clock, dayNumber, formatInZone, wallClock } from './time-zone';
import type { SpaceUse, Subscription } from './subscriptions';

/** A window as the host shows it: `usedPercent` whole, `resetsAt` epoch ms, `long` a week or longer. */
export interface UsageWindowView {
  key: string;
  /** "5 hours", "Week", "Month", "Week · Opus". */
  label: string;
  usedPercent: number;
  resetsAt: number | null;
  long: boolean;
  level: 'ok' | 'near' | 'reached';
}

/** What a plan spends beyond its limits this month, in the currency's minor units. */
export interface ExtraUsage {
  used: number;
  limit: number;
  currency: string;
  decimals: number;
}

/** The plan limits of one browser sign-in: known (as of `asOf`), unavailable (the last read had nothing), unread. */
export interface SubscriptionUsage {
  subscriptionId: string;
  state: 'known' | 'unavailable' | 'unread';
  asOf: number | null;
  windows: UsageWindowView[];
  extra?: ExtraUsage;
}

/** How long a value counts as fresh: older, it says "as of" (the host's FRESH_MS). */
export const FRESH_MS = 60_000;

export const planUsageKey = ['plan-usage'] as const;

// The longest a browser timer waits (about 24.8 days); a later reset is looked at again then.
const MAX_TIMER_MS = 2 ** 31 - 1;

const usageOf = (body: unknown): SubscriptionUsage[] => {
  const usage = (body as { usage?: unknown } | null)?.usage;
  return Array.isArray(usage) ? (usage as SubscriptionUsage[]) : [];
};

async function readUsage(init?: RequestInit, path = '/api/subscriptions/usage'): Promise<SubscriptionUsage[]> {
  const res = await fetch(path, init);
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return usageOf(await res.json().catch(() => null));
}

/** The plan limits as the host knows them; read again when the host says they changed, and when a window resets. */
export function usePlanUsage() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: planUsageKey, queryFn: () => readUsage() });
  useEffect(() => {
    const changed = () => { void qc.invalidateQueries({ queryKey: planUsageKey }); };
    window.addEventListener('cockpit:usage', changed);
    return () => window.removeEventListener('cockpit:usage', changed);
  }, [qc]);
  const now = Date.now();
  const next = (query.data ?? []).flatMap((u) => u.windows.map((w) => w.resetsAt)).filter((at): at is number => at !== null && at > now);
  const earliest = next.length > 0 ? Math.min(...next) : null;
  useEffect(() => {
    if (earliest === null) return;
    const timer = window.setTimeout(() => { void qc.invalidateQueries({ queryKey: planUsageKey }); }, Math.min(MAX_TIMER_MS, earliest - Date.now() + 1000));
    return () => window.clearTimeout(timer);
  }, [earliest, qc]);
  return query;
}

/** Reads the sign-ins whose value is not fresh (it starts a process per sign-in on the host, one at a time). */
export function useRefreshPlanUsage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => readUsage({ method: 'POST' }, '/api/subscriptions/usage/refresh'),
    onSuccess: (usage) => { qc.setQueryData(planUsageKey, usage); },
  });
}

/**
 * When a window resets, as every point in time reads (lib/time-zone.ts formatWhen, decision ui-time-formats): "14:00"
 * today, else "16 Dec 19:00", with the year when it is not this one. In the user's zone.
 */
export function resetWords(resetsAt: number, now: number, zone: string): string {
  if (dayNumber(resetsAt, zone) === dayNumber(now, zone)) return clock(resetsAt, zone);
  const sameYear = wallClock(resetsAt, zone).year === wallClock(now, zone).year;
  return `${formatInZone(resetsAt, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }, zone)} ${clock(resetsAt, zone)}`;
}

/** "Extra usage · €0.00 of €140.00 this month". */
export function extraWords(extra: ExtraUsage): string {
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: extra.currency, minimumFractionDigits: extra.decimals, maximumFractionDigits: extra.decimals });
  const of = (minor: number) => money.format(minor / 10 ** extra.decimals);
  return `Extra usage · ${of(extra.used)} of ${of(extra.limit)} this month`;
}

/** What a long window is called in a sentence: "weekly limit", "monthly limit", "weekly Opus limit". */
export function limitWords(label: string): string {
  const [length, model] = label.split(' · ');
  const span = length === 'Week' ? 'weekly' : length === 'Month' ? 'monthly' : length.toLowerCase();
  return `${span}${model ? ` ${model}` : ''} limit`;
}

/** A banner of a subscription's long window near or at its limit, with the spaces that run on it. */
export interface UsageBanner {
  subscriptionId: string;
  name: string;
  window: UsageWindowView;
  level: 'near' | 'reached';
  spaces: string[];
  /** Names what it says: dismissed, it shows again for a new level or a new reset. */
  dismissKey: string;
}

/** The fullest long window of each subscription a space runs on, when it is near or at its limit. */
export function usageBanners(usage: SubscriptionUsage[], subs: Subscription[], spaces: Array<{ name: string; use?: SpaceUse }>): UsageBanner[] {
  return usage.flatMap((u) => {
    const sub = subs.find((s) => s.id === u.subscriptionId);
    if (!sub) return [];
    const on = spaces.filter((space) => space.use?.[sub.cli] === sub.id).map((space) => space.name);
    const worst = u.windows.filter((w) => w.long).reduce<UsageWindowView | null>((top, w) => (top === null || w.usedPercent > top.usedPercent ? w : top), null);
    if (on.length === 0 || !worst || worst.level === 'ok') return [];
    return [{
      subscriptionId: sub.id, name: sub.name, window: worst, level: worst.level, spaces: on,
      dismissKey: `usage:${sub.id}:${worst.key}:${worst.level}:${worst.resetsAt ?? ''}`,
    }];
  });
}
