// Which render groups of a long chat are on the page: from a start index to the end. Older ones come back in steps,
// or all at once for a jump to something among them.
import type { RenderGroup } from './chat-state';

/** How many groups a chat that lands starts with, and how many more each step shows. */
export const WINDOW = 100;
export const STEP = 50;

export const initialStart = (groups: readonly RenderGroup[], n: number): number => Math.max(0, groups.length - n);

export const earlierStart = (start: number, step: number): number => Math.max(0, start - step);

function holds(group: RenderGroup, itemId: string): boolean {
  switch (group.kind) {
    case 'item': return group.item.id === itemId;
    case 'system': return group.lines.some((line) => line.id === itemId || line.read?.id === itemId);
    case 'tools': return group.tools.some((tool) => tool.id === itemId);
    case 'agent':
    case 'tree': return group.tool.id === itemId;
    default: return group.id === itemId;
  }
}

/** The start with the item's group on the page: `start` itself when it is there already, or in no group. */
export function startIncluding(groups: readonly RenderGroup[], itemId: string, start: number): number {
  const at = groups.findIndex((group) => holds(group, itemId));
  return at < 0 ? start : Math.min(start, at);
}
