// The open sidebar (mockup SidebarV2): text logo with the DEV label and the pin; New task; search;
// Missions · Tasks · Brain · Inbox; the desks; Settings with the version at the foot.
import { ChevronRight, Pencil, Pin, PinOff, Plus, Search, Settings, X } from 'lucide-react';

import { openTaskSearch } from '@/components/command-palette/openTask';
import { MOD } from '@/components/top-bar/shortcuts';
import { useAboutInfo } from '@/hooks/useAboutInfo';
import { cn } from '@/lib/utils';
import { FOCUS, Menu } from '@/shared/view/ui';
import type { DeskState } from '@/stores/usePaneStore';

import { markerLabel } from '../markers';
import { BadgeMarker, RowMarker, SessionMarker } from '../MarkerView';
import { deskKey, type useV2Desks } from './useV2Desks';
import { useV2Nav } from './useV2Nav';
import { V2_ICON_BUTTON, V2_KBD, V2_KEYCOL, V2_LABEL, V2_LEAD, V2_RENAME, V2_ROW, V2_TAG } from './styles';

type Desks = ReturnType<typeof useV2Desks>;

export function V2Panel({ desks, pinned, onTogglePinned, onNewTask, newTaskKey, onShowSettings }: {
  desks: Desks;
  pinned: boolean;
  onTogglePinned: () => void;
  onNewTask: () => void;
  newTaskKey: string | null;
  onShowSettings: (tab?: string) => void;
}) {
  const nav = useV2Nav();
  return (
    <nav aria-label="Cockpit" className="flex h-full flex-col gap-px p-2.5 text-body text-foreground">
      <Header pinned={pinned} onTogglePinned={onTogglePinned} onOpenAbout={() => onShowSettings('about')} />

      <button type="button" onClick={onNewTask} title={newTaskKey ? `New task (${newTaskKey})` : 'New task'}
        className={cn(V2_ROW, 'mb-1 h-8 rounded-lg border border-border bg-card font-semibold text-foreground hover:bg-card')}>
        <span className={V2_LEAD}><Plus aria-hidden className="size-4" /></span>
        <span className={V2_LABEL}>New task</span>
        <span className={V2_KEYCOL}>{newTaskKey && <kbd className={V2_KBD}>{newTaskKey}</kbd>}</span>
      </button>
      <button type="button" onClick={() => openTaskSearch()} title={`Search tasks (${MOD}K)`} className={cn(V2_ROW, 'mb-2 text-(--color-v2-faint)')}>
        <span className={V2_LEAD}><Search aria-hidden className="size-4" /></span>
        <span className={V2_LABEL}>Search tasks…</span>
        <span className={V2_KEYCOL}><kbd className={V2_KBD}>{MOD}K</kbd></span>
      </button>

      {nav.map((item) => (
        <button key={item.key} type="button" onClick={item.onSelect} aria-current={item.current ? 'page' : undefined}
          title={item.hint ? `${item.label} (${item.hint})` : item.label} className={V2_ROW}>
          <span className={V2_LEAD}><item.icon aria-hidden className="size-4" /></span>
          <span className={V2_LABEL}>{item.label}</span>
          <span className={V2_KEYCOL}><RowMarker marker={item.marker} label={item.markerLabel} showCount /></span>
        </button>
      ))}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <DeskList desks={desks} />
      </div>

      <Footer onShowSettings={onShowSettings} />
    </nav>
  );
}

function Header({ pinned, onTogglePinned, onOpenAbout }: { pinned: boolean; onTogglePinned: () => void; onOpenAbout: () => void }) {
  const { info: about } = useAboutInfo();
  return (
    <div className="mb-1.5 flex h-8 flex-shrink-0 items-center gap-2 pr-1 pl-2">
      <button type="button" onClick={onOpenAbout} aria-label={about ? `EML Cockpit ${about.version}: about` : 'EML Cockpit: about'}
        className={cn('flex items-center gap-1.5 rounded-md', FOCUS)}>
        <span className="text-heading font-bold tracking-label">EML</span>
        <span className="text-(--color-v2-faint)">Cockpit</span>
      </button>
      {about?.runMode === 'dev' && (
        <span className="rounded border border-status-you/40 bg-(--color-v2-you-tint) px-1 font-code text-caption leading-4 font-semibold text-you-ink" title={`Development cockpit (${about.version}), not your production cockpit`}>DEV</span>
      )}
      <span className="flex-1" />
      <button type="button" onClick={onTogglePinned} aria-pressed={pinned}
        aria-label={pinned ? 'Sidebar pinned: unpin to let it fold away' : 'Pin the sidebar open'}
        title={pinned ? 'Unpin sidebar' : 'Pin sidebar'} className={cn(V2_ICON_BUTTON, pinned && 'text-foreground')}>
        {pinned ? <Pin aria-hidden className="size-4" /> : <PinOff aria-hidden className="size-4" />}
      </button>
    </div>
  );
}

