// "Explain this" on text selected in the conversation: the message it sends and where its button sits.

/** Longer selections are cut, so one click never sends a whole conversation. */
export const EXPLAIN_MAX = 4000;

/** The gap between the selection and the button, and the button's least distance from the pane's sides. */
const GAP = 8;

export function explainMessage(raw: string): string {
  const text = raw.trim();
  const quoted = text.length > EXPLAIN_MAX ? `${text.slice(0, EXPLAIN_MAX)}…` : text;
  return `Explain this: "${quoted}"`;
}

type Box = { left: number; top: number; right: number; bottom: number };

/**
 * The button's offset inside the pane: centred over the selection's first line, above it, or below
 * its last line when there is no room above or on touch, where the phone's own menu takes the space above.
 */
export function buttonPosition({ first, last, pane, button, below }: {
  first: Box;
  last: Box;
  pane: Box;
  button: { width: number; height: number };
  below: boolean;
}): { left: number; top: number } {
  const centre = (first.left + first.right) / 2 - pane.left;
  const widest = pane.right - pane.left - button.width - GAP;
  const left = Math.max(GAP, Math.min(centre - button.width / 2, widest));
  const roomAbove = first.top - pane.top >= button.height + GAP;
  const top = below || !roomAbove ? last.bottom - pane.top + GAP : first.top - pane.top - button.height - GAP;
  return { left, top };
}
