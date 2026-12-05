// The Inbox's list column (decisions 5b787b23, 94981205, redesign-slice-3-inplace-build-choices): a one-row header
// with "Inbox" and the space filter shared with Tasks (all spaces by default), then only what is the viewer's turn —
// questions, results to review, steps that are theirs to take ("Your move"), agents that stopped and stalled steps —
// one row per item, newest first, no day headings. A row (decision inbox-row-layout, option P): a small sign of the kind,
// the task's name on up to two lines, the time in a column on the right, then one faint line with what is needed.
// Whether an item was ever open is still kept (useInboxSeenStore, data-new on the row) but shows nothing for now. Unread answers fold at the end of the list, Running is pinned
// under it. A row has no buttons: it opens its task next to the list, whose panel has them. An item clears itself
// when its session is answered, the result reviewed, the step marked done or the task closed. On a phone the
// column fills the width.
import type { AllSession } from '@/components/sidebar/allSessions';
import { askKey, type Board, type BoardTask, type InboxItem, readable, whenDay } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import type { WorkingRow } from '@/lib/working-now';
import { FOCUS } from '@/shared/view/ui';

import { SpaceFilter } from './FilterBar';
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

/** Running's rows and what the page does with them. */
export interface RunningProps {
  rows: WorkingRow[];
  open: boolean;
  /** The row that is open next to the list. */
  current: string | null;
  onToggle: () => void;
  onOpen: (row: WorkingRow) => void;
}

/** Next runs' tasks and what the page does with them. */
export interface NextRunsProps {
  tasks: BoardTask[];
  open: boolean;
  /** The task that is open next to the list. */
  current: string | null;
  onToggle: () => void;
  onOpen: (task: BoardTask) => void;
}

/** The kind's sign: orange for a question, red for an agent that stopped or a stalled step, neutral else. */
export type KindTone = 'you' | 'neutral' | 'stopped';

const KIND: Record<InboxItem['kind'], { glyph: string; tone: KindTone; need: string | null }> = {
  question: { glyph: '?', tone: 'you', need: null },
  do: { glyph: '→', tone: 'neutral', need: 'Start it or hand it to an agent' },
  review: { glyph: '✓', tone: 'neutral', need: 'Check the result and close it' },
  stopped: { glyph: '!', tone: 'stopped', need: 'Look at why the agent stopped' },
  stalled: { glyph: '!', tone: 'stopped', need: 'Restart, hand over or close the step' },
};
/** A kind this build does not know (a newer host) reads as a question: it is the viewer's turn either way. */
export const kindOf = (item: InboxItem) => KIND[item.kind] ?? KIND.question;

/** The sign's square: orange and red on a light tint of their colour, the neutral ones in ink on white with a hairline. */
export const SIGN: Record<KindTone, string> = {
  you: 'bg-(--color-v2-you-tint) text-you-ink',
  neutral: 'border border-border bg-card text-foreground',
  stopped: 'bg-(--color-v2-stopped-tint) text-stopped-ink',
};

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

/** The ask on one line, without the "Review:" the host puts before a result to review. */
export const askLine = (item: InboxItem) => item.text.replace(/^Review:\s*/, '');

/** What the row asks of the viewer: a question's own text, else what to do about the kind (the ask of an unknown kind). */
export const needOf = (item: InboxItem): string => kindOf(item).need ?? askLine(item);

export function InboxView({ board, rows, spaceId, onSpace, now, compact, openTaskId, openAsk, openSessionId, seen, unread, running, next, onOpen }: {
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
          <div className="px-3 py-4 text-ui text-muted-foreground">
            <b className="block text-body font-semibold text-foreground">Nothing needs you</b>
            {unread.sessions.length > 0
              ? `${unread.sessions.length} session${unread.sessions.length === 1 ? '' : 's'} answered since you last looked.`
              : 'New questions and results land here.'}
          </div>
        )}
        {rows.length > 0 && (
          <div className="flex flex-col p-1.5">
            {rows.map((item) => <Row key={rowKey(item)} item={item} now={now} current={isCurrent(item, openTaskId, openAsk)} fresh={!seen.has(seenKey(item))} onOpen={onOpen} />)}
          </div>
        )}
        <UnreadFold {...unread} now={now} openSessionId={openSessionId} />
      </div>
      <Running {...running} now={now} />
      <NextRuns {...next} now={now} />
    </nav>
  );
}

/**
 * One waiting item (decision inbox-row-layout, option P of the mockup InboxNeedVariants): a small sign of the kind over
 * both lines; beside it the task's name in ink on up to two lines, under it one faint line with what is needed from the
 * viewer; on the right the time in a column of its own, today's clock time, else only the date (whenDay; never
 * "yesterday" or a weekday). No mission, no agent, no lines between rows. Hover and the open row in a light wash of
 * muted (40%, 60%).
 */
function Row({ item, now, current, fresh, onOpen }: { item: InboxItem; now: number; current: boolean; fresh: boolean; onOpen: (item: InboxItem) => void }) {
  const kind = kindOf(item);
  const at = whenDay(item.since, now);
  return (
    <button type="button" aria-current={current || undefined} data-new={fresh || undefined} data-ask={askKey(item)} onClick={() => onOpen(item)}
      className={cn('grid w-full grid-cols-(--grid-inbox-row) gap-x-2.5 gap-y-px rounded-lg px-3 py-2.5 text-left hover:bg-muted/40 aria-[current=true]:bg-muted/60', FOCUS)}>
      <span aria-hidden data-tone={kind.tone} className={cn('row-span-2 grid size-5 place-items-center self-start rounded-md text-caption font-semibold', SIGN[kind.tone])}>{kind.glyph}</span>
      <span className="col-start-2 row-start-1 line-clamp-2 min-w-0 text-body leading-4.5 font-medium break-words text-foreground">{readable(item.title)}</span>
      <time className="col-start-3 row-span-2 row-start-1 self-start text-right text-caption leading-4.5 whitespace-nowrap text-(--color-v2-faint) tabular-nums">{at}</time>
      <span className="col-start-2 row-start-2 min-w-0 truncate text-ui text-(--color-v2-faint)">{needOf(item)}</span>
    </button>
  );
}
