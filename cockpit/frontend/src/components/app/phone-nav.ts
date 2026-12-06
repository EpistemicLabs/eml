// The phone's ☰: the screens that draw their own header (the Inbox, a desk's chat) open the sidebar drawer from it.
// AppContent provides it; elsewhere it does nothing.
import { createContext, useContext } from 'react';

export const PhoneNavContext = createContext<{ openDrawer: () => void }>({ openDrawer: () => {} });

export const usePhoneNav = () => useContext(PhoneNavContext);
