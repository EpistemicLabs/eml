// Which render groups of a long chat are on the page: from a start index to the end. Older ones come back in steps,
// or all at once for a jump to something among them.
import { groupHolds, type RenderGroup } from './chat-state';

/** How many groups a chat that lands starts with, and how many more each step shows. */
export const WINDOW = 100;
export const STEP = 50;

export const initialStart = (groups: readonly RenderGroup[], n: number): number => Math.max(0, groups.length - n);

export const earlierStart = (start: number, step: number): number => Math.max(0, start - step);

/** The start with the item's group on the page: `start` itself when it is there already, or in no group. */
export function startIncluding(groups: readonly RenderGroup[], itemId: string, start: number): number {
  const at = groups.findIndex((group) => groupHolds(group, itemId));
  return at < 0 ? start : Math.min(start, at);
}
