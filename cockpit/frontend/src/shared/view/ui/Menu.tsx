import * as React from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, MoreHorizontal } from 'lucide-react';

import { cn } from '@/lib/utils';

import { FOCUS, POPOVER, ROW } from './styles';

export type MenuItem = {
  label: string;
  /** Left out on an entry with `items`: it opens them. */
  onSelect?: () => void;
  /** A submenu (Park ▸): opens beside the entry on a click, a hover or the right arrow; the left arrow closes it. */
  items?: MenuItem[];
  /** A line above the entry, setting it apart from the ones before. */
  divider?: boolean;
  icon?: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  /** Deletes or closes something: drawn in the error red. */
  destructive?: boolean;
  disabled?: boolean;
  /** One of a set to pick from (a pane's view): the picked one carries a check. */
  checked?: boolean;
};

/** The space a menu keeps to the window's edge. */
const EDGE = 8;

/**
 * A ··· button with a menu of actions. The menu opens below the button (above when there is no
 * room), takes the arrow keys, Home and End, closes on Escape, Tab or a click beside it, and gives
 * the focus back to the button. It portals to the body, so a scrolling or clipped parent can't cut it.
 */
export function Menu({ label, items, className, children, header, footer, align = 'end', buttonRef }: {
  label: string;
  items: MenuItem[];
  className?: string;
  /** What the button shows; ··· when left out. */
  children?: React.ReactNode;
  /** Read-only content above the actions, e.g. what they act on. */
  header?: React.ReactNode;
  /** Read-only content below the actions, e.g. what choosing one does. */
  footer?: React.ReactNode;
  /** Which edge of the button the menu lines up with: its right edge (default) or its left. */
  align?: 'start' | 'end';
  /** Its button, for a form it opens to give the focus back to. */
  buttonRef?: React.RefObject<HTMLButtonElement | null>;
}) {
  const [open, setOpen] = React.useState(false);
  const [place, setPlace] = React.useState<{ top?: number; bottom?: number; left: number; maxHeight: number } | null>(null);
  const ownButton = React.useRef<HTMLButtonElement>(null);
  const trigger = buttonRef ?? ownButton;
  const menu = React.useRef<HTMLDivElement>(null);
  const subMenu = React.useRef<HTMLDivElement>(null);
  const menuId = React.useId();
  // The open submenu: which entry, and where it shows (beside the entry, kept inside the window).
  const [sub, setSub] = React.useState<{ label: string; focus: boolean } | null>(null);
  const [subPlace, setSubPlace] = React.useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const subEntry = React.useRef<HTMLButtonElement | null>(null);

  const enabled = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])') ?? [])];
  const close = React.useCallback((refocus = true) => {
    setOpen(false);
    setSub(null);
    if (refocus) trigger.current?.focus();
  }, [trigger]);

  const position = React.useCallback(() => {
    if (!trigger.current) return;
    const rect = trigger.current.getBoundingClientRect();
    // Its button was scrolled out of the window: there is nothing left to hang from.
    if (rect.bottom < 0 || rect.top > window.innerHeight) { close(false); return; }
    const width = menu.current?.offsetWidth ?? 0, height = menu.current?.scrollHeight ?? 0;
    // Kept inside the window on every side: at an edge it moves in, and one taller than the room scrolls.
    const left = Math.max(EDGE, Math.min(align === 'start' ? rect.left : rect.right - width, window.innerWidth - width - EDGE));
    const below = window.innerHeight - rect.bottom - EDGE, above = rect.top - EDGE;
    const up = height > below && above > below;
    setPlace(up ? { bottom: window.innerHeight - rect.top, left, maxHeight: above } : { top: rect.bottom, left, maxHeight: below });
  }, [align, close, trigger]);

  React.useLayoutEffect(() => { if (open) position(); else setPlace(null); }, [open, position]);
  // Once it shows: a hidden entry takes no focus.
  const placed = place !== null;
  React.useLayoutEffect(() => { if (open && placed) enabled()[0]?.focus({ preventScroll: true }); }, [open, placed]);

  React.useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !subMenu.current?.contains(target) && !trigger.current?.contains(target)) close(false);
    };
    // Esc closes it wherever the focus is. It follows its button when the page scrolls or the window changes.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      // In a submenu Esc goes back to its entry; else it closes the menu.
      if (subMenu.current?.contains(document.activeElement)) { setSub(null); subEntry.current?.focus(); } else close();
    };
    const moved = (event: Event) => { if (!menu.current?.contains(event.target as Node) && !subMenu.current?.contains(event.target as Node)) { setSub(null); position(); } };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    document.addEventListener('scroll', moved, true);
    window.addEventListener('resize', moved);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('scroll', moved, true);
      window.removeEventListener('resize', moved);
    };
  }, [open, close, position, trigger]);

  // The submenu beside its entry: to the right, else to the left where the window has no room.
  React.useLayoutEffect(() => {
    if (!sub || !subEntry.current) { setSubPlace(null); return; }
    const rect = subEntry.current.getBoundingClientRect();
    const width = subMenu.current?.offsetWidth ?? 0, height = subMenu.current?.scrollHeight ?? 0;
    const left = rect.right + width + EDGE <= window.innerWidth ? rect.right : Math.max(EDGE, rect.left - width);
    const top = Math.max(EDGE, Math.min(rect.top - 4, window.innerHeight - height - EDGE));
    setSubPlace({ top, left, maxHeight: window.innerHeight - top - EDGE });
  }, [sub]);
  const subShown = subPlace !== null;
  React.useLayoutEffect(() => {
    if (sub?.focus && subShown) subMenu.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus({ preventScroll: true });
  }, [sub, subShown]);

  const onSubKey = (event: React.KeyboardEvent) => {
    const list = [...(subMenu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])') ?? [])];
    const at = list.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => { event.preventDefault(); list[(i + list.length) % list.length]?.focus(); };
    if (event.key === 'ArrowDown') go(at + 1);
    else if (event.key === 'ArrowUp') go(at - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(list.length - 1);
    else if (event.key === 'ArrowLeft') { event.preventDefault(); setSub(null); subEntry.current?.focus(); }
    else if (event.key === 'Tab') close(false);
  };

  const row = (item: MenuItem, inSub: boolean) => {
    const opens = Boolean(item.items) && !inSub;
    const expanded = opens && sub?.label === item.label;
    return (
      <React.Fragment key={item.label}>
        {item.divider && <hr aria-hidden className="mx-1 my-1 border-0 border-t border-border" />}
        <button
          ref={expanded ? (el) => { subEntry.current = el; } : undefined}
          type="button"
          role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
          aria-checked={item.checked}
          aria-haspopup={opens ? 'menu' : undefined}
          aria-expanded={opens ? expanded : undefined}
          disabled={item.disabled}
          onPointerEnter={inSub ? undefined : (event) => {
            if (opens) { subEntry.current = event.currentTarget; if (!expanded) setSub({ label: item.label, focus: false }); } else setSub(null);
          }}
          onKeyDown={opens ? (event) => {
            if (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') { event.preventDefault(); subEntry.current = event.currentTarget; setSub({ label: item.label, focus: true }); }
          } : undefined}
          onClick={(event) => {
            if (opens) { subEntry.current = event.currentTarget; setSub(expanded ? null : { label: item.label, focus: event.detail === 0 }); return; }
            close(); item.onSelect?.();
          }}
          className={cn(ROW, 'disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-transparent', item.destructive && 'text-stopped-ink', expanded && 'bg-(--color-v2-selected)')}
        >
          {item.icon && <item.icon aria-hidden className="size-4 flex-shrink-0" />}
          {item.label}
          {item.checked && <Check aria-hidden className="ml-auto size-4 flex-shrink-0" />}
          {opens && <ChevronRight aria-hidden className="ml-auto size-4 flex-shrink-0 text-muted-foreground" />}
        </button>
      </React.Fragment>
    );
  };
  const openSub = sub ? items.find((i) => i.label === sub.label && i.items) : undefined;

  const onMenuKey = (event: React.KeyboardEvent) => {
    if (subMenu.current?.contains(event.target as Node)) return;
    const list = enabled();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => { event.preventDefault(); list[(i + list.length) % list.length]?.focus(); };
    if (event.key === 'ArrowDown') go(at + 1);
    else if (event.key === 'ArrowUp') go(at - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(list.length - 1);
    else if (event.key === 'Tab') close(false);
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={(event) => { event.stopPropagation(); setOpen((v) => !v); }}
        onKeyDown={(event) => { if (event.key === 'ArrowDown' && !open) { event.preventDefault(); setOpen(true); } }}
        className={cn('grid size-(--target-min) flex-shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-(--color-v2-hover) hover:text-foreground', FOCUS, className)}
      >
        {children ?? <MoreHorizontal aria-hidden className="size-4" />}
      </button>
      {open && createPortal(
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          style={place ? { ...place, position: 'fixed' } : { position: 'fixed', visibility: 'hidden' }}
          className={cn(POPOVER, 'min-w-(--size-menu) overflow-y-auto text-body')}
        >
          {header}
          {items.map((item) => row(item, false))}
          {footer}
        </div>,
        document.body,
      )}
      {open && openSub && createPortal(
        <div
          ref={subMenu}
          role="menu"
          aria-label={openSub.label}
          onKeyDown={onSubKey}
          style={subPlace ? { ...subPlace, position: 'fixed' } : { position: 'fixed', visibility: 'hidden' }}
          className={cn(POPOVER, 'min-w-(--size-menu) overflow-y-auto text-body')}
        >
          {openSub.items!.map((item) => row(item, true))}
        </div>,
        document.body,
      )}
    </>
  );
}
