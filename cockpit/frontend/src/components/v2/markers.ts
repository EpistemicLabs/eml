// One marker per sidebar row (decision sidebar-one-marker-per-row), the most important wins:
// red "!" (a session stopped with an error) > orange (it asks you; on a nav row the count) >
// pulsing dot (an agent is working) > grey dot (finished or new, nothing to do). Pure, so the
// order is tested without a browser.

/** What one row shows. `count` only for nav rows (Inbox, Brain); a desk or session asks with a dot. */
export type Marker =
  | { kind: 'none' }
  | { kind: 'stopped' }
  | { kind: 'asks'; count: number }
  | { kind: 'working' }
  | { kind: 'new' };

const RANK: Record<Marker['kind'], number> = { stopped: 4, asks: 3, working: 2, new: 1, none: 0 };

/** What a session tells the sidebar about itself. */
export interface SessionSignal {
  /** The host marks it failed (attention 'failed': a stopped run, a worker's failure report, a restart that gave up). */
  failed: boolean;
  /** Its turn ended with a question to you (attention 'question'), as today's sidebar marks it. */
  question: boolean;
  /** Its turn state from the live stream. */
  turn: 'idle' | 'working' | 'done' | 'waiting' | undefined;
  /** Finished and not looked at yet, in this browser. */
  unseenDone: boolean;
}

/**
 * A session's marker. "!" as in today's sidebar: a failed session while it is still to look at
 * (asking or finished unseen); once looked at it reads by its turn like any other. Orange while it
 * waits for you: its turn is waiting, or it ended with a question (decision
 * sidebar-one-marker-per-row), until it works again.
 */
export function sessionMarker(s: SessionSignal): Marker {
  const toLookAt = s.turn === 'waiting' || s.unseenDone;
  if (s.failed && toLookAt) return { kind: 'stopped' };
  if (s.turn === 'waiting' || (s.question && s.turn !== 'working')) return { kind: 'asks', count: 1 };
  if (s.turn === 'working') return { kind: 'working' };
  if (s.unseenDone) return { kind: 'new' };
  return { kind: 'none' };
}

/** The strongest of several markers; asking counts add up (a desk's tooltip says how many ask). */
export function strongest(markers: Marker[]): Marker {
  let best: Marker = { kind: 'none' };
  let asks = 0;
  for (const m of markers) {
    if (m.kind === 'asks') asks += m.count;
    if (RANK[m.kind] > RANK[best.kind]) best = m;
  }
  return best.kind === 'asks' ? { kind: 'asks', count: asks } : best;
}

/**
 * A nav row's marker: an orange count of what asks you; without one, a grey dot for something
 * new (the Inbox's unread answers).
 */
export function navMarker(count: number, hasNew = false): Marker {
  if (count > 0) return { kind: 'asks', count };
  return hasNew ? { kind: 'new' } : { kind: 'none' };
}

/** The words of a marker, for its tooltip and screen readers. */
export function markerLabel(m: Marker, what: 'desk' | 'session'): string | null {
  switch (m.kind) {
    case 'stopped': return what === 'desk' ? 'A session stopped with an error' : 'Stopped with an error';
    case 'asks': return what === 'desk' ? `${m.count} session${m.count === 1 ? '' : 's'} ask${m.count === 1 ? 's' : ''} you` : 'Asks you';
    case 'working': return 'An agent is working';
    case 'new': return 'Finished, not looked at yet';
    default: return null;
  }
}
