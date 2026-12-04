// The Inbox's list column (decisions 5b787b23, 94981205, redesign-slice-3-inplace-build-choices): a one-row header
// with "Inbox" and the space filter shared with Tasks (all spaces by default), then only what is the viewer's turn —
// questions, results to review, steps that are theirs to take ("Your move"), agents that stopped and stalled steps —
// one row per item, newest first, no day headings. A row (decision inbox-row-layout, option I): a small icon tinted by
// kind, the task's name on up to two lines with the time beside it, then one grey line with the kind and a short reason.
// A dot in ink on the left edge and a heavier title mark an item that was never open (useInboxSeenStore). Unread answers fold at the end of the list, Running is pinned
// under it. A row has no buttons: it opens its task next to the list, whose panel has them. An item clears itself
// when its session is answered, the result reviewed, the step marked done or the task closed. On a phone the
// column fills the width.
import { AlertTriangle, ArrowRight, Check, CircleHelp, type LucideIcon } from 'lucide-react';

import type { AllSession } from '@/components/sidebar/allSessions';
import { askKey, type Board, type InboxItem, readable, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import type { WorkingRow } from '@/lib/working-now';
import { FOCUS } from '@/shared/view/ui';

import { SpaceFilter } from './FilterBar';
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

/** The kind's colour: orange for the viewer's answer, blue for a review, grey for a step to take, red for an agent that stopped. */
export type KindTone = 'you' | 'review' | 'move' | 'stopped';

const KIND: Record<InboxItem['kind'], { word: string; tone: KindTone }> = {
  question: { word: 'Question', tone: 'you' },
  do: { word: 'Your move', tone: 'move' },
  review: { word: 'Review', tone: 'review' },
  stopped: { word: 'Stopped', tone: 'stopped' },
  stalled: { word: 'Stalled', tone: 'stopped' },
};
/** A kind this build does not know (a newer host) reads as a question: it is the viewer's turn either way. */
export const kindOf = (item: InboxItem) => KIND[item.kind] ?? KIND.question;

/** The kind's icon: its sign in the kind's colour on a light tint of it. */
const ICON: Record<KindTone, { icon: LucideIcon; className: string }> = {
  you: { icon: CircleHelp, className: 'bg-(--color-v2-you-tint) text-you-ink' },
  review: { icon: Check, className: 'bg-(--color-v2-review-tint) text-(--color-v2-review)' },
  move: { icon: ArrowRight, className: 'bg-muted text-foreground' },
  stopped: { icon: AlertTriangle, className: 'bg-(--color-v2-stopped-tint) text-stopped-ink' },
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

/** The host's text of a step that went quiet (host domain/inbox.ts stallText), after "Step <name> stalled: ". */
const QUIET = /^nothing happened on it for (\d+) (h|days), and nothing will start it\.?$/;

/**
 * The short reason after the kind word: the ask, and for a stalled step without the "Step <name> stalled: " the host
 * puts before it, so it does not repeat the row's title; a quiet step reads "No activity for 25h".
 */
export const reasonOf = (item: InboxItem): string => {
  const ask = askLine(item);
  if (item.kind !== 'stalled') return ask;
  const prefix = `Step ${item.title} stalled: `;
  const rest = ask.startsWith(prefix) ? ask.slice(prefix.length) : ask.replace(/^Step .*? stalled:\s*/, '');
  const quiet = QUIET.exec(rest);
  if (quiet) return `No activity for ${quiet[1]}${quiet[2] === 'h' ? 'h' : ' days'}`;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
};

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
  /** The items that were open once (seenKey): the others carry the unread dot. */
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
        {rows.length > 0 && (
          <div className="flex flex-col p-1.5">
            {rows.map((item) => <Row key={rowKey(item)} item={item} now={now} current={isCurrent(item, openTaskId, openAsk)} fresh={!seen.has(seenKey(item))} onOpen={onOpen} />)}
          </div>
        )}
        <UnreadFold {...unread} now={now} openSessionId={openSessionId} />
      </div>
      <Running {...running} now={now} />
    </nav>
  );
}

/**
 * One waiting item (decision inbox-row-layout, option I): the kind's icon on the left; beside it the task's name on up
 * to two lines with the date and time on the right of the first (never "yesterday" or a weekday), and under it one grey
 * line with the kind word and the short reason. No mission, no agent, no lines between rows. A row never opened has a
 * dot on its left edge and its title in ink, heavier.
 */
function Row({ item, now, current, fresh, onOpen }: { item: InboxItem; now: number; current: boolean; fresh: boolean; onOpen: (item: InboxItem) => void }) {
  const kind = kindOf(item);
  const { icon: Icon, className: tint } = ICON[kind.tone];
  const reason = reasonOf(item);
  const at = when(item.since, now);
  return (
    <button type="button" aria-current={current || undefined} data-new={fresh || undefined} onClick={() => onOpen(item)}
      className={cn('relative flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left hover:bg-muted/60 aria-[current=true]:bg-muted', FOCUS)}>
      {fresh && (
        <span data-testid="unread-dot" aria-hidden className="absolute top-2 left-1 flex h-5 items-center">
          <span className="block size-(--size-v2-dot) rounded-full bg-foreground" />
        </span>
      )}
      <span aria-hidden data-tone={kind.tone} className={cn('grid size-7 shrink-0 place-items-center rounded-md', tint)}>
        <Icon className="size-3.5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        {fresh && <span className="sr-only">New: </span>}
        <span className="flex items-start gap-2">
          <span className={cn('line-clamp-2 min-w-0 flex-1 text-body leading-5 break-words', fresh ? 'font-semibold text-foreground' : 'font-medium text-(--color-v2-read)')}>{readable(item.title)}</span>
          {at && <time className="shrink-0 text-caption leading-5 whitespace-nowrap text-muted-foreground tabular-nums">{at}</time>}
        </span>
        <span className="truncate text-ui text-muted-foreground">{reason ? `${kind.word} · ${reason}` : kind.word}</span>
      </span>
    </button>
  );
}
