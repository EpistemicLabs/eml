// Opening another section from inside one (Settings › Spaces' "Change in Subscriptions & APIs"), or a place inside it
// (Settings › EML Plugins' "Switch it in Skills" opens a plugin's page in Settings › Skills): the window provides it.
// A link may ask for the way back: the section it opens then offers "‹ <the section it came from>", which returns to
// that section at the place it was at (its view, space and page, as the section told the window). The window keeps
// that place, as the section it came from closes. Without the window around it (a tab rendered on its own) there is
// none, and the link is left out.
import { createContext, useContext, useEffect } from 'react';

import type { SettingsMainTab } from '../types/types';

/** Where inside a section to open it: the page of an item there, its view and its space, by ids the section knows. */
export interface SettingsPlace {
  item?: string;
  view?: string;
  space?: string;
}

/**
 * Opens a section of the window, at `place` inside it where the section knows it (else at its start); `back`: it offers
 * the way back to the section the link is in, at the place that section last told the window.
 */
export type SettingsNav = (tab: SettingsMainTab, place?: SettingsPlace, options?: { back: boolean }) => void;

/** The way back to the section whose link opened this one: that section's name, and going there. */
export interface SettingsBack {
  label: string;
  go: () => void;
}

interface NavValue {
  open: SettingsNav;
  /** The place the section was opened at; null: its start. */
  place: SettingsPlace | null;
  /** The way back, where the link that opened the section asked for one. */
  back: SettingsBack | null;
  /** Where the open section is now, for a way back to it. */
  here: (place: SettingsPlace) => void;
}

const NavContext = createContext<NavValue | null>(null);

/** The window's: how to open a section, where the section was opened at, the way back, and where it is now. */
export const SettingsNavProvider = NavContext.Provider;

/** Opens a section of the window; null outside it. */
export function useSettingsNav(): SettingsNav | null {
  return useContext(NavContext)?.open ?? null;
}

/** The place the section was opened at; null when it was opened at its start. */
export function useSettingsPlace(): SettingsPlace | null {
  return useContext(NavContext)?.place ?? null;
}

/** The way back to the section whose link opened this one; null when none asked for it. */
export function useSettingsBack(): SettingsBack | null {
  return useContext(NavContext)?.back ?? null;
}

/** Tells the window where the section is now, so a link that asks for the way back returns here. */
export function useSettingsHere({ item, view, space }: SettingsPlace): void {
  const here = useContext(NavContext)?.here;
  useEffect(() => {
    here?.({ ...(item ? { item } : {}), ...(view ? { view } : {}), ...(space ? { space } : {}) });
  }, [here, item, view, space]);
}
