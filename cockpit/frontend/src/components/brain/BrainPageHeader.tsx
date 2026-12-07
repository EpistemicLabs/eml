// The Brain page's header: with more than one space, a tab per space with what is due for review
// there (decision space-choice-where-needed, mockup SpaceBBrain). A tab opens that space's brain; the
// open space's tab again goes back to the brain's start (every filter at its default).
import { useReviewCounts } from '@/lib/useReviewCounts';
import { cn } from '@/lib/utils';
import { FOCUS, PageHeader } from '@/shared/view/ui';
import * as paneStore from '@/stores/usePaneStore';
import { paneSpaceKey } from '@/stores/useSpaceStore';
import { resetBrainFilter } from '@/stores/useBrainFilterStore';

export function BrainPageHeader() {
  const { bySpace, spaces } = useReviewCounts();
  const activeSpaceId = paneStore.useActiveSpaceId();
  return (
    <PageHeader title="Brain">
      {spaces.length > 1 && (
        <div role="tablist" aria-label="Space" className="flex h-full gap-4.5">
          {spaces.map((space) => {
            const key = paneSpaceKey(space);
            const selected = key === activeSpaceId;
            const count = bySpace.get(space.id) ?? 0;
            return (
              <button key={space.id} type="button" role="tab" aria-selected={selected}
                onClick={() => { if (selected) resetBrainFilter(); else paneStore.activateSpace(key); }}
                className={cn('flex h-full items-center gap-1.5 border-b-2 border-transparent text-body text-muted-foreground hover:text-foreground aria-selected:border-foreground aria-selected:font-medium aria-selected:text-foreground', FOCUS)}>
                {space.name}
                {count > 0 && (
                  <span title={`${count} to review`} aria-label={`${count} to review`}
                    className="rounded-full bg-(--color-v2-you-tint) px-1.5 font-code text-caption font-semibold text-you-ink tabular-nums">{count}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </PageHeader>
  );
}
