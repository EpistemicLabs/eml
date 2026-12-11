// A phone screen (decision phone-chat-floating-glass-top, mockup v4): one solid row on top, the screen's content, and
// an optional bar pinned at the bottom. The row is as tall as a touch target; its divider shows only once content
// scrolls under it. The Inbox list, a task and a chat (in the Inbox and on a desk) are all built from it, so their
// headers look and behave the same.
import * as React from 'react';
import { ChevronLeft } from 'lucide-react';

import { cn } from '@/lib/utils';

import { FOCUS } from './styles';

/** A phone header's icon button: a full touch target, quiet until pressed. */
export const PHONE_ICON = cn('flex size-(--target-touch) shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-(--color-v2-hover) active:bg-muted', FOCUS);

/** Under the status bar, unless a banner above already keeps clear of it (the shell's banners are the `.peer`). */
const PHONE_TOP = '[.peer:empty~*_&]:pt-[env(safe-area-inset-top)]';

/** Whether something in the screen is scrolled: the header draws its divider then. */
const Scrolled = React.createContext(false);

export function PhoneScreen({ header, footer, children, label, id, ref }: {
  header: React.ReactNode;
  /** Pinned under the content, above the home indicator. */
  footer?: React.ReactNode;
  children: React.ReactNode;
  label: string;
  id?: string;
  ref?: React.Ref<HTMLElement>;
}) {
  const [scrolled, setScrolled] = React.useState(false);
  // Scroll events don't bubble, but they pass the screen while capturing: whichever scroller moved last decides.
  const onScroll = (event: React.UIEvent) => {
    const target = event.target;
    if (target instanceof HTMLElement) setScrolled(target.scrollTop > 0);
  };
  return (
    // Full height in a block parent too (a desk's pane), not only as a flex child.
    <section aria-label={label} id={id} ref={ref} className={cn('flex h-full min-h-0 min-w-0 flex-1 flex-col bg-card', PHONE_TOP)}>
      <Scrolled.Provider value={scrolled}>{header}</Scrolled.Provider>
      <div className="relative flex min-h-0 flex-1 flex-col" onScrollCapture={onScroll}>{children}</div>
      {footer && <div className="shrink-0" style={{ paddingBottom: 'var(--bottom-inset, 0px)' }}>{footer}</div>}
    </section>
  );
}

/** The screen's one top row: what leads (☰ or ‹ back), the title, and up to two tools at the end. */
export function PhoneHeader({ leading, children, trailing }: {
  leading: React.ReactNode;
  children: React.ReactNode;
  trailing?: React.ReactNode;
}) {
  const scrolled = React.useContext(Scrolled);
  return (
    <header data-scrolled={scrolled || undefined}
      className={cn('flex h-(--target-touch) shrink-0 items-center gap-1 border-b px-1 transition-colors duration-(--duration-fast)', scrolled ? 'border-border' : 'border-transparent')}>
      {leading}
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      {trailing && <span className="flex shrink-0 items-center">{trailing}</span>}
    </header>
  );
}

/** ‹ back: with a label it names where it goes ("‹ Inbox"), without one it is an icon with `ariaLabel`. */
export function PhoneBack({ label, ariaLabel, onClick }: { label?: string; ariaLabel?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={label ? undefined : ariaLabel}
      className={cn(label ? 'inline-flex h-(--target-touch) shrink-0 items-center gap-0.5 rounded-lg pr-2 pl-1 text-body font-medium text-foreground hover:bg-(--color-v2-hover)' : PHONE_ICON, FOCUS)}>
      <ChevronLeft aria-hidden className="size-5" strokeWidth={1.8} />
      {label}
    </button>
  );
}

export function PhoneIconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-label={label} onClick={onClick} className={PHONE_ICON}>{children}</button>;
}

/**
 * One of a phone's stacked screens (the Inbox list under a task, a task under its chat): all stay mounted, so going
 * back finds the list scrolled where it was and the chat's draft kept; only the one in front is visible and reachable.
 * Hidden, not unmounted, as the desks are.
 */
export function PhoneLayer({ shown, children }: { shown: boolean; children: React.ReactNode }) {
  return (
    <div aria-hidden={!shown || undefined} inert={!shown} className="absolute inset-0 flex min-h-0 min-w-0 flex-col" // Inherit, not visible: an explicit visible would show through a hidden ancestor (as PaneGrid's panes).
      style={{ visibility: shown ? 'inherit' : 'hidden' }}>
      {children}
    </div>
  );
}
