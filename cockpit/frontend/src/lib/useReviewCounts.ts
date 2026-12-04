// What is due for review, per space: the Brain row adds up all spaces, the Brain page's space tabs
// show each one's own (decision space-choice-where-needed). Read by the page from each space's brain,
// the same list the old sidebar reads for the open space only (lib/queries.ts usePendingReviews).
import { useQueries } from '@tanstack/react-query';

import { brainGet } from '@/lib/api';
import { useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';

type ListResponse = { engrams: unknown[] };

export function useReviewCounts(): { bySpace: Map<string, number>; total: number; spaces: SpaceInfo[] } {
  const spaces = useSpaces();
  const results = useQueries({
    queries: spaces.map((space) => ({
      queryKey: ['v2-pending-reviews', space.id] as const,
      queryFn: async () => {
        const res = await brainGet<ListResponse>('/list', { review_due: 'true', order_by: 'created_at', limit: 200 }, space.id);
        return res.engrams.length;
      },
    })),
  });
  const bySpace = new Map<string, number>();
  spaces.forEach((space, i) => bySpace.set(space.id, results[i]?.data ?? 0));
  const total = [...bySpace.values()].reduce((sum, n) => sum + n, 0);
  return { bySpace, total, spaces };
}
