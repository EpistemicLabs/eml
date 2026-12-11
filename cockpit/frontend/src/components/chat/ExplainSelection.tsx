// A small popover over text selected in the conversation: "Comment" adds a comment on it to the reply
// being collected, "Explain this" adds the question to that reply, or sends it at once where none is collected.
import { HelpCircle, MessageSquare } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

import { cn } from '@/lib/utils';
import { POPOVER } from '@/shared/view/ui';

import { CARD_BUTTON } from './card-button';
import { buttonPosition, explainMessage } from './explain-selection';
import { selectedLogText } from './useChatShortcuts';

/** A phone's selection settles over a few change events; the popover waits for the last one. */
export const TOUCH_SETTLE_MS = 250;

type Shown = { text: string; first: DOMRect; last: DOMRect; below: boolean };

/** The selected conversation text and the boxes of its first and last line, or null. */
function readSelection(root: RefObject<HTMLElement | null>, below: boolean): Shown | null {
  const text = selectedLogText(root);
  const selection = window.getSelection();
  if (!text || !selection || selection.rangeCount === 0) return null;
  const rects = selection.getRangeAt(0).getClientRects();
  if (rects.length === 0) return null;
  return { text, first: rects[0], last: rects[rects.length - 1], below };
}

export function ExplainSelection({ root, onSend, hidden, onComment, onCollect }: {
  root: RefObject<HTMLElement | null>;
  onSend: (text: string) => boolean;
  /** A dialog of the pane is open. */
  hidden: boolean;
  /**
   * Starts a comment on the selected text; called while the selection is still in place, so it can be anchored.
   * Without it comments cannot be collected now, and only "Explain this" shows.
   */
  onComment?: () => void;
  /**
   * Adds "Explain this" on the selected text to the reply; called while the selection is still in place, like
   * onComment. False when it could not: the question is sent at once then, as it is without it.
   */
  onCollect?: () => boolean;
}) {
  const [shown, setShown] = useState<Shown | null>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const visible = !!shown && !hidden;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const belowRef = useRef(false);
  belowRef.current = shown?.below ?? false;

  useEffect(() => {
    const show = (below: boolean) => setShown(readSelection(root, below));
    const touch = () => window.matchMedia?.('(pointer: coarse)').matches ?? false;
    // A tick later: a click that clears the selection has done so by then.
    const onMouseUp = () => { setTimeout(() => show(false), 0); };
    const onKeyUp = (event: KeyboardEvent) => { if (event.shiftKey) show(false); };
    // One Esc, one layer: with the popover up, Esc takes it away and leaves a running turn
    // and the panel around the chat alone. Caught on the way down, before their own listeners.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !visibleRef.current) return;
      event.preventDefault();
      setShown(null);
    };
    let settle: ReturnType<typeof setTimeout> | undefined;
    const onSelectionChange = () => {
      clearTimeout(settle);
      settle = setTimeout(() => {
        if (window.getSelection()?.isCollapsed ?? true) setShown(null);
        else if (touch()) show(true);
      }, TOUCH_SETTLE_MS);
    };
    // The conversation scrolls while a reply streams in: the popover follows its selection.
    // Scroll events do not bubble, so the conversation's own scroller is caught on the way down.
    const onScroll = () => { if (visibleRef.current) show(belowRef.current); };
    const pane = root.current;
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('selectionchange', onSelectionChange);
    pane?.addEventListener('scroll', onScroll, true);
    return () => {
      clearTimeout(settle);
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('selectionchange', onSelectionChange);
      pane?.removeEventListener('scroll', onScroll, true);
    };
  }, [root]);

  // Placed once the popover is on the page, so its own size keeps it inside the pane.
  useLayoutEffect(() => {
    const group = groupRef.current;
    const pane = root.current;
    if (!shown || !visible || !group || !pane) return;
    const { left, top } = buttonPosition({
      first: shown.first,
      last: shown.last,
      pane: pane.getBoundingClientRect(),
      button: { width: group.offsetWidth, height: group.offsetHeight },
      below: shown.below,
    });
    group.style.left = `${left}px`;
    group.style.top = `${top}px`;
  }, [shown, visible, root]);

  if (!shown || !visible) return null;
  const done = () => {
    window.getSelection()?.removeAllRanges();
    setShown(null);
  };
  const button = cn(CARD_BUTTON, 'gap-1.5 text-ui');
  return (
    <div
      ref={groupRef}
      role="group"
      aria-label="Selected text"
      data-escape="anywhere"
      // Pressing a button must not clear the selection it is about.
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      className={cn(POPOVER, 'absolute flex gap-1')}
    >
      {onComment && (
        <button
          type="button"
          aria-label="Comment on the selected text"
          onClick={() => {
            onComment();
            done();
          }}
          className={button}
        >
          <MessageSquare className="size-3.5" aria-hidden="true" />
          Comment
        </button>
      )}
      {/* Named by its visible words: the group around it says what they are about. */}
      <button
        type="button"
        onClick={() => {
          if (onCollect?.() || onSend(explainMessage(shown.text))) done();
        }}
        className={button}
      >
        <HelpCircle className="size-3.5" aria-hidden="true" />
        Explain this
      </button>
    </div>
  );
}
