// A quiet header filter (decision page-header-quiet-controls, variant B): icon + text + chevron without a frame,
// a light grey fill once it differs from its default. Its menu holds one choice (Space) or checkboxes (people,
// several at once) and stays open while picking; Escape or a click beside it closes it.
import { Check, ChevronDown } from 'lucide-react';
import { type ComponentType, useEffect, useId, useRef, useState } from 'react';

import { cn } from '@/lib/utils';
import { FOCUS, POPOVER } from '@/shared/view/ui';

export const QUIET = cn('inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-ui text-muted-foreground hover:text-foreground', FOCUS);
export const QUIET_SET = 'bg-(--color-v2-picked) font-medium text-foreground';

export interface FilterOption { value: string; label: string; icon?: ComponentType<{ className?: string; 'aria-hidden'?: boolean }> }

export function FilterMenu({ label, icon: Icon, text, set, options, picked, multiple, onPick }: {
  /** What it filters, for a screen reader: "Space", "People". */
  label: string;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean; strokeWidth?: number }>;
  /** What the button says now: "All spaces", "Everyone", "2 people". */
  text: string;
  /** It differs from its default. */
  set: boolean;
  options: FilterOption[];
  picked: ReadonlySet<string>;
  /** Checkboxes (several at once) instead of one choice. */
  multiple?: boolean;
  onPick: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); button.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    menu.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus({ preventScroll: true });
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);

  const role = multiple ? 'menuitemcheckbox' : 'menuitemradio';
  return (
    <span className="relative">
      <button ref={button} type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${label}: ${text}`}
        onClick={() => setOpen((o) => !o)} className={cn(QUIET, set && QUIET_SET)}>
        <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.6} />
        {text}
        <ChevronDown aria-hidden className="size-3 shrink-0 text-(--color-v2-faint)" />
      </button>
      {open && (
        <div ref={menu} id={id} role="menu" aria-label={label} className={cn(POPOVER, 'absolute top-full right-0 mt-1 flex min-w-48 flex-col')}>
          {options.map((o) => {
            const on = picked.has(o.value);
            const OptionIcon = o.icon;
            return (
              <button key={o.value} type="button" role={role} aria-checked={on}
                onClick={() => { onPick(o.value); if (!multiple) { setOpen(false); button.current?.focus(); } }}
                className={cn('flex h-8 items-center gap-2 rounded-md px-2 text-left text-body hover:bg-muted', FOCUS)}>
                <span className="grid size-4 shrink-0 place-items-center">{on && <Check aria-hidden className="size-3.5" />}</span>
                {OptionIcon && <OptionIcon aria-hidden className="size-3.5 shrink-0 text-(--color-v2-faint)" />}
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </span>
  );
}
