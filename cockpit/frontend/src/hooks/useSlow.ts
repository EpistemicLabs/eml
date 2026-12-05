// A wait that takes long says so (UX: a loading state that never ends looks like a hang).
import { useEffect, useState } from 'react';

import { durationMs } from '@/lib/time';

/** True once the wait has lasted --duration-loading-slow (10 s). A new `attempt` (a Try again) starts the wait over. */
export function useSlow(attempt: unknown): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), durationMs('--duration-loading-slow'));
    return () => window.clearTimeout(timer);
  }, [attempt]);
  return slow;
}
