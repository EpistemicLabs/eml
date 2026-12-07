import { useCallback, useEffect, useRef, useState } from 'react';

import { installedApp, MOD, modHeld } from '@/components/top-bar/shortcuts';
import { useSoftKeyboardOpen } from '@/hooks/useSoftKeyboardOpen';
import { APP_HEIGHT_VAR } from '@/hooks/useVisibleViewportHeight';
import { cn } from '@/lib/utils';
import { InviteDialog } from '../nav/InviteDialog';
import { DeskList, InviteRow, NavFooter, NavHeader, NavRail, NewTaskRow, PageNav, SearchTasks } from '../nav/SidebarNav';
import { useDeskNav } from '../nav/useDeskNav';
import type { SidebarDrawer, SidebarProps } from '../types';
import { useSidebarState } from '../useSidebarState';
import { NEW_TASK_EVENT, NewTaskDialog } from './subcomponents/NewTaskDialog';

const CLOSE_GRACE_MS = 200;

/**
 * The cockpit's one navigation (decision cockpit-sidebar-replaces-top-bar; mockups SidebarV2 and
 * SidebarV2Collapsed): pinned open, or a rail that opens over the panes while the pointer is on it;
 * on a phone, a drawer the page opens, with the same rows made taller for touch.
 */
export default function Sidebar({ drawer, onShowSettings }: SidebarProps & { drawer?: SidebarDrawer }) {
  const controller = useSidebarState();
  const keyboardOpen = useSoftKeyboardOpen();
  const desks = useDeskNav({ shortcuts: true });

  // New task: its own window holding today's New session form (decision slice-1-build-choices).
  const [newTask, setNewTask] = useState(false);
  // The prompt it starts with: the entry from "Ask an agent to check this", else empty.
  const [newTaskPrompt, setNewTaskPrompt] = useState('');
  const openNewTask = () => { drawer?.onClose(); setNewTask(true); };
  // Every way in but the Brain's starts empty: the prompt is cleared whenever the window closes.
  const closeNewTask = () => { setNewTask(false); setNewTaskPrompt(''); };
  useEffect(() => {
    const onOpen = (e: Event) => { setNewTaskPrompt((e as CustomEvent<{ prompt?: string }>).detail?.prompt ?? ''); setNewTask(true); };
    window.addEventListener(NEW_TASK_EVENT, onOpen);
    return () => window.removeEventListener(NEW_TASK_EVENT, onOpen);
  }, []);
  // Invite a friend: a dialog over the page, from the row, the rail or the like prompt's 👍.
  const [invite, setInvite] = useState(false);
  const openInvite = () => setInvite(true);
  // ⌘/Ctrl N opens it where the cockpit runs as an installed app; a browser tab keeps the key.
  const newTaskKey = installedApp() ? `${MOD}N` : null;
  useEffect(() => {
    if (!newTaskKey) return;
    const onKey = (e: KeyboardEvent) => {
      if (!modHeld(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'n') return;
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
  // Kept open or a rail, for the page to read (data-sidebar on <html>): a list · task · chat window's list column is
  // wider beside the rail (--container-window-list). Opening the rail on hover is no change; a phone's drawer sets none.
  useEffect(() => {
    if (drawer) return;
    const root = document.documentElement;
    root.dataset.sidebar = pinned ? 'pinned' : 'rail';
    return () => { delete root.dataset.sidebar; };
  }, [drawer, pinned]);
  const onNavigate = drawer?.onClose;

  const panel = (
    <nav aria-label="Cockpit" className="flex h-full flex-col gap-px p-2.5 text-body text-foreground">
      <NavHeader
        pinned={pinned}
        onTogglePinned={drawer ? undefined : controller.togglePinnedOpen}
        onClose={drawer?.onClose}
        onOpenAbout={() => onShowSettings('about')}
      />
      <NewTaskRow onNewTask={openNewTask} newTaskKey={newTaskKey} />
      <SearchTasks onNavigate={onNavigate} />
      <PageNav onNavigate={onNavigate} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <DeskList desks={desks} onNavigate={onNavigate} />
      </div>
      <InviteRow onOpenInvite={openInvite} onNavigate={onNavigate} />
      <NavFooter onShowSettings={onShowSettings} />
    </nav>
  );

  // Phone: no rail and no hover; the panel slides in over the page and a tap beside it closes it.
  if (drawer) {
    return (
      <>
        <div
          data-sidebar-drawer
          className={cn(
            'fixed inset-0 z-(--z-modal) bg-(--scrim) transition-opacity duration-(--duration-fast)',
            drawer.open ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
          aria-hidden
          onClick={drawer.onClose}
        />
        <div
          role="dialog"
          aria-label="Navigation"
          aria-hidden={!drawer.open}
          inert={!drawer.open}
          data-sidebar-drawer
          // Sized to the visible viewport like the app: a raised keyboard would cover its lower part.
          style={{ height: `var(${APP_HEIGHT_VAR}, 100dvh)` }}
          className={cn(
            'fixed top-0 left-0 z-(--z-modal) flex w-(--size-sidebar-drawer) flex-col border-r border-border bg-(--color-v2-sidebar) select-none',
            // Rows tall enough to tap.
            '[--size-v2-row:var(--target-comfortable)]',
            // Off screen its shadow would still fall on the page's left edge.
            drawer.open && 'shadow-modal',
            'pt-[env(safe-area-inset-top)] transition-transform duration-(--duration-fast) [-webkit-touch-callout:none]',
            !keyboardOpen && 'pb-[env(safe-area-inset-bottom)]',
            drawer.open ? 'translate-x-0' : '-translate-x-full',
          )}
        >
          {panel}
        </div>
        <NewTaskDialog open={newTask} initialPrompt={newTaskPrompt} onClose={closeNewTask} />
        <InviteDialog open={invite} onClose={() => setInvite(false)} />
      </>
    );
  }

  return (
    <>
      <div className={cn('relative h-full flex-shrink-0', pinned ? 'w-(--size-v2-sidebar)' : 'w-(--size-v2-rail)')}>
        <div
          data-sidebar
          onMouseEnter={openPanel}
          onMouseLeave={scheduleClose}
          className={cn(
            'absolute top-0 left-0 z-(--z-modal) h-full overflow-hidden border-r border-border bg-(--color-v2-sidebar) transition-[width] duration-(--duration-fast)',
            isOpen ? 'w-(--size-v2-sidebar)' : 'w-(--size-v2-rail)',
            isOpen && !pinned && 'shadow-overlay',
          )}
        >
          <div className={cn('absolute top-0 left-0 h-full w-(--size-v2-rail) transition-opacity duration-(--duration-fast)', isOpen ? 'pointer-events-none opacity-0' : 'opacity-100')} aria-hidden={isOpen} inert={isOpen}>
            <NavRail desks={desks} onOpen={openPanel} onNewTask={() => setNewTask(true)} onShowSettings={onShowSettings} onOpenInvite={openInvite} />
          </div>
          <div className={cn('absolute top-0 left-0 flex h-full w-(--size-v2-sidebar) flex-col select-none transition-[opacity,visibility] duration-(--duration-fast)', isOpen ? 'opacity-100' : 'pointer-events-none invisible opacity-0')} aria-hidden={!isOpen} inert={!isOpen}>
            {panel}
          </div>
        </div>
      </div>
      <NewTaskDialog open={newTask} initialPrompt={newTaskPrompt} onClose={closeNewTask} />
      <InviteDialog open={invite} onClose={() => setInvite(false)} />
    </>
  );
}
