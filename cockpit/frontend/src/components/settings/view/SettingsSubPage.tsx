// A page inside a section (a space, a plugin): the section's tab says it is open, and the window shows its
// title with a back control ("‹ Spaces") where the section's title was — above it on a desktop, in the top row on a
// phone. Without the window around it (a tab rendered on its own) nothing is shown.
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';

export type SettingsSubPage = {
  /** Changes when what the header shows changes (the id, and the colour or icon in `lead`). */
  key: string;
  title: string;
  /** A colour dot or icon tile before the title. */
  lead?: ReactNode;
  blurb?: string;
  /** Where the back control leads: the section's name. */
  back: string;
  onBack: () => void;
};

const SubPageContext = createContext<((page: SettingsSubPage | null) => void) | null>(null);

export const SettingsSubPageProvider = SubPageContext.Provider;

/** Tells the window a page is open (or none, with null); it closes with the tab. */
export function useSettingsSubPage(page: SettingsSubPage | null): void {
  const set = useContext(SubPageContext);
  const latest = useRef(page);
  latest.current = page;
  const key = page ? [page.key, page.title, page.blurb ?? '', page.back].join('\u0000') : null;
  useEffect(() => {
    if (!set) return;
    const shown = latest.current;
    set(shown ? { ...shown, onBack: () => latest.current?.onBack() } : null);
    return () => set(null);
  }, [set, key]);
}
