// The Tasks page's quiet header controls (decision 32f29f95, variant B): filters without frames as icon + text +
// chevron, a light grey fill once a filter differs from its default; toggles in the same look; the view switch as
// two small icons. Space is a single choice; people are checkboxes, so this file holds its own small popover.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Archive, Check, ChevronDown, CircleCheck, Columns3, LayoutGrid, List, Users } from 'lucide-react';

import { agentName, type Board, type TasksLayout } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS, POPOVER, ROW } from '@/shared/view/ui';

export const QUIET = cn('inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-ui text-muted-foreground hover:text-foreground', FOCUS);
/** A filter or toggle that differs from its default. */
export const QUIET_SET = 'bg-muted font-medium text-foreground';

function Popover({ label, icon, text, set, children }: { label: string; icon: ReactNode; text: string; set: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); button.current?.focus(); } };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true); };
  }, [open]);
  return (
    <div ref={box} className="relative inline-flex">
      <button ref={button} type="button" aria-label={`${label}: ${text}`} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)} className={cn(QUIET, set && QUIET_SET)}>
        {icon}
        <span className="max-w-40 truncate">{text}</span>
        <ChevronDown aria-hidden className="size-3 text-muted-foreground" />
      </button>
      {open && (
        <div id={id} role="menu" aria-label={label} className={cn(POPOVER, 'absolute left-0 top-full mt-1 flex max-h-80 min-w-48 flex-col overflow-y-auto')}>
          {children(() => { setOpen(false); button.current?.focus(); })}
        </div>
      )}
    </div>
  );
}

function Item({ role, checked, onSelect, children }: { role: 'menuitemradio' | 'menuitemcheckbox'; checked: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button type="button" role={role} aria-checked={checked} onClick={onSelect} className={cn(ROW, 'text-ui')}>
      <Check aria-hidden className={cn('size-3.5 shrink-0', !checked && 'invisible')} />
      <span className="min-w-0 truncate">{children}</span>
    </button>
  );
}

/** Space first (decision 32f29f95): All spaces or one. */
export function SpaceFilter({ spaceId, spaces, onChange }: { spaceId: string | null; spaces: Board['spaces']; onChange: (spaceId: string | null) => void }) {
  const name = spaces.find((s) => s.id === spaceId)?.name ?? 'All spaces';
  return (
    <Popover label="Space" icon={<LayoutGrid aria-hidden className="size-3.5" />} text={name} set={spaceId !== null}>
      {(close) => (
        <>
          <Item role="menuitemradio" checked={spaceId === null} onSelect={() => { onChange(null); close(); }}>All spaces</Item>
          {spaces.map((s) => <Item key={s.id} role="menuitemradio" checked={spaceId === s.id} onSelect={() => { onChange(s.id); close(); }}>{s.name}</Item>)}
        </>
      )}
    </Popover>
  );
}

/** Team's and Routines' people: Everyone, or one checkbox per person and agent. */
export function PeopleFilter({ people, options, viewer, onChange }: { people: string[] | null; options: Array<{ id: string; kind: 'person' | 'agent' }>; viewer: string; onChange: (people: string[] | null) => void }) {
  const nameOf = (id: string) => (id === viewer ? 'You' : agentName(id));
  const text = people === null ? 'Everyone' : people.length === 1 ? nameOf(people[0]) : `${people.length} people`;
  const toggle = (id: string) => {
    const next = people === null ? [id] : people.includes(id) ? people.filter((p) => p !== id) : [...people, id];
    onChange(next.length ? next : null);
  };
  return (
    <Popover label="People" icon={<Users aria-hidden className="size-3.5" />} text={text} set={people !== null}>
      {() => (
        <>
          <Item role="menuitemcheckbox" checked={people === null} onSelect={() => onChange(null)}>Everyone</Item>
          {options.map((o) => (
            <Item key={o.id} role="menuitemcheckbox" checked={Boolean(people?.includes(o.id))} onSelect={() => toggle(o.id)}>
              {nameOf(o.id)}{o.kind === 'agent' && <span className="text-muted-foreground"> · agent</span>}
            </Item>
          ))}
        </>
      )}
    </Popover>
  );
}

/** Show done and Show backlog: grey while on, remembered (decisions 3cf12fbc, 4da160c0). */
export function ToggleFilter({ label, title, on, kind, onChange }: { label: string; title: string; on: boolean; kind: 'done' | 'backlog'; onChange: (on: boolean) => void }) {
  const Icon = kind === 'done' ? CircleCheck : Archive;
  return (
    <button type="button" aria-pressed={on} title={title} onClick={() => onChange(!on)} className={cn(QUIET, on && QUIET_SET)}>
      <Icon aria-hidden className="size-3.5" />
      {label}
    </button>
  );
}

/** Board or list, two small icons; the active one grey. */
export function LayoutSwitch({ layout, onChange }: { layout: TasksLayout; onChange: (layout: TasksLayout) => void }) {
  const icon = (value: TasksLayout, label: string, Icon: typeof List) => (
    <button type="button" aria-label={label} title={label} aria-pressed={layout === value} onClick={() => onChange(value)}
      className={cn('grid size-7 place-items-center rounded-md text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground', FOCUS)}>
      <Icon aria-hidden className="size-3.75" />
    </button>
  );
  return (
    <div role="group" aria-label="View" className="inline-flex gap-0.5">
      {icon('board', 'Board', Columns3)}
      {icon('list', 'List', List)}
    </div>
  );
}
