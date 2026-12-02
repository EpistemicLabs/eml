// The collapsed sidebar (mockup SidebarV2Collapsed): the open sidebar's rows at the same heights —
// EML box, New task, search, the four pages, a divider where "Desks" stands, each desk as its
// shortcut (an open desk's sessions as rows of their markers, a ring for one with nothing to show),
// the gear at the foot. Counts show as an orange dot (the number is in the tooltip).
import { Search, Settings } from 'lucide-react';

import { openTaskSearch } from '@/components/command-palette/openTask';
import { MOD } from '@/components/top-bar/shortcuts';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import { markerLabel } from '../markers';
import { BadgeMarker, RowMarker } from '../MarkerView';
import { deskKey, type useV2Desks } from './useV2Desks';
import { useV2Nav } from './useV2Nav';
import { V2_KBD } from './styles';

const CELL = cn('relative grid h-(--size-v2-row) w-full flex-shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-(--color-v2-sidebar-hover) hover:text-foreground aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-card', FOCUS);

export function V2Rail({ desks, onOpen, onNewTask, onShowSettings }: {
  desks: ReturnType<typeof useV2Desks>;
  onOpen: () => void;
  onNewTask: () => void;
  onShowSettings: (tab?: string) => void;
}) {
  const nav = useV2Nav();
  return (
    <div className="flex h-full w-(--size-v2-rail) flex-col gap-px px-2 py-2.5">
      <button type="button" onClick={onOpen} aria-label="EML Cockpit: show sidebar" title="Show sidebar" className={cn('mb-1.5 grid h-8 flex-shrink-0 place-items-center rounded-md', FOCUS)}>
        <span className="grid size-7.5 place-items-center rounded-lg bg-foreground text-caption font-bold tracking-label text-background">EML</span>
      </button>
      <button type="button" onClick={onNewTask} aria-label="New task" title="New task" className={cn('mb-1 grid h-8 flex-shrink-0 place-items-center rounded-lg border border-border bg-card text-heading font-semibold text-foreground', FOCUS)}>
        +
      </button>
      <button type="button" onClick={() => openTaskSearch()} aria-label="Search tasks" title={`Search tasks (${MOD}K)`} className={cn(CELL, 'mb-2 text-(--color-v2-faint)')}>
        <Search aria-hidden className="size-4" />
      </button>
      {nav.map((item) => {
        const label = item.markerLabel ? `${item.label} · ${item.markerLabel}` : item.label;
        return (
          <button key={item.key} type="button" onClick={item.onSelect} aria-current={item.current ? 'page' : undefined} aria-label={label} title={label} className={CELL}>
            <span className="relative">
              <item.icon aria-hidden className="size-4" />
              {/* Collapsed, a count is a dot; the number is in the tooltip. */}
              <BadgeMarker marker={item.marker} label={null} />
            </span>
          </button>
        );
      })}
      <div aria-hidden className="mt-3.5 grid h-(--size-v2-row) flex-shrink-0 place-items-center"><span className="h-px w-6 bg-border" /></div>
      <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto">
        {desks.desks.map((desk, index) => {
          const key = deskKey(index, MOD);
          const open = desks.isOpen(desk);
          const marker = open ? { kind: 'none' as const } : desks.markerOf(desk);
          const what = markerLabel(marker, 'desk');
          const space = desks.spaceOf(desk);
          const label = [desk.name, space?.name, what].filter(Boolean).join(' · ');
          return (
            <div key={desk.id} className="flex flex-col gap-px">
              <button type="button" onClick={() => desks.openDesk(desk)} aria-current={desks.isOpenDesk(desk) ? 'page' : undefined} aria-label={label} title={label} className={CELL}>
                <span className={V2_KBD}>
                  {key ?? desk.name.charAt(0).toUpperCase()}
                  <BadgeMarker marker={marker} label={null} />
                </span>
              </button>
              {open && desks.sessionsOf(desk).map((s) => {
                const sLabel = [s.name, markerLabel(s.marker, 'session')].filter(Boolean).join(' · ');
                return (
                  <button key={s.pane.id} type="button" onClick={() => desks.openSession(desk, s.pane)} aria-label={sLabel} title={sLabel} className={CELL}>
                    {s.marker.kind === 'none'
                      ? <span aria-hidden className="block size-(--size-v2-dot) rounded-full border border-(--color-v2-faint)" />
                      : <RowMarker marker={s.marker} label={null} />}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      <div className="mt-auto flex h-12 flex-shrink-0 items-center justify-center border-t border-border pt-2.5">
        <button type="button" onClick={() => onShowSettings()} aria-label="Settings" title="Settings" className={cn('grid h-(--size-v2-row) w-9 place-items-center rounded-md text-muted-foreground hover:bg-(--color-v2-sidebar-hover) hover:text-foreground', FOCUS)}>
          <Settings aria-hidden className="size-4" />
        </button>
      </div>
    </div>
  );
}
