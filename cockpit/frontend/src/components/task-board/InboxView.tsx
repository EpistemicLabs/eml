// The Inbox's list column (decisions 5b787b23, 94981205, redesign-slice-3-inplace-build-choices): a one-row header
// with "Inbox" and the space filter shared with Tasks (all spaces by default), then only what is the viewer's turn —
// questions, results to review, steps that are theirs to take ("Your move"), agents that stopped and stalled steps —
// one row per item, newest first, no day headings. A row (decision inbox-row-layout): the task's name and the ask, each
// on up to two lines, then a small line with the kind chip, the mission in the middle and the date. A stripe in
// ink on the left edge marks an item that was never open (useInboxSeenStore). Unread answers fold at the end of the list, Running is pinned
// under it. A row has no buttons: it opens its task next to the list, whose panel has them. An item clears itself
// when its session is answered, the result reviewed, the step marked done or the task closed. On a phone the
// column fills the width.
import type { AllSession } from '@/components/sidebar/allSessions';
import { projectNameOf } from '@/lib/open-task';
import { askKey, type Board, type InboxItem, readable, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import type { WorkingRow } from '@/lib/working-now';
import { FOCUS } from '@/shared/view/ui';

import { SpaceFilter } from './FilterBar';
import { Mission } from './parts';
import { UnreadFold } from './UnreadFold';
import { Running } from './WorkingNow';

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

/** The kind chip's colour: orange for the viewer's move, plain for a review, red for an agent that stopped. */
export type KindTone = 'you' | 'review' | 'stopped';

const KIND: Record<InboxItem['kind'], { word: string; tone: KindTone }> = {
  question: { word: 'question', tone: 'you' },
  do: { word: 'Your move', tone: 'you' },
  review: { word: 'review', tone: 'review' },
  stopped: { word: 'stopped', tone: 'stopped' },
  stalled: { word: 'step stalled', tone: 'stopped' },
};
/** A kind this build does not know (a newer host) reads as a question: it is the viewer's turn either way. */
export const kindOf = (item: InboxItem) => KIND[item.kind] ?? KIND.question;

/** The kind chip: a light wash of the kind's colour behind its word. */
const CHIP: Record<KindTone, string> = { you: 'bg-status-you/12 text-you-ink', review: 'bg-muted text-foreground', stopped: 'bg-status-stopped/12 text-stopped-ink' };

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

export function InboxView({ board, rows, spaceId, onSpace, now, compact, openTaskId, openAsk, openSessionId, seen, unread, running, onOpen }: {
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
  /** The items that were open once (seenKey): the others carry the stripe. */
  seen: ReadonlySet<string>;
  unread: UnreadProps;
  running: RunningProps;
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
        {rows.map((item) => <Row key={rowKey(item)} item={item} mission={missionOf(board, item)} now={now} current={isCurrent(item, openTaskId, openAsk)} fresh={!seen.has(seenKey(item))} onOpen={onOpen} />)}
        <UnreadFold {...unread} now={now} openSessionId={openSessionId} />
      </div>
      <Running {...running} now={now} />
    </nav>
  );
}

/** The mission an item's task belongs to, else its space, as the task's panel names it. */
const missionOf = (board: Board, item: InboxItem): string => {
  const task = item.taskId ? board.tasks.find((t) => t.id === item.taskId && t.spaceId === item.space) : undefined;
  return task ? projectNameOf(board, task) || task.spaceName : '';
};

/**
 * One waiting item (decision inbox-row-layout): the task's name on top, then the ask, each on up to two lines over the
 * row's full width; at the bottom a small line with the kind as a chip on the left, the mission in the middle and the date
 * and time on the right (never "yesterday" or a weekday). No agent.
 */
function Row({ item, mission, now, current, fresh, onOpen }: { item: InboxItem; mission: string; now: number; current: boolean; fresh: boolean; onOpen: (item: InboxItem) => void }) {
  const kind = kindOf(item);
  const ask = askLine(item);
  const at = when(item.since, now);
  return (
    <button type="button" aria-current={current || undefined} data-new={fresh || undefined} onClick={() => onOpen(item)}
      className={cn('flex w-full flex-col gap-0.5 border-b border-border px-3 py-2 text-left hover:bg-muted/60 aria-[current=true]:bg-muted', fresh && 'shadow-inbox-new', FOCUS)}>
      {fresh && <span className="sr-only">New: </span>}
      <span className="line-clamp-2 text-body font-medium leading-5 break-words">{readable(item.title)}</span>
      {ask && <span className="line-clamp-2 text-ui text-muted-foreground">{ask}</span>}
      <span className="mt-0.5 grid grid-cols-(--grid-inbox-meta) items-center gap-2 text-caption text-muted-foreground">
        <span className={cn('inline-flex h-4 items-center justify-self-start rounded-full px-1.5 font-semibold', CHIP[kind.tone])}>{kind.word}</span>
        {mission ? <Mission name={mission} className="min-w-0 justify-self-center" /> : <span />}
        {at ? <time className="justify-self-end whitespace-nowrap tabular-nums">{at}</time> : <span />}
      </span>
    </button>
  );
}
