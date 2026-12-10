// Underline tabs for the views a section switches between (the phone Inbox's Task | Chat): Agents' agents, Models'
// CLIs, Spaces' Local | Shared, EML Plugins' Installed | Spaces | Add plugin. A value you set is a SettingsSegmented.
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

type SettingsTabsProps<T extends string> = {
  items: ReadonlyArray<{ id: T; label: ReactNode }>;
  value: T | undefined;
  onChange: (id: T) => void;
  ariaLabel: string;
  className?: string;
};

export default function SettingsTabs<T extends string>({ items, value, onChange, ariaLabel, className }: SettingsTabsProps<T>) {
  const list = useRef<HTMLDivElement>(null);
  // Many tabs scroll sideways; one picked elsewhere comes into view.
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [value]);

  // Arrow keys, Home and End move between the tabs and pick the one they land on.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = items.findIndex((item) => item.id === value);
    const last = items.length - 1;
    const next = { ArrowRight: index + 1 > last ? 0 : index + 1, ArrowLeft: index - 1 < 0 ? last : index - 1, Home: 0, End: last }[event.key];
    if (next === undefined || items.length === 0) return;
    event.preventDefault();
    onChange(items[next].id);
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <div ref={list} role="tablist" aria-label={ariaLabel} onKeyDown={onKeyDown} className={cn('flex gap-1 overflow-x-auto border-b border-border', className)}>
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected || (value === undefined && item === items[0]) ? 0 : -1}
            onClick={() => onChange(item.id)}
            className={cn(
              '-mb-px flex min-h-9 flex-shrink-0 items-center gap-2 border-b-2 border-transparent px-2.5 text-body font-medium whitespace-nowrap text-muted-foreground hover:text-foreground',
              'aria-selected:border-foreground aria-selected:font-semibold aria-selected:text-foreground max-md:min-h-(--target-touch)',
              FOCUS,
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
