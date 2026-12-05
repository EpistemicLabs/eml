// The Inbox's list column (decisions 5b787b23, 94981205, redesign-slice-3-inplace-build-choices): a one-row header
// with "Inbox" and the space filter shared with Tasks (all spaces by default), then only what is the viewer's turn —
// questions, results to review, steps that are theirs to take ("Your move"), agents that stopped and stalled steps —
// one row per item, newest first, no day headings. A row (decision inbox-row-layout, option P): a small sign of the kind,
// the task's name on up to two lines, the time in a column on the right, then one faint line with what is needed.
// Whether an item was ever open is still kept (useInboxSeenStore, data-new on the row) but shows nothing for now.
// Under the list, out of its scroll: Unread answers (folded), then Running and Next runs, one line per row. A row has
// no buttons: it opens its task next to the list, whose panel has them. An item clears itself when its session is
// answered, the result reviewed, the step marked done or the task closed. On a phone the column fills the width.
import type { AllSession } from '@/components/sidebar/allSessions';
import { askKey, type Board, type BoardTask, type InboxItem } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import type { WorkingRow } from '@/lib/working-now';
import { SpaceFilter } from './FilterBar';
import { InboxRow } from './InboxRow';
import { UnreadFold } from './UnreadFold';
import { NextRuns, Running } from './WorkingNow';

/** The Unread fold's sessions and what the page does with them. */
export interface UnreadProps {
  sessions: AllSession[];
  open: boolean;
  onToggle: () => void;
  onOpen: (session: AllSession) => void;
  onMarkAllRead: () => void;
}

/** Running's rows and what the page does with them. Running is always in view: open and onToggle are no longer read. */
export interface RunningProps {
  rows: WorkingRow[];
  open?: boolean;
  /** The row that is open next to the list. */
  current: string | null;
  onToggle?: () => void;
  onOpen: (row: WorkingRow) => void;
}

/** Next runs' tasks and what the page does with them. Next runs is always in view: open and onToggle are no longer read. */
export interface NextRunsProps {
  tasks: BoardTask[];
  open?: boolean;
  /** The task that is open next to the list. */
  current: string | null;
  onToggle?: () => void;
  onOpen: (task: BoardTask) => void;
}

export { askLine, kindOf, type KindTone, needOf } from './InboxRow';

/** The items of one space, or of all (null), in the host's order (newest first). */
export const inboxRows = (inbox: InboxItem[], spaceId: string | null): InboxItem[] =>
  spaceId ? inbox.filter((i) => i.space === spaceId) : inbox;

/** The first row that opens: its task is on the board. Null when none does. */
export const firstOpenable = (rows: InboxItem[], hasTask: (taskId: string) => boolean): InboxItem | null =>
  rows.find((i) => !!i.taskId && hasTask(i.taskId)) ?? null;

/** The row is the one open: by its ask, so two waits of one task do not both light up; by its task when no ask was given. */
export const isCurrent = (item: InboxItem, openTaskId: string | null, openAsk: string | null) =>
  !!openTaskId && item.taskId === openTaskId && (openAsk ? askKey(item) === openAsk : true);

/** What marks an item as seen: its ask in its space, at its time, so a new ask on the same task is new again. */
export const seenKey = (item: InboxItem) => `${item.space}/${askKey(item)}@${item.since}`;

/** A row's key: two waits of one task without a time share the item's key. */
export const rowKey = (item: InboxItem) => `${item.key}:${item.waitId ?? ''}`;

export function InboxView({ board, rows, spaceId, onSpace, now, compact, openTaskId, openAsk, openSessionId, seen, unread, running, next, onAllSchedules, onOpen }: {
  board: Board;
  /** The items of the picked space, newest first (inboxRows). */
  rows: InboxItem[];
  spaceId: string | null;
  onSpace: (spaceId: string | null) => void;
  now: number;
  /** A phone: the column fills the width. */
  compact: boolean;
  openTaskId: string | null;
  openAsk: string | null;
  /** The session open on its own (an unread answer without its task). */
  openSessionId: string | null;
  /** The items that were open once (seenKey): the others carry data-new (nothing shows for it for now). */
  seen: ReadonlySet<string>;
  unread: UnreadProps;
  running: RunningProps;
  next: NextRunsProps;
  /** Opens every schedule (Tasks › Routines) from Next runs' band; without it the band has no link. */
  onAllSchedules?: () => void;
  onOpen: (item: InboxItem) => void;
}) {
  return (
    <nav aria-label="Inbox list" className={cn('flex min-h-0 shrink-0 flex-col bg-card', compact ? 'w-full flex-1' : 'w-(--container-window-list) border-r border-border')}>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-2 pl-3">
        <h1 className="m-0 text-body font-semibold">Inbox</h1>
        <span className="flex-1" />
        <SpaceFilter spaceId={spaceId} spaces={board.spaces} onChange={onSpace} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {rows.length === 0 && (
          <div className="flex flex-col items-start gap-1.5 px-5 py-7 text-ui text-muted-foreground">
            <b className="text-body font-semibold text-foreground">Nothing waits for you</b>
            <p className="m-0">New questions, reviews and stopped agents show up here. Below: what runs now and what runs next.</p>
            {unread.sessions.length > 0 && <p className="m-0">{`${unread.sessions.length} session${unread.sessions.length === 1 ? '' : 's'} answered since you last looked.`}</p>}
          </div>
        )}
        {rows.length > 0 && (
          <div className="flex flex-col p-1.5">
            {rows.map((item) => <InboxRow key={rowKey(item)} item={item} now={now} current={isCurrent(item, openTaskId, openAsk)} fresh={!seen.has(seenKey(item))} onOpen={onOpen} />)}
          </div>
        )}
      </div>
      <UnreadFold {...unread} now={now} openSessionId={openSessionId} />
      <Running {...running} now={now} />
      <NextRuns {...next} now={now} onAllSchedules={onAllSchedules} />
    </nav>
  );
}

