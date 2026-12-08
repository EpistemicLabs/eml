// The cockpit's navigation (mockups SidebarV2 and SidebarV2Collapsed; decisions
// navigation-with-missions, sidebar-pin-and-foldable-desks, sidebar-one-marker-per-row,
// slice-1-sidebar-details, slice-1-build-choices, space-choice-where-needed): the EML logo with the
// DEV label and the pin (on a phone the close button), New task, search, Missions · Tasks · Brain ·
// Inbox, the desks, Invite a friend (or "Do you like EML?" in its place), Settings with the version at the foot;
// collapsed, the same rows as a rail.
// `onNavigate` runs after a pick, so the phone's drawer closes.
import { ChevronRight, Pencil, Pin, PinOff, Plus, Search, Settings, ThumbsDown, ThumbsUp, UserPlus, X } from 'lucide-react';

import { openTaskSearch } from '@/components/command-palette/openTask';
import { MOD } from '@/components/top-bar/shortcuts';
import { useAboutInfo } from '@/hooks/useAboutInfo';
import { useReferral } from '@/lib/referral';
import { cn } from '@/lib/utils';
import { FOCUS, Menu } from '@/shared/view/ui';
import type { DeskState } from '@/stores/usePaneStore';

import { markerLabel } from '../markers';
import { BadgeMarker, RowMarker, SessionMarker } from './Marker';
import { deskKey, type DeskNav } from './useDeskNav';
import { useInviteRow } from './useInviteRow';
import { useNavRows } from './useNavRows';
import { V2_ICON_BUTTON, V2_KBD, V2_KEYCOL, V2_LABEL, V2_LEAD, V2_RENAME, V2_ROW, V2_TAG } from './styles';

/** The logo (opens Settings › About), the DEV label, and the pin; on a phone the close button instead. */
export function NavHeader({ pinned, onTogglePinned, onClose, onOpenAbout }: {
  pinned: boolean;
  onTogglePinned?: () => void;
  onClose?: () => void;
  onOpenAbout: () => void;
}) {
  const { info: about } = useAboutInfo();
  return (
    <div className="mb-1.5 flex h-8 flex-shrink-0 items-center gap-2 pr-1">
      <button type="button" onClick={onOpenAbout} aria-label={about ? `EML Cockpit ${about.version}: about` : 'EML Cockpit: about'}
        className={cn('flex items-center gap-1.5 rounded-md', FOCUS)}>
        {/* EML is centred in a box as wide as the rail's content (panel p-2.5 + w-9 = rail px-2 + its
            centre), so it stands where the collapsed rail shows it and does not move when the sidebar opens. */}
        <span className="grid w-9 place-items-center text-heading font-bold tracking-label">EML</span>
        <span className="text-(--color-v2-faint)">Cockpit</span>
      </button>
      {about?.runMode === 'dev' && (
        <span className="rounded border border-status-you/40 bg-(--color-v2-you-tint) px-1 font-code text-caption leading-4 font-semibold text-you-ink" title={`Development cockpit (${about.version}), not your production cockpit`}>DEV</span>
      )}
      <span className="flex-1" />
      {onTogglePinned && (
        <button type="button" onClick={onTogglePinned} aria-pressed={pinned}
          aria-label={pinned ? 'Sidebar pinned: unpin to let it fold away' : 'Pin the sidebar open'}
          title={pinned ? 'Unpin sidebar' : 'Pin sidebar'} className={cn(V2_ICON_BUTTON, pinned && 'text-foreground')}>
          {pinned ? <Pin aria-hidden className="size-3.5" /> : <PinOff aria-hidden className="size-3.5" />}
        </button>
      )}
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Close navigation" className={cn(V2_ICON_BUTTON, 'size-(--target-touch)')}>
          <X aria-hidden className="size-5" />
        </button>
      )}
    </div>
  );
}

