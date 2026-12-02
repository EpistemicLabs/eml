// The "New interface" switch (Settings › Preferences, decision redesign-behind-a-switch): the
// redesigned UI (components/v2) next to the old one, default off. Per browser, in localStorage.
// The page reloads after a change, so the value is read once at load and does not change while
// the page runs; a phone-sized window always keeps the old UI (useCompactLayout).
import { useSyncExternalStore } from 'react';

import { COMPACT_LAYOUT_QUERY, useCompactLayout } from '@/hooks/useCompactLayout';

export const NEW_INTERFACE_KEY = 'cockpit-new-interface';
/** The class on <html> while the new interface is on screen: index.css scopes its tokens under it. */
export const NEW_INTERFACE_CLASS = 'ui-v2';
/** How long the notice shows before the page reloads. */
export const NEW_INTERFACE_RELOAD_MS = 1200;

function read(): boolean {
  try { return localStorage.getItem(NEW_INTERFACE_KEY) === '1'; } catch { return false; }
}

let enabled = read();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Whether the switch is on (the stored setting, whatever the window size). */
export function getNewInterface(): boolean {
  return enabled;
}

export function useNewInterface(): boolean {
  return useSyncExternalStore(subscribe, getNewInterface);
}

/** Store the switch. The caller reloads the page (reloadForNewInterface) so every pane remounts once. */
export function setNewInterface(next: boolean): void {
  if (enabled === next) return;
  enabled = next;
  try {
    if (next) localStorage.setItem(NEW_INTERFACE_KEY, '1');
    else localStorage.removeItem(NEW_INTERFACE_KEY);
  } catch { /* not stored: the reload brings back the old value */ }
  for (const listener of listeners) listener();
}

/** Reload after the notice has shown. */
export function reloadForNewInterface(): void {
  window.setTimeout(() => window.location.reload(), NEW_INTERFACE_RELOAD_MS);
}

/** The new interface is on screen: the switch is on and the window is not phone-sized. */
export function isNewInterfaceActive(): boolean {
  const compact = typeof window.matchMedia === 'function' && window.matchMedia(COMPACT_LAYOUT_QUERY).matches;
  return enabled && !compact;
}

export function useNewInterfaceActive(): boolean {
  const on = useNewInterface();
  const compact = useCompactLayout();
  return on && !compact;
}

/** Tests only: re-read the stored value. */
export function reloadNewInterfaceForTest(): void {
  enabled = read();
  for (const listener of listeners) listener();
}
