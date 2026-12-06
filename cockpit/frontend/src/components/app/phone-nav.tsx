// The phone's ☰: the screens that draw their own header (the Inbox, a desk's chat) open the sidebar drawer from it.
// AppContent provides it; elsewhere it does nothing.
import { createContext, useContext } from 'react';
import { Menu as MenuIcon } from 'lucide-react';

import { PhoneIconButton } from '@/shared/view/ui';

export const PhoneNavContext = createContext<{ openDrawer: () => void }>({ openDrawer: () => {} });

export const usePhoneNav = () => useContext(PhoneNavContext);

/** ☰ at the start of a phone header: opens the sidebar drawer. */
export function PhoneMenuButton() {
  const { openDrawer } = usePhoneNav();
  return (
    <PhoneIconButton label="Open the sidebar" onClick={openDrawer}>
      <MenuIcon aria-hidden className="size-5" strokeWidth={1.6} />
    </PhoneIconButton>
  );
}
