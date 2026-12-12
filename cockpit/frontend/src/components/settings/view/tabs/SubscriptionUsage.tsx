// Settings › Subscriptions & APIs: the plan limits of a browser sign-in of Claude Code or Codex, under its row (host
// GET /api/subscriptions/usage, lib/plan-usage.ts). One line per window ("5 hours · 2 % · resets 14:00") with a thin
// meter under it; from 80 % the line is in the warning ink, and at the limit it says until when, in words. Quiet
// lines say the extra usage of the month, how old a value is that is not fresh, that it is being read, or that there
// is nothing to read. Codex's usage comes from its sessions only (the page never has it read): until one ran, a quiet
// line says so. A setup-token or an API has no plan limits to show: nothing.
import { formatWhen, useTimeZone } from '@/lib/time-zone';
import { FRESH_MS, extraWords, type SubscriptionUsage as Usage, type UsageWindowView } from '@/lib/plan-usage';
import type { Subscription } from '@/lib/subscriptions';
import { cn } from '@/lib/utils';
import { HUE } from '@/shared/view/ui';

const QUIET = 'text-ui leading-4.5 text-(--color-v2-faint)';

/** Whether a subscription has plan limits to show: a browser sign-in of Claude Code or Codex. */
export const showsUsage = (sub: Pick<Subscription, 'kind' | 'cli'>): boolean => sub.kind === 'signin' && (sub.cli === 'claude' || sub.cli === 'codex');

function windowLine(w: UsageWindowView, now: number, zone: string): string {
  if (w.level === 'reached') return `${w.label} · Limit reached${w.resetsAt === null ? '' : ` until ${formatWhen(w.resetsAt, now, zone)}`}`;
  return `${w.label} · ${w.usedPercent} %${w.resetsAt === null ? '' : ` · resets ${formatWhen(w.resetsAt, now, zone)}`}`;
}

function UsageWindow({ window: w, now, zone }: { window: UsageWindowView; now: number; zone: string }) {
  const warn = w.level !== 'ok';
  return (
    <li>
      <p className={cn('text-ui leading-4.5 tabular-nums', warn ? HUE.warn.ink : 'text-muted-foreground')}>{windowLine(w, now, zone)}</p>
      <div
        role="meter"
        aria-label={`${w.label} used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={w.usedPercent}
        className="mt-1 h-0.5 overflow-hidden rounded-full bg-muted"
      >
        <span className={cn('block h-full', warn ? HUE.warn.dot : 'bg-foreground')} style={{ width: `${Math.min(100, w.usedPercent)}%` }} />
      </div>
    </li>
  );
}

export default function SubscriptionUsage({ sub, usage, reading }: { sub: Subscription; usage: Usage | undefined; /** An idle read runs. */ reading: boolean }) {
  const { zone } = useTimeZone();
  if (!showsUsage(sub)) return null;
  const now = Date.now();
  const windows = usage?.windows ?? [];
  let quiet: string | null = null;
  if (windows.length === 0 && sub.cli === 'codex') quiet = 'Usage shows after a session ran';
  else if (windows.length === 0 && reading && usage?.state !== 'unavailable') quiet = 'Reading usage…';
  else if (windows.length === 0 && usage?.state === 'unavailable') quiet = 'Usage not available';
  if (windows.length === 0 && !quiet) return null;
  const stale = usage?.asOf != null && now - usage.asOf > FRESH_MS ? `as of ${formatWhen(usage.asOf, now, zone)}` : null;
  return (
    <div role="group" aria-label={`Plan usage of ${sub.name}`} className="max-w-80 space-y-1.5 pb-2.5">
      {windows.length > 0 && (
        <ul role="list" className="space-y-1.5">
          {windows.map((w) => <UsageWindow key={w.key} window={w} now={now} zone={zone} />)}
        </ul>
      )}
      {usage?.extra && <p className={QUIET}>{extraWords(usage.extra)}</p>}
      {windows.length > 0 && stale && <p className={QUIET}>{stale}</p>}
      {quiet && <p role="status" className={QUIET}>{quiet}</p>}
    </div>
  );
}
