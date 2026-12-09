import type { ProjectSession } from '@/types/app';
import { age } from '@/lib/time';

const NEW_SESSION_NAME = 'New Session';
const PINNED_OPEN_KEY = 'cockpit-sidebar-pinned';

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // storage unavailable: the in-memory state still applies
  }
}

/** Whether the sidebar is kept open (else a rail that opens on hover). Open until someone folds it: a new user sees the menu. */
export const readPinnedOpen = (): boolean => readStorage(PINNED_OPEN_KEY) !== '0';

export const writePinnedOpen = (pinned: boolean): void => writeStorage(PINNED_OPEN_KEY, pinned ? '1' : '0');

export const sessionDisplayName = (session: ProjectSession): string =>
  session.summary ? session.summary : NEW_SESSION_NAME;

/** The age in the UI's one form (lib/time age): "now", "5m ago", "3h ago" …; empty for an invalid date. */
export function compactAge(timeString: string, now: Date): string {
  return timeString ? age(new Date(timeString).getTime(), now.getTime()) : '';
}
