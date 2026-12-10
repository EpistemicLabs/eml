// Opening another section from inside one (Settings › Spaces' "Change in Subscriptions & APIs"), or a place inside it
// (Settings › EML Plugins' "Switch it in Skills" opens a plugin's page in Settings › Skills): the window provides it.
// Without the window around it (a tab rendered on its own) there is none, and the link is left out.
import { createContext, useContext } from 'react';

import type { SettingsMainTab } from '../types/types';

/** Where inside a section to open it: the page of an item there, by an id the section knows. */
export interface SettingsPlace {
  item?: string;
}

/** Opens a section of the window, at `place` inside it where the section knows it (else at its start). */
export type SettingsNav = (tab: SettingsMainTab, place?: SettingsPlace) => void;

const NavContext = createContext<{ open: SettingsNav; place: SettingsPlace | null } | null>(null);

/** The window's: how to open a section, and the place inside the section it was opened at (null: its start). */
export const SettingsNavProvider = NavContext.Provider;

/** Opens a section of the window; null outside it. */
export function useSettingsNav(): SettingsNav | null {
  return useContext(NavContext)?.open ?? null;
}

/** The place the section was opened at; null when it was opened at its start. */
export function useSettingsPlace(): SettingsPlace | null {
  return useContext(NavContext)?.place ?? null;
}