/** New task: opens its own window (decision slice-1-build-choices). */
export function NewTaskRow({ onNewTask, newTaskKey }: { onNewTask: () => void; newTaskKey: string | null }) {
  return (
    <button type="button" onClick={onNewTask} title={newTaskKey ? `New task (${newTaskKey})` : 'New task'}
      className={cn(V2_ROW, 'mb-1 h-8 rounded-lg border border-border bg-card font-semibold text-foreground hover:bg-card')}>
      <span className={V2_LEAD}><Plus aria-hidden className="size-4" /></span>
      <span className={V2_LABEL}>New task</span>
      <span className={V2_KEYCOL}>{newTaskKey && <kbd className={V2_KBD}>{newTaskKey}</kbd>}</span>
    </button>
  );
}

/** Search tasks…: the ⌘K palette on its Open task page. */
export function SearchTasks({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <button type="button" onClick={() => { openTaskSearch(); onNavigate?.(); }} title={`Search tasks (${MOD}K)`} className={cn(V2_ROW, 'mb-2 text-(--color-v2-faint)')}>
      <span className={V2_LEAD}><Search aria-hidden className="size-4" /></span>
      <span className={V2_LABEL}>Search tasks…</span>
      <span className={V2_KEYCOL}><kbd className={V2_KBD}>{MOD}K</kbd></span>
    </button>
  );
}

/** The four pages, Missions · Tasks · Brain · Inbox, each with its one marker. */
export function PageNav({ onNavigate }: { onNavigate?: () => void }) {
  const rows = useNavRows();
  return (
    <>
      {rows.map((item) => (
        <button key={item.key} type="button" onClick={() => { item.onSelect(); onNavigate?.(); }} aria-current={item.current ? 'page' : undefined}
          title={item.hint ? `${item.label} (${item.hint})` : item.label} className={V2_ROW}>
          <span className={V2_LEAD}><item.icon aria-hidden className="size-4" /></span>
          <span className={V2_LABEL}>{item.label}</span>
          <span className={V2_KEYCOL}><RowMarker marker={item.marker} label={item.markerLabel} showCount /></span>
        </button>
      ))}
    </>
  );
}

/** The desks: one flat list across spaces, "+" for a new desk (with more than one space, it asks which). */
export function DeskList({ desks, onNavigate }: { desks: DeskNav; onNavigate?: () => void }) {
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
        <DeskRow key={desk.id} desk={desk} index={index} desks={desks} onNavigate={onNavigate} />
      ))}
    </div>
  );
}

const HOVER_HIDE = 'group-hover:hidden group-focus-within:hidden group-has-[[aria-haspopup=menu][aria-expanded=true]]:hidden';

