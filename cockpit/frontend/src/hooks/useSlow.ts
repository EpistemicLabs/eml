// A wait that takes long says so (UX: a loading state that never ends looks like a hang).
import { useEffect, useState } from 'react';

import { durationMs } from '@/lib/time';

/**
 * True once `active` has held for the duration token (by default --duration-loading-slow, 10 s). A new `attempt`
 * (a Try again) starts the wait over; false again as soon as `active` ends.
 */
export function useSlow(active: boolean, attempt: unknown = null, token = '--duration-loading-slow'): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!active) return;
    const timer = window.setTimeout(() => setSlow(true), durationMs(token));
    return () => window.clearTimeout(timer);
  }, [active, attempt, token]);
  return active && slow;
}
