// The small icon buttons at the right of a chat header, one style on a desk pane and in a task window
// (mockups ChatHeaderVariants, ChatHeaderDesk) and in the phone's chat header (full touch targets there): close, and
// moving a session onto a desk and back.
import { type LucideIcon, SquareArrowDownLeft, SquareArrowOutUpRight, X } from 'lucide-react';

import { cn } from '@/lib/utils';
import { buttonVariants } from '@/shared/view/ui';
import Tooltip from '@/shared/view/ui/Tooltip';

/** One header tool: a ghost icon button, set close to its neighbours (gap-0.5). */
export const TOOL = cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), 'size-(--size-tab) rounded-(--radius-tab) max-md:size-(--target-touch)');
/** For a Menu's button, whose own size has to give way first. */
export const MENU_TOOL = 'size-(--size-tab) rounded-(--radius-tab)';

export function CloseTool({ label, onClick, pane = false }: { label: string; onClick: () => void; pane?: boolean }) {
  return (
    <Tooltip content={label} position="bottom">
      <button type="button" onClick={onClick} aria-label={label} data-pane-close={pane || undefined} className={TOOL}>
        <X aria-hidden className="size-4" strokeWidth={1.8} />
      </button>
    </Tooltip>
  );
}

/**
 * Open on desk, or, when the session is on a desk already, Bring back here. `openLabel` and `openIcon`: another way onto
 * the desk (starting a session there).
 */
export function DeskTool({ onDesk, onOpen, onBack, openLabel = 'Open on desk', openIcon = SquareArrowOutUpRight }: { onDesk: string | null; onOpen: () => void; onBack: () => void; openLabel?: string; openIcon?: LucideIcon }) {
  const label = onDesk !== null ? `Bring back here (also on desk ${onDesk})` : openLabel;
  const Icon = onDesk !== null ? SquareArrowDownLeft : openIcon;
  return (
    <Tooltip content={label} position="bottom">
      <button type="button" onClick={onDesk !== null ? onBack : onOpen} aria-label={onDesk !== null ? 'Bring back here' : openLabel} className={TOOL}>
        <Icon aria-hidden className="size-4" strokeWidth={1.8} />
      </button>
    </Tooltip>
  );
}
