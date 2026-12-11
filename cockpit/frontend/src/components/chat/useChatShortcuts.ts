// What the terminal does without being asked: a selection is copied, Esc stops the
// turn, Esc Esc opens the rewind menu, Ctrl+O shows the latest output. Ctrl+F searches the whole conversation, which
// the browser's own search can't: folded rows aren't on the page.
import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';

import { copyTextToClipboard } from '@/utils/clipboard';

/** Whether Esc is meant for the running turn; a menu or dialog that took it comes first. */
export function escapeStops(state: {
  running: boolean;
  activePane: boolean;
  handled: boolean;
  dialogOpen: boolean;
  /** The key landed in this pane, or nowhere in particular. */
  inPane: boolean;
}): boolean {
  return state.running && state.activePane && !state.handled && !state.dialogOpen && state.inPane;
}

/** How soon after the Esc that left the empty message box a second one opens the rewind menu. */
export const REWIND_ESCAPE_MS = 500;

/** Whether Esc opens the rewind menu: the one before it left the empty box just now, and nothing inside took this one. */
export function escapeOpensRewind(state: {
  /** The session's runtime rewinds. */
  rewind: boolean;
  running: boolean;
  handled: boolean;
  /** When an Esc last left the empty box; null: none since. */
  leftAt: number | null;
  now: number;
}): boolean {
  return state.rewind && !state.running && !state.handled && state.leftAt !== null && state.now - state.leftAt <= REWIND_ESCAPE_MS;
}

/**
 * Esc Esc in the chat: `left` when an Esc left the empty message box, and `onKeyDown` on the pane's root, which takes
 * the next Esc for the rewind menu when it comes soon enough and nothing inside took it. One Esc, one layer: a later
 * Esc goes on to what is around the pane (a task panel closes).
 */
export function useRewindEscape(rewind: boolean, running: boolean, onOpen: () => void): { left: () => void; onKeyDown: (event: ReactKeyboardEvent) => void } {
  const leftAt = useRef<number | null>(null);
  const left = useCallback(() => { leftAt.current = Date.now(); }, []);
  const onKeyDown = useCallback((event: ReactKeyboardEvent) => {
    // The press that left the box comes by here too, already taken.
    if (event.key !== 'Escape' || event.nativeEvent.defaultPrevented) return;
    const opens = escapeOpensRewind({ rewind, running, handled: false, leftAt: leftAt.current, now: Date.now() });
    leftAt.current = null;
    if (!opens) return;
    event.preventDefault();
    onOpen();
  }, [rewind, running, onOpen]);
  return { left, onKeyDown };
}

/** The pane shortcut a key press asks for, if any. Cmd on a Mac, Ctrl elsewhere. */
export function paneShortcut(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): 'expand' | 'search' | null {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return null;
  const key = event.key.toLowerCase();
  return key === 'o' ? 'expand' : key === 'f' ? 'search' : null;
}

/** The text to copy after a mouse release: a selection inside the conversation, not the input. */
export function selectedText(selection: Pick<Selection, 'isCollapsed' | 'anchorNode' | 'focusNode' | 'toString'> | null, log: Element | null): string | null {
  if (!selection || !log || selection.isCollapsed) return null;
  if (!log.contains(selection.anchorNode) || !log.contains(selection.focusNode)) return null;
  const text = selection.toString();
  return text.trim() ? text : null;
}

/** The text selected in the pane's conversation, if any. */
export function selectedLogText(root: RefObject<HTMLElement | null>): string | null {
  return selectedText(window.getSelection(), root.current?.querySelector('[role="log"]') ?? null);
}

export function useChatShortcuts(
  root: RefObject<HTMLElement | null>,
  running: boolean,
  activePane: boolean,
  onStop: () => void,
  onExpandLatest: () => void,
  onSearch: () => void,
): void {
  useEffect(() => {
    if (!activePane) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = paneShortcut(event);
      if (!shortcut || event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      const target = event.target as Node | null;
      if (target !== document.body && target !== document.documentElement && !root.current?.contains(target)) return;
      event.preventDefault();
      if (shortcut === 'expand') onExpandLatest(); else onSearch();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [root, activePane, onExpandLatest, onSearch]);

  useEffect(() => {
    if (!running || !activePane) return undefined;
    // On window: everything on the way there has had its say and marked it handled.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const target = event.target as Node | null;
      const inPane = target === document.body || target === document.documentElement || !!root.current?.contains(target);
      const dialogOpen = !!document.querySelector('[role="dialog"]');
      if (escapeStops({ running, activePane, handled: event.defaultPrevented, dialogOpen, inPane })) onStop();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [root, running, activePane, onStop]);

  useEffect(() => {
    const onMouseUp = () => {
      // A tick later: a click that clears the selection has done so by then.
      setTimeout(() => {
        const text = selectedLogText(root);
        if (text) void copyTextToClipboard(text);
      }, 0);
    };
    document.addEventListener('mouseup', onMouseUp);
    return () => document.removeEventListener('mouseup', onMouseUp);
  }, [root]);
}
