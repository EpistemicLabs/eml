// The desks as the sidebar shows them, and everything you can do to them: open, rename, create,
// close, reorder by drag, move a pane onto a desk, ⌘/Ctrl 1–9. One flat list across spaces in a
// free order (decision desks-flat-order-geist-fonts); each desk folds open to show its chat sessions
// (decision sidebar-pin-and-foldable-desks) and carries one marker (decision
// sidebar-one-marker-per-row). Each desk owns its own panes (usePaneStore), so opening a desk swaps
// the whole pane grid.
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { endPaneDrag, getDraggedPane } from '@/components/app/paneDrag';
import { useAllSessions } from '@/components/sidebar/useAllSessions';
import { flatDesks, modHeld } from '@/components/top-bar/shortcuts';
import * as paneStore from '@/stores/usePaneStore';
import type { DeskState, PaneState } from '@/stores/usePaneStore';
import { loadSpaces, paneSpaceKey, useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';
import { setTopView, useTopView } from '@/stores/useTopViewStore';
import { isUnseenDone, useTurnStore } from '@/stores/useTurnStateStore';

import { type Marker, sessionMarker, strongest } from '../markers';

type Place = 'before' | 'after';

const OPEN_KEY = 'cockpit-v2-open-desks';
function readOpen(): Set<string> {
  try { const raw = localStorage.getItem(OPEN_KEY); return new Set(raw ? (JSON.parse(raw) as string[]) : []); } catch { return new Set(); }
}
function writeOpen(ids: Set<string>): void {
  try { localStorage.setItem(OPEN_KEY, JSON.stringify([...ids])); } catch { /* the fold state is a convenience */ }
}

/** Before or after the row under the pointer, by its vertical middle. */
const placeOf = (event: React.DragEvent<HTMLElement>): Place => {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
};

/** A chat session on a desk, as a row under the desk. */
export interface DeskSession { pane: PaneState; sessionId: string; name: string; marker: Marker }

/** The ⌘ shortcut of the desk at this list position, the first nine only. */
export function deskKey(index: number, mod: string): string | null {
  return index < 9 ? `${mod}${index + 1}` : null;
}

/** `shortcuts`: register ⌘/Ctrl 1–9 (only the one sidebar that is mounted does). */
export function useDeskNav({ shortcuts = false }: { shortcuts?: boolean } = {}) {
  const allDesks = paneStore.useDesks();
  const activeDeskId = paneStore.useActiveDeskId();
  const spaces = useSpaces();
  const topView = useTopView();
  const turns = useTurnStore();
  const { sessions } = useAllSessions(true);
  const byId = useMemo(() => new Map((sessions ?? []).map((s) => [s.id, s])), [sessions]);

  useEffect(() => { void loadSpaces(); }, []);

  // Only desks of a space the cockpit knows, in the order ⌘K numbers them (flatDesks).
  const desks = useMemo(() => flatDesks(allDesks, spaces), [allDesks, spaces]);
  const spaceOf = (desk: DeskState): SpaceInfo | undefined => spaces.find((space) => paneSpaceKey(space) === desk.spaceId);
  const siblingsOf = (desk: DeskState): number => allDesks.filter((d) => d.spaceId === desk.spaceId).length;

  // Only chat sessions sit under a desk (decision slice-1-build-choices).
  const sessionsOf = (desk: DeskState): DeskSession[] => desk.panes
    .filter((pane): pane is PaneState & { sessionId: string } => pane.paneView === 'chat' && Boolean(pane.sessionId))
    .map((pane) => {
      const session = byId.get(pane.sessionId);
      return {
        pane,
        sessionId: pane.sessionId,
        name: session?.summary || pane.title || pane.label || 'New session',
        marker: sessionMarker({
          failed: session?.attention?.kind === 'failed',
          question: session?.attention?.kind === 'question',
          turn: turns.turns[pane.sessionId]?.state,
          unseenDone: isUnseenDone(turns, pane.sessionId),
        }),
      };
    });
  const markerOf = (desk: DeskState): Marker => strongest(sessionsOf(desk).map((s) => s.marker));

  // Desks folded open to show their sessions, remembered per browser.
  const [open, setOpen] = useState<Set<string>>(readOpen);
  const isOpen = (desk: DeskState) => open.has(desk.id);
  const toggleOpen = (desk: DeskState) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(desk.id)) next.delete(desk.id); else next.add(desk.id);
    writeOpen(next);
    return next;
  });

  // Renaming a desk in place.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);
  useEffect(() => { if (editingId) { inputRef.current?.focus(); inputRef.current?.select(); } }, [editingId]);
  const startEditing = (id: string, current: string) => { setDraft(current); setEditingId(id); };
  const commitRename = (id: string) => {
    setEditingId(null);
    const trimmed = draft.trim();
    if (trimmed) paneStore.renameDesk(id, trimmed);
  };
  const renameInputProps = (id: string) => ({
    ref: inputRef,
    value: draft,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value),
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') { event.preventDefault(); cancelRef.current = false; event.currentTarget.blur(); }
      else if (event.key === 'Escape') { event.preventDefault(); cancelRef.current = true; event.currentTarget.blur(); }
    },
    onBlur: () => {
      if (cancelRef.current) { cancelRef.current = false; setEditingId(null); return; }
      commitRename(id);
    },
  });

  // ⌘ + 1–9 (Ctrl elsewhere; never Ctrl on a Mac): the Nth desk of the list. Capture phase, so a focused terminal can't swallow it;
  // keyed off e.code so it doesn't depend on the keyboard layout; not while renaming.
  useEffect(() => {
    if (!shortcuts) return;
    const handler = (e: KeyboardEvent) => {
      if (!modHeld(e) || e.shiftKey || e.altKey || editingId) return;
      const match = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      const target = match ? desks[Number(match[1]) - 1] : undefined;
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      setTopView('desks');
      paneStore.activateDesk(target.id);
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, [desks, editingId, shortcuts]);

  const openDesk = (desk: DeskState) => { setTopView('desks'); paneStore.activateDesk(desk.id); };
  const isOpenDesk = (desk: DeskState) => topView === 'desks' && desk.id === activeDeskId;
  const openSession = (desk: DeskState, pane: PaneState) => {
    setTopView('desks');
    paneStore.activateDesk(desk.id);
    paneStore.activatePane(pane.id);
  };
  /** A new desk in this space, named and then renamed in place. */
  const createDesk = (space: SpaceInfo | null) => {
    setTopView('desks');
    const key = space ? paneSpaceKey(space) : null;
    const count = allDesks.filter((d) => d.spaceId === key).length;
    const id = paneStore.createDesk({ name: `Desk ${count + 1}`, spaceId: key });
    startEditing(id, '');
  };
  const closeDesk = (desk: DeskState, siblings: number) => {
    if (siblings <= 1) return;
    if (desk.panes.some((p) => p.sessionId) && !window.confirm(`Close the "${desk.name}" desk and its terminals?`)) return;
    setEditingId(null);
    paneStore.removeDesk(desk.id);
  };

  // Drag: desks anywhere in the list; a pane (by its title) onto a desk that can take it.
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; place: Place } | null>(null);
  const [paneDropId, setPaneDropId] = useState<string | null>(null);
  const endDrag = () => { setDragging(null); setDropTarget(null); setPaneDropId(null); };

  const deskDragProps = (desk: DeskState) => ({
    draggable: editingId !== desk.id,
    onDragStart: (event: React.DragEvent<HTMLElement>) => {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', desk.name); // Firefox only starts a drag that carries data.
      endPaneDrag();
      setDragging(desk.id);
    },
    onDragOver: (event: React.DragEvent<HTMLElement>) => {
      const paneId = getDraggedPane();
      if (paneId) {
        if (!paneStore.canMovePaneToDesk(paneId, desk.id)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (paneDropId !== desk.id) setPaneDropId(desk.id);
        return;
      }
      if (!dragging || dragging === desk.id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const place = placeOf(event);
      if (dropTarget?.id !== desk.id || dropTarget.place !== place) setDropTarget({ id: desk.id, place });
    },
    onDragLeave: (event: React.DragEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      if (dropTarget?.id === desk.id) setDropTarget(null);
      if (paneDropId === desk.id) setPaneDropId(null);
    },
    onDrop: (event: React.DragEvent<HTMLElement>) => {
      event.preventDefault();
      const paneId = getDraggedPane();
      if (paneId) { endPaneDrag(); setTopView('desks'); paneStore.movePaneToDesk(paneId, desk.id); }
      if (dragging && dropTarget?.id === desk.id) paneStore.moveDeskFlat(dragging, desk.id, dropTarget.place);
      endDrag();
    },
    onDragEnd: endDrag,
  });

  return {
    desks, spaces, topView, spaceOf, siblingsOf, sessionsOf, markerOf,
    isOpen, toggleOpen, openDesk, isOpenDesk, openSession, createDesk, closeDesk,
    editingId, startEditing, renameInputProps,
    dropTarget, paneDropId, deskDragProps,
  };
}

export type DeskNav = ReturnType<typeof useDeskNav>;