function DeskRow({ desk, index, desks, onNavigate }: { desk: DeskState; index: number; desks: DeskNav; onNavigate?: () => void }) {
  const key = deskKey(index, MOD);
  const open = desks.isOpen(desk);
  const current = desks.isOpenDesk(desk);
  const space = desks.spaceOf(desk);
  const marker = open ? { kind: 'none' as const } : desks.markerOf(desk);
  const label = markerLabel(marker, 'desk');
  const drop = desks.dropTarget?.id === desk.id ? desks.dropTarget.place : null;
  const sessions = open ? desks.sessionsOf(desk) : [];
  return (
    <>
      <div {...desks.deskDragProps(desk)} className={cn('group relative flex items-center', desks.paneDropId === desk.id && 'rounded-md ring-2 ring-ring')}>
        {drop && <span aria-hidden className={cn('pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-foreground', drop === 'before' ? '-top-px' : '-bottom-px')} />}
        {desks.editingId === desk.id ? (
          <input {...desks.renameInputProps(desk.id)} aria-label="Desk name" placeholder="Desk name" maxLength={40} className={V2_RENAME} />
        ) : (
          <div aria-current={current ? 'page' : undefined} className={cn(V2_ROW, 'gap-0 p-0 pr-1.5')}>
            <button type="button" aria-expanded={open} onClick={() => desks.toggleOpen(desk)}
              aria-label={open ? `Fold ${desk.name}` : `Show the sessions of ${desk.name}`}
              className={cn('grid h-full w-7 flex-shrink-0 place-items-center rounded-md text-(--color-v2-faint) hover:text-foreground', FOCUS)}>
              <ChevronRight aria-hidden className={cn('size-3 transition-transform duration-(--duration-fast)', open && 'rotate-90')} />
            </button>
            <button type="button" onClick={() => { desks.openDesk(desk); onNavigate?.(); }} onDoubleClick={() => desks.startEditing(desk.id, desk.name)}
              title={`${desk.name}${space ? ` · ${space.name}` : ''}${key ? ` (${key})` : ''}${label ? ` · ${label}` : ''} · double-click to rename, drag to reorder, drop a pane title here to move the pane`}
              className={cn('flex h-full min-w-0 flex-1 items-center gap-2 rounded-md text-left', FOCUS)}>
              <span className={V2_LABEL}>{desk.name}</span>
            </button>
            {/* At rest: the space tag right next to the shortcut. On hover (or focus, or while the menu
                is open) both give way to the ⋯ menu. */}
            <span className={cn('flex flex-shrink-0 items-center gap-1.5', HOVER_HIDE)}>
              {space && <span className={V2_TAG}>{space.name}</span>}
              <span className={V2_KEYCOL}>
                {key ? <kbd className={V2_KBD}>{key}<BadgeMarker marker={marker} label={label} /></kbd> : <RowMarker marker={marker} label={label} />}
              </span>
            </span>
            <Menu label={`${desk.name} actions`} className="hidden group-focus-within:grid group-hover:grid aria-expanded:grid"
              items={[
                { label: 'Rename desk', icon: Pencil, onSelect: () => desks.startEditing(desk.id, desk.name) },
                { label: 'Close desk', icon: X, destructive: true, onSelect: () => desks.closeDesk(desk) },
              ]} />
          </div>
        )}
      </div>
      {sessions.map((s) => (
        <button key={s.pane.id} type="button" onClick={() => { desks.openSession(desk, s.pane); onNavigate?.(); }}
          aria-current={current && s.pane.id === desk.activePaneId ? 'page' : undefined}
          title={markerLabel(s.marker, 'session') ? `${s.name} · ${markerLabel(s.marker, 'session')}` : s.name}
          className={cn(V2_ROW, 'pl-7')}>
          {/* A session's marker sits centred in a column as wide as a state icon, so the small idle ring and every icon
              share one centre line under the desk name; its name follows. */}
          <span data-session-marker className="flex w-(--size-state-icon) shrink-0 items-center justify-center"><SessionMarker marker={s.marker} label={markerLabel(s.marker, 'session')} /></span>
          <span className={V2_LABEL}>{s.name}</span>
        </button>
      ))}
    </>
  );
}

/**
 * Invite a friend with the invites left, right above Settings; "Do you like EML?" in its place when it is due
 * (useInviteRow). Nothing without an account login.
 */
export function InviteRow({ onOpenInvite, onNavigate }: { onOpenInvite: () => void; onNavigate?: () => void }) {
  const open = () => { onOpenInvite(); onNavigate?.(); };
  const row = useInviteRow(open);
  if (!row.referral) return null;
  if (row.prompt) {
    return (
      <div role="group" aria-label="Do you like EML?" className={cn(V2_ROW, 'gap-1 pr-0.5 text-foreground hover:bg-transparent')}>
        <span className={V2_LABEL}>Do you like EML?</span>
        <span className="flex flex-shrink-0">
          <button type="button" disabled={row.busy} onClick={row.like} aria-label="Yes, I like EML" title="Yes" className={cn(V2_ICON_BUTTON, 'size-6')}>
            <ThumbsUp aria-hidden className="size-3.5" />
          </button>
          <button type="button" disabled={row.busy} onClick={row.dislike} aria-label="No, tell EML what is missing" title="No: tell us what is missing" className={cn(V2_ICON_BUTTON, 'size-6')}>
            <ThumbsDown aria-hidden className="size-3.5" />
          </button>
          <button type="button" disabled={row.busy} onClick={row.dismiss} aria-label="Not now" title="Not now" className={cn(V2_ICON_BUTTON, 'size-6')}>
            <X aria-hidden className="size-3.5" />
          </button>
        </span>
      </div>
    );
  }
  const { left } = row.referral;
  return (
    <button type="button" onClick={open} title={`Invite a friend · ${left} left`} className={V2_ROW}>
      <span className={V2_LEAD}><UserPlus aria-hidden className="size-4" /></span>
      <span className={V2_LABEL}>Invite a friend</span>
      <span className={cn(V2_TAG, 'tabular-nums')}>{left} left</span>
    </button>
  );
}

