// How a marker looks: the red state icon where something stopped, green count (green digits on a light green tint)
// or green dot, a pulsing dot while an agent works, a grey dot for something new. A desk session's row shows the
// task column's state icons (decision 6112ec0e).
import { StateIcon, type StateIconKind } from '@/components/task-tree/StateIcon';
import { cn } from '@/lib/utils';

import { type Marker } from '../markers';

const DOT = 'block size-(--size-v2-dot) flex-shrink-0 rounded-full';

/** A row's marker, in its marker column: on nav rows with the count, on session rows as a dot. */
export function RowMarker({ marker, label, showCount = false }: { marker: Marker; label: string | null; showCount?: boolean }) {
  if (marker.kind === 'none') return null;
  const a11y = label ? { role: 'img' as const, 'aria-label': label, title: label } : { 'aria-hidden': true };
  if (marker.kind === 'stopped') return <span {...a11y} className="flex"><StateIcon kind="stopped" /></span>;
  if (marker.kind === 'asks' && showCount) {
    return (
      <span {...a11y} className="inline-grid h-4 min-w-4 place-items-center rounded-full bg-(--color-v2-you-tint) px-1 font-code text-caption font-semibold text-you-ink tabular-nums">
        {marker.count}
      </span>
    );
  }
  return <span {...a11y} className={cn(DOT, dotTone(marker))} />;
}

const SESSION_ICON: Record<Exclude<Marker['kind'], 'new' | 'none'>, StateIconKind> = { stopped: 'stopped', asks: 'you', working: 'working' };

/**
 * A desk session's marker: its state icon (asks → you, working, stopped); the grey dot for something new stays, and a
 * session with nothing to show keeps the small grey ring (Dominik 2026-12-08: the 12 px ring is too big when idle).
 */
export function SessionMarker({ marker, label }: { marker: Marker; label: string | null }) {
  if (marker.kind === 'none') return <span aria-hidden className="block size-(--size-v2-dot) rounded-full border border-(--color-v2-faint)" />;
  if (marker.kind === 'new') return <RowMarker marker={marker} label={label} />;
  const a11y = label ? { role: 'img' as const, 'aria-label': label, title: label } : { 'aria-hidden': true };
  return <span {...a11y} className="flex"><StateIcon kind={SESSION_ICON[marker.kind]} /></span>;
}

/** A marker on a desk's shortcut badge or a rail icon: top right, a dot or the red state icon. */
export function BadgeMarker({ marker, label, showCount = false }: { marker: Marker; label: string | null; showCount?: boolean }) {
  if (marker.kind === 'none') return null;
  const a11y = label ? { role: 'img' as const, 'aria-label': label, title: label } : { 'aria-hidden': true };
  if (marker.kind === 'stopped') {
    return <span {...a11y} className="absolute -top-1.5 -right-1.5 rounded-full bg-(--color-v2-sidebar)"><StateIcon kind="stopped" /></span>;
  }
  if (marker.kind === 'asks' && showCount) {
    return (
      <span {...a11y} className="absolute -top-1 -right-1.5 inline-grid h-3.5 min-w-3.5 place-items-center rounded-full bg-(--color-v2-you-tint) px-0.5 font-code text-caption leading-none font-semibold text-you-ink tabular-nums ring-2 ring-(--color-v2-sidebar)">
        {marker.count}
      </span>
    );
  }
  return <span {...a11y} className={cn(DOT, 'absolute -top-1 -right-1 ring-2 ring-(--color-v2-sidebar)', dotTone(marker))} />;
}

function dotTone(marker: Marker): string {
  if (marker.kind === 'asks') return 'bg-status-you';
  if (marker.kind === 'working') return 'animate-(--animate-v2-pulse) bg-foreground';
  return 'bg-(--color-v2-faint)';
}
