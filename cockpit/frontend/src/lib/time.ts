// Time in the cockpit's code: one day, and the --duration-* tokens of index.css in milliseconds for
// the timers that belong to something on screen (a slide that must finish, how long a toast stays).

export const DAY_MS = 24 * 60 * 60 * 1000;

/** A --duration-* token in milliseconds, as the document resolves it; 0 where it is not set. */
export function durationMs(token: string): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  if (!value) return 0;
  const n = Number.parseFloat(value);
  return value.endsWith('ms') ? n : n * 1000;
}

// ---- Ages (decision ui-time-formats): one form in the whole UI ----

/**
 * The word after an age ("3h ago", Dominik 2026-12-03). Kept here only: a change here
 * changes every age in the cockpit.
 */
export const AGE_WORD = 'ago';

/** A moment from the host or the brain: ISO ("…T…Z") or SQLite UTC ("YYYY-MM-DD HH:MM:SS"); NaN when unreadable. */
export function parseTime(t: string): number {
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t.replace(' ', 'T')}Z`);
}

/** How long ago, short: now, 5m, 3h, 2d, 3w, 4mo. A moment ahead counts as now. */
export function ageShort(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 60) return `${Math.floor(days / 7)}w`;
  return `${Math.floor(days / 30)}mo`;
}

/** An age as the UI shows it: "now", "5m ago", "3h ago", "2d ago", "3w ago", "4mo ago"; empty when unknown. */
export function age(at: number | null | undefined, now: number = Date.now()): string {
  if (at === null || at === undefined || !Number.isFinite(at)) return '';
  const short = ageShort(at, now);
  return short === 'now' ? short : `${short} ${AGE_WORD}`;
}

/** The age of a moment given as text (parseTime). */
export const ageOf = (t: string | null | undefined, now: number = Date.now()): string => (t ? age(parseTime(t), now) : '');
