// Opening another section from inside one (Settings › Spaces' "Change in Subscriptions & APIs"): the window
// provides it. Without the window around it (a tab rendered on its own) there is none, and the link is left out.
import { createContext, useContext } from 'react';

import type { SettingsMainTab } from '../types/types';

const NavContext = createContext<((tab: SettingsMainTab) => void) | null>(null);

export const SettingsNavProvider = NavContext.Provider;

/** Opens a section of the window; null outside it. */
export function useSettingsNav(): ((tab: SettingsMainTab) => void) | null {
  return useContext(NavContext);
}
