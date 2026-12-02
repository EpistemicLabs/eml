// The new interface's sidebar (mockups SidebarV2 and SidebarV2Collapsed; decisions
// navigation-with-missions, sidebar-pin-and-foldable-desks, sidebar-one-marker-per-row,
// slice-1-sidebar-details, slice-1-build-choices, space-choice-where-needed). Collapsed it is a rail
// that opens over the panes while the pointer is on it, as today; the pin keeps it open.
import { useCallback, useEffect, useRef, useState } from 'react';

import { useSidebarState } from '@/components/sidebar/useSidebarState';
import { installedApp, MOD } from '@/components/top-bar/shortcuts';
import { cn } from '@/lib/utils';

import { NewTaskDialog } from './NewTaskDialog';
import { V2Panel } from './V2Panel';
import { V2Rail } from './V2Rail';
import { useV2Desks } from './useV2Desks';

const CLOSE_GRACE_MS = 200;

export function V2Sidebar({ onShowSettings }: { onShowSettings: (tab?: string) => void }) {
  const controller = useSidebarState();
  const desks = useV2Desks({ shortcuts: true });

  // New task: its own window holding today's New session form (decision slice-1-build-choices).
  const [newTask, setNewTask] = useState(false);
  // ⌘/Ctrl N opens it where the cockpit runs as an installed app; a browser tab keeps the key.
  const newTaskKey = installedApp() ? `${MOD}N` : null;
  useEffect(() => {
    if (!newTaskKey) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'n') return;
      e.preventDefault();
      setNewTask(true);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [newTaskKey]);

  const [hovered, setHovered] = useState(false);
  const closeTimer = useRef<number | null>(null);
  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) { window.clearTimeout(closeTimer.current); closeTimer.current = null; }
  }, []);
  const openPanel = useCallback(() => { cancelClose(); setHovered(true); }, [cancelClose]);
  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => { closeTimer.current = null; setHovered(false); }, CLOSE_GRACE_MS);
  }, [cancelClose]);
  useEffect(() => cancelClose, [cancelClose]);

  const pinned = controller.isPinnedOpen;
  const isOpen = pinned || hovered;

  return (
    <>
      <div className={cn('relative h-full flex-shrink-0', pinned ? 'w-(--size-v2-sidebar)' : 'w-(--size-v2-rail)')}>
        <div
          data-v2-sidebar
          onMouseEnter={openPanel}
          onMouseLeave={scheduleClose}
          className={cn(
            'absolute top-0 left-0 z-(--z-modal) h-full overflow-hidden border-r border-border bg-(--color-v2-sidebar) transition-[width] duration-(--duration-fast)',
            isOpen ? 'w-(--size-v2-sidebar)' : 'w-(--size-v2-rail)',
            isOpen && !pinned && 'shadow-overlay',
          )}
        >
          <div className={cn('absolute top-0 left-0 h-full w-(--size-v2-rail) transition-opacity duration-(--duration-fast)', isOpen ? 'pointer-events-none opacity-0' : 'opacity-100')} aria-hidden={isOpen} inert={isOpen}>
            <V2Rail desks={desks} onOpen={openPanel} onNewTask={() => setNewTask(true)} onShowSettings={onShowSettings} />
          </div>
          <div className={cn('absolute top-0 left-0 flex h-full w-(--size-v2-sidebar) flex-col select-none transition-[opacity,visibility] duration-(--duration-fast)', isOpen ? 'opacity-100' : 'pointer-events-none invisible opacity-0')} aria-hidden={!isOpen} inert={!isOpen}>
            <V2Panel
              desks={desks}
              pinned={pinned}
              onTogglePinned={controller.togglePinnedOpen}
              onNewTask={() => setNewTask(true)}
              newTaskKey={newTaskKey}
              onShowSettings={onShowSettings}
            />
          </div>
        </div>
      </div>
      <NewTaskDialog open={newTask} onClose={() => setNewTask(false)} />
    </>
  );
}
