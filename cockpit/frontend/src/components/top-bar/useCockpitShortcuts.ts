// The app-wide shortcuts that are not the desks' (⌘1–9, useDeskNav) or ⌘K's (CommandPalette), one scheme
// (decision 6522df6f, task fc4284f3):
// - ⌘ keys work from anywhere, in the capture phase so a focused terminal cannot swallow them: ⌘. the Inbox,
//   ⌘, Settings, ⌘T the desk's tasks card in an installed app (a browser tab keeps ⌘T).
// - G then a letter goes to a page, only when nobody types: M Missions, K Tasks, B Brain, I Inbox, D the desk,
//   T the desk's tasks card. Once G started a sequence, the next key belongs to it wherever the focus is: it is
//   taken in the capture phase, ahead of a focused element's own letters (a chat question's D or I).
// - Plain keys act where you are: on the Tasks page 1/2/3 pick Mine/Team/Routines and V switches Board and
//   List, while no task window or dialog is open; ? opens the shortcut sheet.
import { useEffect } from 'react';

import type { TasksTab } from '@/lib/task-board';
import { getActiveDeskId } from '@/stores/usePaneStore';
import { getTaskBoardPage, openItemIn } from '@/stores/useTaskBoardPageStore';
import { getTaskFilter, setTaskFilter } from '@/stores/useTaskFilterStore';
import { toggleTasksCard } from '@/stores/useTasksCardStore';
import { getTaskView, lastTasksTab, setTaskView, type TaskView } from '@/stores/useTaskViewStore';
import { getTopView, setTopView } from '@/stores/useTopViewStore';

import { installedApp, IS_MAC, setShortcutSheet } from './shortcuts';

/** How long G waits for its second key. */
const SEQUENCE_MS = 1200;

export function openTaskView(view: TaskView): void {
  setTaskView(view);
  setTopView('tasks');
}

/** G then a letter. */
const GO: Record<string, () => void> = {
  m: () => setTopView('missions'),
  k: () => openTaskView(lastTasksTab()),
  b: () => setTopView('brain'),
  i: () => openTaskView('inbox'),
  d: () => setTopView('desks'),
  t: () => toggleTasksCard(getActiveDeskId()),
};

const TAB_KEYS: Record<string, TasksTab> = { 1: 'mine', 2: 'team', 3: 'routines' };

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && Boolean(target.closest('input, textarea, select, [contenteditable="true"], .xterm'));

const MODIFIER_KEYS = new Set(['Shift', 'Meta', 'Control', 'Alt', 'CapsLock']);

/** The Tasks page is in front with its board or list (no task window, no dialog): its tab, else null. */
function tasksPageInFront(): TasksTab | null {
  if (getTopView() !== 'tasks') return null;
  const view = getTaskView();
  if (view === 'inbox' || openItemIn(getTaskBoardPage(), view)) return null;
  if (document.querySelector('[role="dialog"]')) return null;
  return view;
}

export function useCockpitShortcuts(openSettings: () => void): void {
  useEffect(() => {
    let waitingForGo = 0;
    const stopWaiting = () => { window.clearTimeout(waitingForGo); waitingForGo = 0; };

    const onCapture = (e: KeyboardEvent) => {
      if (waitingForGo) {
        if (MODIFIER_KEYS.has(e.key)) return;
        stopWaiting();
        const go = !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e.target) ? GO[e.key.toLowerCase()] : undefined;
        if (go) { e.preventDefault(); e.stopPropagation(); go(); return; }
      }
      const mod = IS_MAC ? e.metaKey : e.ctrlKey;
      if (!mod || e.altKey || e.shiftKey) return;
      if (e.key === '.') { e.preventDefault(); e.stopPropagation(); openTaskView('inbox'); }
      else if (e.key === ',') { e.preventDefault(); e.stopPropagation(); openSettings(); }
      else if (e.key.toLowerCase() === 't' && installedApp()) { e.preventDefault(); e.stopPropagation(); toggleTasksCard(getActiveDeskId()); }
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typing(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === 'g') { stopWaiting(); waitingForGo = window.setTimeout(() => { waitingForGo = 0; }, SEQUENCE_MS); return; }
      if (e.key === '?') { e.preventDefault(); setShortcutSheet(true); return; }
      const tab = tasksPageInFront();
      if (!tab) return;
      const pick = TAB_KEYS[key];
      if (pick) { e.preventDefault(); if (pick !== tab) setTaskView(pick); }
      else if (key === 'v' && tab !== 'routines') { e.preventDefault(); setTaskFilter({ layout: getTaskFilter().layout === 'board' ? 'list' : 'board' }); }
    };

    document.addEventListener('keydown', onCapture, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onCapture, true);
      document.removeEventListener('keydown', onKey);
      stopWaiting();
    };
  }, [openSettings]);
}
