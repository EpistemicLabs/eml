// The cockpit's keyboard shortcuts in one list: the shortcut sheet (?) and ⌘K show it, so a
// shortcut is added here or nowhere. Also the bar order of the desks, which ⌘1–9 counts.
import { useSyncExternalStore } from 'react';

import { detectMac } from '@/components/command-palette/paletteSearch';
import type { DeskState } from '@/stores/usePaneStore';
import { paneSpaceKey, type SpaceInfo } from '@/stores/useSpaceStore';

export const IS_MAC = detectMac();
/** The modifier as the user's keyboard names it. */
export const MOD = IS_MAC ? '⌘' : 'Ctrl';
/**
 * The cockpit's modifier is held: ⌘ on a Mac, Ctrl elsewhere. On a Mac, Ctrl stays the terminal's (Ctrl+N is
 * readline's next line), so ⌘N and ⌘1–9 never take it.
 */
export const modHeld = (e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>, mac = IS_MAC): boolean => (mac ? e.metaKey : e.ctrlKey);

/** Running as an installed app (standalone window), where the page gets keys a browser tab keeps (⌘/Ctrl N, T). */
export function installedApp(): boolean {
  try { return window.matchMedia('(display-mode: standalone)').matches; } catch { return false; }
}

export interface Shortcut {
  /** The keys, in order; "then" separates a sequence. */
  keys: string[];
  label: string;
  group: 'Pages' | 'Tasks page' | 'Desks' | 'Chat' | 'Everywhere';
}

export const SHORTCUTS: Shortcut[] = [
  { keys: ['G', 'then', 'M'], label: 'Missions', group: 'Pages' },
  { keys: ['G', 'then', 'K'], label: 'Tasks, on the tab you had open', group: 'Pages' },
  { keys: ['G', 'then', 'B'], label: 'Brain', group: 'Pages' },
  { keys: ['G', 'then', 'I'], label: 'Inbox', group: 'Pages' },
  { keys: [MOD, '.'], label: 'Open the Inbox from anywhere', group: 'Pages' },
  { keys: ['G', 'then', 'D'], label: 'Back to the desk', group: 'Pages' },
  { keys: ['1', '2', '3'], label: 'Mine, Team or Routines', group: 'Tasks page' },
  { keys: ['V'], label: 'Board or List', group: 'Tasks page' },
  { keys: ['Esc'], label: 'Close the task panel or a dialog', group: 'Tasks page' },
  { keys: [MOD, '1–9'], label: 'Desk 1–9, counted top to bottom in the sidebar', group: 'Desks' },
  { keys: ['G', 'then', 'T'], label: 'Show or hide the tasks card on this desk', group: 'Desks' },
  { keys: [MOD, 'T'], label: 'Show or hide the tasks card on this desk (installed app)', group: 'Desks' },
  { keys: ['Enter'], label: 'Send the message (Shift+Enter for a new line)', group: 'Chat' },
  { keys: [MOD, '↑'], label: "From the message box to the agent's open questions", group: 'Chat' },
  { keys: ['Esc'], label: 'The same, from an empty message box while the agent waits on you', group: 'Chat' },
  { keys: ['Y', 'N', 'C', 'D', 'I'], label: 'Yes, No, Comment, You decide or Ignore on the question in focus', group: 'Chat' },
  { keys: ['1–4'], label: "Pick one of the agent's answer options on the question in focus", group: 'Chat' },
  { keys: ['←', '→'], label: "Move between a question's answers", group: 'Chat' },
  { keys: ['↑', '↓'], label: "Move between the paragraphs of the agent's message in focus (Home, End: first, last)", group: 'Chat' },
  { keys: ['C'], label: 'Comment on the paragraph in focus', group: 'Chat' },
  { keys: ['E'], label: 'Add "Explain this" on the paragraph in focus to your reply', group: 'Chat' },
  { keys: ['↑'], label: 'Bring back your last message, in an empty message box', group: 'Chat' },
  { keys: ['Shift', 'Tab'], label: 'Switch the permission mode, in the message box', group: 'Chat' },
  { keys: ['Esc'], label: 'Stop the agent while it works', group: 'Chat' },
  { keys: [MOD, 'K'], label: 'Search and commands', group: 'Everywhere' },
  { keys: [MOD, ','], label: 'Settings', group: 'Everywhere' },
  { keys: ['?'], label: 'This list of shortcuts', group: 'Everywhere' },
];

/** The keys of a shortcut as one hint string ("G I", "⌘ ."). */
export const keysHint = (keys: string[]) => keys.filter((k) => k !== 'then').join(' ');

/** The sidebar's order, which ⌘1–9 and ⌘K count: every desk of a known space, in one free order across spaces. */
export function flatDesks(desks: DeskState[], spaces: SpaceInfo[]): DeskState[] {
  if (spaces.length === 0) return desks;
  const known = new Set(spaces.map(paneSpaceKey));
  return desks.filter((desk) => known.has(desk.spaceId));
}

export function orderedDesks(desks: DeskState[], spaces: SpaceInfo[]): DeskState[] {
  // Desks are one free order across spaces (decision slice-1-build-choices).
  return flatDesks(desks, spaces);
}

// The shortcut sheet's open state: opened by ?, the palette and Settings.
let sheetOpen = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export function setShortcutSheet(open: boolean): void {
  sheetOpen = open;
  for (const listener of listeners) listener();
}
export function useShortcutSheet(): boolean {
  return useSyncExternalStore(subscribe, () => sheetOpen);
}
