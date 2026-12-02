// The new sidebar's desks: one flat list across spaces in a free order (decision
// desks-flat-order-geist-fonts), each foldable to show its chat sessions (decision
// sidebar-pin-and-foldable-desks), with one marker each. Open, rename, new and close come from
// the old sidebar's useDeskNav unchanged; the flat drag and ⌘/Ctrl 1–9 by list position live here.
import React, { useEffect, useMemo, useState } from 'react';

import { endPaneDrag, getDraggedPane } from '@/components/app/paneDrag';
import { useDeskNav } from '@/components/sidebar/nav/useDeskNav';
import { useAllSessions } from '@/components/sidebar/useAllSessions';
import * as paneStore from '@/stores/usePaneStore';
import type { DeskState, PaneState } from '@/stores/usePaneStore';
import { flatDesks } from '@/components/top-bar/shortcuts';
import { paneSpaceKey, useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';
import { setTopView } from '@/stores/useTopViewStore';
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

export function useV2Desks({ shortcuts = false }: { shortcuts?: boolean } = {}) {
  const nav = useDeskNav();
  const allDesks = paneStore.useDesks();
  const spaceList = useSpaces();
  // As in the old sidebar and ⌘K, only desks of a space the cockpit knows (flatDesks).
  const desks = useMemo(() => flatDesks(allDesks, spaceList), [allDesks, spaceList]);
  const turns = useTurnStore();
  const { sessions } = useAllSessions(true);
  const byId = useMemo(() => new Map((sessions ?? []).map((s) => [s.id, s])), [sessions]);

  // Spaces by their pane key, for a desk's space tag and for new desks.
  const spaces: SpaceInfo[] = nav.sections.flatMap((s) => (s.space ? [s.space] : []));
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

  // Folded open desks, remembered per browser.
  const [open, setOpen] = useState<Set<string>>(readOpen);
  const isOpen = (desk: DeskState) => open.has(desk.id);
  const toggleOpen = (desk: DeskState) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(desk.id)) next.delete(desk.id); else next.add(desk.id);
    writeOpen(next);
    return next;
  });

  // ⌘/Ctrl + 1–9: the Nth desk of the list. Capture phase, so a focused terminal can't swallow it;
  // keyed off e.code, not while renaming (as the old sidebar).
  useEffect(() => {
    if (!shortcuts) return;
    const handler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || nav.editingId) return;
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
  }, [desks, nav.editingId, shortcuts]);

  /** A new desk in this space, named and then renamed in place (as the old sidebar). */
  const createDesk = (space: SpaceInfo | null) => {
    const key = space ? paneSpaceKey(space) : null;
    const section = nav.sections.find((s) => s.key === key) ?? { space, key, desks: allDesks.filter((d) => d.spaceId === key) };
    nav.createDesk(section);
  };

  const openSession = (desk: DeskState, pane: PaneState) => {
    setTopView('desks');
    paneStore.activateDesk(desk.id);
    paneStore.activatePane(pane.id);
  };

  // Drag: desks anywhere in the list; a pane (by its title) onto a desk that can take it.
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; place: Place } | null>(null);
  const [paneDropId, setPaneDropId] = useState<string | null>(null);
  const endDrag = () => { setDragging(null); setDropTarget(null); setPaneDropId(null); };

  const deskDragProps = (desk: DeskState) => ({
    draggable: nav.editingId !== desk.id,
    onDragStart: (event: React.DragEvent<HTMLElement>) => {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', desk.name);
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
    desks, spaces, spaceOf, siblingsOf, sessionsOf, markerOf,
    isOpen, toggleOpen, createDesk, openSession,
    openDesk: nav.openDesk, isOpenDesk: nav.isOpenDesk, closeDesk: nav.closeDesk,
    editingId: nav.editingId, startEditing: nav.startEditing, renameInputProps: nav.renameInputProps,
    topView: nav.topView, dropTarget, paneDropId, deskDragProps,
  };
}
