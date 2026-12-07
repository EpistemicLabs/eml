// The blocks of one agent message as one tab stop (WAI-ARIA roving tabindex): which block holds it, and where the
// arrow keys move it. No DOM in this module, so it is unit-tested as it is.

/** A block of the message, in the message's order: its number, and whether it is a question with no answer yet. */
export interface RovingPart { block: number; open: boolean }

/**
 * The block that is the message's tab stop: while the focus is inside the message, the block it was last on; else the
 * first open question, so Tab comes to what waits for an answer; else the block last focused; else the first block.
 * Null for a message without blocks.
 */
export function rovingStop(parts: RovingPart[], last: number | null, inside: boolean): number | null {
  const lastThere = last !== null && parts.some((part) => part.block === last);
  if (inside && lastThere) return last;
  const open = parts.find((part) => part.open);
  if (open) return open.block;
  if (lastThere) return last;
  return parts[0]?.block ?? null;
}

/**
 * The key that moves the focus between the blocks, to the index it moves to. Null for any other key, and where the key
 * would stay on the block (no wrapping): the key is left to the view then, which scrolls.
 */
export function rovedTo(key: string, at: number, count: number): number | null {
  const to = key === 'ArrowDown' ? Math.min(at + 1, count - 1)
    : key === 'ArrowUp' ? Math.max(at - 1, 0)
      : key === 'Home' ? 0
        : key === 'End' ? count - 1
          : null;
  return to === at ? null : to;
}