/** Settings, and the cockpit's version. */
export function NavFooter({ onShowSettings }: { onShowSettings: (tab?: string) => void }) {
  const { info: about } = useAboutInfo();
  return (
    <div className="mt-auto flex h-12 flex-shrink-0 items-center gap-2 pr-1.5 pl-2 text-muted-foreground">
      <button type="button" onClick={() => onShowSettings()} title="Settings · About shows the version"
        className={cn('flex h-(--size-v2-row) items-center gap-2 rounded-md hover:text-foreground', FOCUS)}>
        <Settings aria-hidden className="size-4" />
        Settings
      </button>
      <span className="flex-1" />
      {about && <span className="shrink-0 font-code text-caption whitespace-nowrap text-(--color-v2-faint) tabular-nums">v{about.version}</span>}
    </div>
  );
}

const CELL = cn('relative grid h-(--size-v2-row) w-full flex-shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-(--color-v2-sidebar-hover) hover:text-foreground aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-card', FOCUS);

/**
 * The collapsed sidebar: the open sidebar's rows at the same heights — EML in black type, New task,
 * search, the four pages, a divider where "Desks" stands, each desk as its shortcut (an open desk's
 * sessions as rows of their markers), the gear at the foot. Counts show as a dot (the number is in
 * the tooltip).
 */
export function NavRail({ desks, onOpen, onNewTask, onShowSettings, onOpenInvite }: {
  desks: DeskNav;
  onOpen: () => void;
  onNewTask: () => void;
  onShowSettings: (tab?: string) => void;
  onOpenInvite: () => void;
}) {
  const rows = useNavRows();
  const referral = useReferral().data;
  return (
    <div className="flex h-full w-(--size-v2-rail) flex-col gap-px px-2 py-2.5">
      {/* EML centred in the rail; the open sidebar's logo stands at the same place. */}
      <button type="button" onClick={onOpen} aria-label="EML Cockpit: show sidebar" title="Show sidebar" className={cn('mb-1.5 grid h-8 flex-shrink-0 place-items-center rounded-md text-heading font-bold tracking-label text-foreground', FOCUS)}>
        EML
      </button>
      <button type="button" onClick={onNewTask} aria-label="New task" title="New task" className={cn('mb-1 grid h-8 flex-shrink-0 place-items-center rounded-lg border border-border bg-card text-heading font-semibold text-foreground', FOCUS)}>
        +
      </button>
      <button type="button" onClick={() => openTaskSearch()} aria-label="Search tasks" title={`Search tasks (${MOD}K)`} className={cn(CELL, 'mb-2 text-(--color-v2-faint)')}>
        <Search aria-hidden className="size-4" />
      </button>
      {rows.map((item) => {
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
      <div aria-hidden className="mt-3.5 grid h-(--size-v2-row) flex-shrink-0 place-items-center"><span className="h-px w-6 bg-border-strong/60" /></div>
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
                    <SessionMarker marker={s.marker} label={null} />
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      {referral && (
        <button type="button" onClick={onOpenInvite} aria-label={`Invite a friend · ${referral.left} left`} title={`Invite a friend · ${referral.left} left`} className={CELL}>
          <UserPlus aria-hidden className="size-4" />
        </button>
      )}
      <div className="mt-auto flex h-12 flex-shrink-0 items-center justify-center">
        <button type="button" onClick={() => onShowSettings()} aria-label="Settings" title="Settings" className={cn('grid h-(--size-v2-row) w-9 place-items-center rounded-md text-muted-foreground hover:bg-(--color-v2-sidebar-hover) hover:text-foreground', FOCUS)}>
          <Settings aria-hidden className="size-4" />
        </button>
      </div>
    </div>
  );
}
