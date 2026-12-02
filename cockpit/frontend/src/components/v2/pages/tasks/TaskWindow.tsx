// An open task on the Tasks page (decisions tasks-page-mine-team-all-routines, inbox-left-column-and-headers; mockup
// Prototype): the tab's list on the left, then the task and its chat (the board's panel in its new look), each column
// with its own one-row header and no page header above. "‹" or Escape (outside a text field or a dialog) closes it.
import { type ReactNode, useEffect } from 'react';

/** Escape belongs to a text field, a menu or a dialog when one has the focus. */
const ownsEscape = (el: Element | null) => !!el?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], .xterm');

export function TaskWindow({ side, panel, onClose }: { side: ReactNode; panel: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || ownsEscape(document.activeElement)) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="flex min-h-0 flex-1 bg-card">
      {side}
      {panel}
    </div>
  );
}