function DeskList({ desks }: { desks: Desks }) {
  const multiSpace = desks.spaces.length > 1;
  return (
    <div role="group" aria-label="Desks" className="flex flex-col gap-px">
      <div className="mt-3.5 flex h-(--size-v2-row) items-center pr-1.5 pl-2 text-caption font-semibold tracking-label text-(--color-v2-faint)">
        <span className={V2_LABEL}>Desks</span>
        {multiSpace ? (
          <Menu label="New desk" align="start" className={cn(V2_ICON_BUTTON, 'size-5.5')}
            header={<span className="block px-2 pt-1 pb-0.5 text-caption text-muted-foreground">New desk in</span>}
            items={desks.spaces.map((space) => ({ label: space.name, onSelect: () => desks.createDesk(space) }))}>
            <Plus aria-hidden className="size-3.5" />
          </Menu>
        ) : (
          <button type="button" aria-label="New desk" title="New desk" onClick={() => desks.createDesk(desks.spaces[0] ?? null)} className={cn(V2_ICON_BUTTON, 'size-5.5')}>
            <Plus aria-hidden className="size-3.5" />
          </button>
        )}
      </div>
      {desks.desks.map((desk, index) => (
        <DeskRow key={desk.id} desk={desk} index={index} desks={desks} />
      ))}
    </div>
  );
}

function DeskRow({ desk, index, desks }: { desk: DeskState; index: number; desks: Desks }) {
  const key = deskKey(index, MOD);
  const open = desks.isOpen(desk);
  const current = desks.isOpenDesk(desk);
  const space = desks.spaceOf(desk);
  const marker = open ? { kind: 'none' as const } : desks.markerOf(desk);
  const label = markerLabel(marker, 'desk');
  const drop = desks.dropTarget?.id === desk.id ? desks.dropTarget.place : null;
  const sessions = open ? desks.sessionsOf(desk) : [];
  const siblings = desks.siblingsOf(desk);
  return (
    <>
      <div {...desks.deskDragProps(desk)} className={cn('group relative flex items-center', desks.paneDropId === desk.id && 'rounded-md ring-2 ring-ring')}>
        {drop && <span aria-hidden className={cn('pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-foreground', drop === 'before' ? '-top-px' : '-bottom-px')} />}
        {desks.editingId === desk.id ? (
          <input {...desks.renameInputProps(desk.id)} aria-label="Desk name" placeholder="Desk name" maxLength={40} className={V2_RENAME} />
        ) : (
          <div aria-current={current ? 'page' : undefined} className={cn(V2_ROW, 'gap-0 p-0 pr-1.5 text-foreground hover:text-foreground')}>
            <button type="button" aria-expanded={open} onClick={() => desks.toggleOpen(desk)}
              aria-label={open ? `Fold ${desk.name}` : `Show the sessions of ${desk.name}`}
              className={cn('grid h-full w-7 flex-shrink-0 place-items-center rounded-md text-(--color-v2-faint) hover:text-foreground', FOCUS)}>
              <ChevronRight aria-hidden className={cn('size-3 transition-transform duration-(--duration-fast)', open && 'rotate-90')} />
            </button>
            <button type="button" onClick={() => desks.openDesk(desk)} onDoubleClick={() => desks.startEditing(desk.id, desk.name)}
              title={`${desk.name}${space ? ` · ${space.name}` : ''}${key ? ` (${key})` : ''}${label ? ` · ${label}` : ''} · double-click to rename, drag to reorder, drop a pane title here to move the pane`}
              className={cn('flex h-full min-w-0 flex-1 items-center gap-2 rounded-md text-left', FOCUS)}>
              <span className={V2_LABEL}>{desk.name}</span>
              {space && <span className={cn(V2_TAG, 'group-hover:hidden group-focus-within:hidden')}>{space.name}</span>}
            </button>
            <Menu label={`${desk.name} actions`} className="invisible group-focus-within:visible group-hover:visible aria-expanded:visible"
              items={[
                { label: 'Rename desk', icon: Pencil, onSelect: () => desks.startEditing(desk.id, desk.name) },
                { label: 'Close desk', icon: X, destructive: true, disabled: siblings <= 1, onSelect: () => desks.closeDesk(desk, siblings) },
              ]} />
            <span className={V2_KEYCOL}>
              {key ? <kbd className={V2_KBD}>{key}<BadgeMarker marker={marker} label={label} /></kbd> : <RowMarker marker={marker} label={label} />}
            </span>
          </div>
        )}
      </div>
      {sessions.map((s) => (
        <button key={s.pane.id} type="button" onClick={() => desks.openSession(desk, s.pane)}
          aria-current={current && s.pane.id === desk.activePaneId ? 'page' : undefined}
          title={markerLabel(s.marker, 'session') ? `${s.name} · ${markerLabel(s.marker, 'session')}` : s.name}
          className={cn(V2_ROW, 'pl-7')}>
          {/* A session's marker stands before its name, under the desk name's start. */}
          <span className={V2_LEAD}><SessionMarker marker={s.marker} label={markerLabel(s.marker, 'session')} /></span>
          <span className={V2_LABEL}>{s.name}</span>
        </button>
      ))}
    </>
  );
}

function Footer({ onShowSettings }: { onShowSettings: (tab?: string) => void }) {
  const { info: about } = useAboutInfo();
  return (
    <div className="mt-auto flex h-12 flex-shrink-0 items-center gap-2 border-t border-border pt-2.5 pr-1.5 pl-2 text-muted-foreground">
      <button type="button" onClick={() => onShowSettings()} title="Settings · About shows the version"
        className={cn('flex h-(--size-v2-row) items-center gap-2 rounded-md hover:text-foreground', FOCUS)}>
        <Settings aria-hidden className="size-4" />
        Settings
      </button>
      <span className="flex-1" />
      {about && <span className="font-code text-caption text-(--color-v2-faint) tabular-nums">v{about.version}</span>}
    </div>
  );
}
