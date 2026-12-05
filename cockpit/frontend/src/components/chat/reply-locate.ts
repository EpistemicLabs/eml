// Where a reply's passage sits in the rendered conversation: the passage a selection anchors to,
// the range a quote covers, the grey mark on commented passages and the comment under a click.
// Messages are found by their data-chat-item, passages by data-reply-block (reply-blocks.ts).
// A quote is matched with all whitespace ignored, so line breaks, block boundaries and inline
// formatting (<strong>, <code>) between its words do not matter.
import { BLOCK_ATTR } from './reply-blocks';

/** What locating needs of a reply item (reply-draft.ts ReplyItem fits it). */
export interface Passage { messageId: string; block: number; quote: string }

/** A reply item as painted and hit: questions carry their own sign, so only comments (question null) are marked. */
export interface LocatedItem extends Passage { id: string; question: number | null }

const ITEM_ATTR = 'data-chat-item';
/** The CSS Highlight that marks commented passages, styled by ::highlight(chat-comment). */
export const COMMENT_HIGHLIGHT = 'chat-comment';
/** A cut quote ends with this mark; the text before it is what is searched for. */
const CUT = '…';
/** Controls inside a message are not part of its text. */
const CONTROLS = 'button, textarea';

type TextAt = { node: Text; offset: number };

/** The message text under root, without whitespace, and where each of its characters sits. */
function textMap(root: Element): { text: string; at: TextAt[] } {
  let text = '';
  const at: TextAt[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.parentElement?.closest(CONTROLS)) continue;
    const value = node.nodeValue ?? '';
    for (let offset = 0; offset < value.length; offset++) {
      if (/\s/.test(value[offset])) continue;
      text += value[offset];
      at.push({ node, offset });
    }
  }
  return { text, at };
}

function needle(quote: string): string {
  const trimmed = quote.trim();
  const uncut = trimmed.endsWith(CUT) ? trimmed.slice(0, -CUT.length) : trimmed;
  return uncut.replace(/\s+/g, '');
}

/** The range the quote covers inside root (first occurrence), or null when it is not there. */
export function findTextRange(root: Element, quote: string): Range | null {
  const wanted = needle(quote);
  if (!wanted) return null;
  const { text, at } = textMap(root);
  const start = text.indexOf(wanted);
  if (start < 0) return null;
  const first = at[start];
  const last = at[start + wanted.length - 1];
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  return range;
}

function blockOf(node: Node | null): Element | null {
  const element = node instanceof Element ? node : node?.parentElement ?? null;
  return element?.closest(`[${BLOCK_ATTR}]`) ?? null;
}

/**
 * The passage a selection in the conversation belongs to: its message, the block it starts in
 * (or the first block it reaches), where in that block it starts, and its text with whitespace
 * collapsed. Null for a collapsed selection, one outside the log or one that touches no block.
 */
export function selectionAnchor(log: Element, selection: Selection): { messageId: string; block: number; offset: number; quote: string } | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!log.contains(range.startContainer) || !log.contains(range.endContainer)) return null;
  const quote = selection.toString().replace(/\s+/g, ' ').trim();
  if (!quote) return null;
  const block = blockOf(range.startContainer)
    ?? Array.from(log.querySelectorAll(`[${BLOCK_ATTR}]`)).find((element) => range.intersectsNode(element))
    ?? null;
  const item = block?.closest(`[${ITEM_ATTR}]`);
  if (!block || !item || !log.contains(item)) return null;
  const before = document.createRange();
  before.selectNodeContents(block);
  if (block.contains(range.startContainer)) before.setEnd(range.startContainer, range.startOffset);
  else before.collapse(true);
  return {
    messageId: item.getAttribute(ITEM_ATTR) ?? '',
    block: Number(block.getAttribute(BLOCK_ATTR)),
    offset: before.toString().length,
    quote,
  };
}

/**
 * Where a passage is now: its own block in its own message first; else the latest message holding
 * the quote (only messages before `before`, when given); else its block without a range. Null when
 * neither the block nor the quote is on the page.
 */
export function locatePassage(log: Element, at: Passage, before?: Element): { element: Element; range: Range | null } | null {
  const block = log.querySelector(`[${ITEM_ATTR}="${CSS.escape(at.messageId)}"] [${BLOCK_ATTR}="${at.block}"]`);
  const inBlock = block ? findTextRange(block, at.quote) : null;
  if (block && inBlock) return { element: block, range: inBlock };
  const items = Array.from(log.querySelectorAll(`[${ITEM_ATTR}]`)).filter((item) => !before
    || (!item.contains(before) && !!(item.compareDocumentPosition(before) & Node.DOCUMENT_POSITION_FOLLOWING)));
  for (const item of items.reverse()) {
    const range = findTextRange(item, at.quote);
    if (range) return { element: blockOf(range.startContainer) ?? item, range };
  }
  return block ? { element: block, range: null } : null;
}

type Registry = Map<string, unknown>;
type HighlightClass = new (...ranges: Range[]) => unknown;

/** The marked ranges of each conversation on the page: one highlight holds them all, so panes side by side keep theirs. */
const painted = new Map<Element, Range[]>();

/**
 * Marks every commented passage of this conversation with the chat-comment highlight, beside those of the other
 * conversations on the page; no items takes this conversation's marks away. Does nothing without the CSS Highlight API.
 */
export function paintComments(log: Element, items: ReadonlyArray<LocatedItem>): void {
  const registry = (CSS as unknown as { highlights?: Registry }).highlights;
  const Highlight = (window as unknown as { Highlight?: HighlightClass }).Highlight;
  if (!registry || !Highlight) return;
  const ranges = items
    .filter((item) => item.question === null)
    .map((item) => locatePassage(log, item)?.range)
    .filter((range): range is Range => !!range);
  if (ranges.length === 0) painted.delete(log);
  else painted.set(log, ranges);
  for (const shown of painted.keys()) if (!shown.isConnected) painted.delete(shown);
  const all = [...painted.values()].flat();
  if (all.length === 0) registry.delete(COMMENT_HIGHLIGHT);
  else registry.set(COMMENT_HIGHLIGHT, new Highlight(...all));
}

/** The comment whose marked passage is under the point (client coordinates), or null. */
export function commentAt<T extends LocatedItem>(log: Element, items: ReadonlyArray<T>, x: number, y: number): T | null {
  for (const item of items) {
    if (item.question !== null) continue;
    const range = locatePassage(log, item)?.range;
    if (!range || typeof range.getClientRects !== 'function') continue;
    const hit = Array.from(range.getClientRects()).some((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom);
    if (hit) return item;
  }
  return null;
}
