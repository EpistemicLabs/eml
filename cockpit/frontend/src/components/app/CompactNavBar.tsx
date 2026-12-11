import { Menu, X } from 'lucide-react';

import * as paneStore from '@/stores/usePaneStore';
import { canClosePane, closePane, hasPhoneHeader } from '@/lib/pane-close';
import { useTopView } from '@/stores/useTopViewStore';
import { useTaskView } from '@/stores/useTaskViewStore';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

/**
 * The compact (phone) layout's navigation: the menu and closing the shown pane,
 * floating above it. Everything else is in the side panel. Solid, since nothing may
 * blur above terminal text. Screens with a header of their own (the Inbox, a session's chat:
 * mockup v4's PhoneHeader) put ☰ there and × in their ⋯ menu; this bar steps aside for them.
 */

/** The shown phone screen draws its own header row, so the floating bar is not there. */
export function usePhoneOwnHeader(): boolean {
  const topView = useTopView();
  const taskView = useTaskView().view;
  const activeDesk = paneStore.useActiveDesk();
  const activePaneId = paneStore.useActivePaneId();
  const panes = activeDesk?.panes ?? [];
  const shownPane = panes.find((pane) => pane.id === activePaneId) ?? panes[0];
  if (topView === 'tasks') return taskView === 'inbox';
  return topView === 'desks' && hasPhoneHeader(shownPane);
}

const CAPSULE_BUTTON_CLASS = cn(
  "relative flex size-(--target-touch) items-center justify-center rounded-full text-foreground after:absolute after:-inset-0.5 after:content-[''] active:bg-foreground/12 disabled:opacity-40",
  FOCUS,
);

export default function CompactNavBar({ onOpenMenu }: { onOpenMenu: () => void }) {
  const activeDesk = paneStore.useActiveDesk();
  const activePaneId = paneStore.useActivePaneId();
  const panes = activeDesk?.panes ?? [];
  const shownPane = panes.find((pane) => pane.id === activePaneId) ?? panes[0];
  const capsule = 'rounded-full glass-solid';
  const canClose = canClosePane(shownPane, panes.length);
  if (usePhoneOwnHeader()) return null;

  return (
    <>
      <div className="pointer-events-none absolute inset-x-2 top-[calc(env(safe-area-inset-top)+var(--pad-shell-top))] z-(--z-chrome) flex items-center justify-between">
        <div className={cn('pointer-events-auto', capsule)}>
          <button type="button" className={CAPSULE_BUTTON_CLASS} aria-label="Navigation" onClick={onOpenMenu}>
            <Menu aria-hidden className="size-5" />
          </button>
        </div>
        <div className={cn('pointer-events-auto', capsule)}>
          <button
            type="button"
            className={CAPSULE_BUTTON_CLASS}
            aria-label="Close pane"
            disabled={!canClose}
            onClick={() => shownPane && closePane(shownPane.id)}
          >
            <X aria-hidden className="size-5" />
          </button>
        </div>
      </div>
    </>
  );
}
