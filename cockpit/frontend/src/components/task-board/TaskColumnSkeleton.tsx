// What shows while the board loads for the first time (Inbox proposal, 5 Dec): the task column's shape in the band
// grey, a title bar, a short line and the activity box's block, under a header that says what loads. After
// --duration-loading-slow it says it is still loading and offers to try again.
import { useState } from 'react';

import { useSlow } from '@/hooks/useSlow';
import { BUTTON } from '@/shared/view/ui';

const BAR = 'rounded-sm bg-(--color-v2-band)';

export function TaskColumnSkeleton({ onRetry }: { onRetry: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const slow = useSlow(true, attempt);
  return (
    <section aria-label="Loading the task" aria-busy className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pl-4 pr-2">
        <span role="status" className="min-w-0 truncate text-body text-(--color-v2-faint)">{slow ? 'Still loading.' : 'Loading the task…'}</span>
        {slow && <button type="button" className={BUTTON} onClick={() => { setAttempt((n) => n + 1); onRetry(); }}>Try again</button>}
      </div>
      <div aria-hidden className="flex flex-col gap-2.5 p-4">
        <span className={`h-(--size-skeleton-title) w-(--width-skeleton-title) ${BAR}`} />
        <span className={`h-(--size-skeleton-line) w-(--width-skeleton-line) ${BAR}`} />
        <span className="h-(--size-skeleton-block) rounded-lg bg-(--color-v2-band)" />
      </div>
    </section>
  );
}
