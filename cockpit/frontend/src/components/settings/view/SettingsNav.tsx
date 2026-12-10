// Opening another section from inside one (Settings › Spaces' "Change in Subscriptions & APIs"), or a page inside it
// (Settings › EML Plugins' "Switch it in Skills" opens a plugin's page in Settings › Skills): the window provides it.
// Without the window around it (a tab rendered on its own) there is none, and the link is left out.
import { createContext, useContext } from 'react';

import type { SettingsMainTab } from '../types/types';

/** Opens a section of the window, at the page of `item` inside it where the section has one by that id. */
export type SettingsNav = (tab: SettingsMainTab, item?: string) => void;

const NavContext = createContext<{ open: SettingsNav; item: string | null } | null>(null);

/** The window's: how to open a section, and the page inside the section it was opened at (null: its start). */
export const SettingsNavProvider = NavContext.Provider;

/** Opens a section of the window; null outside it. */
export function useSettingsNav(): SettingsNav | null {
  return useContext(NavContext)?.open ?? null;
}

/** The page the section was opened at (an id the section knows); null when it was opened at its start. */
export function useSettingsNavItem(): string | null {
  return useContext(NavContext)?.item ?? null;
}
