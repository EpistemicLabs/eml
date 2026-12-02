// What the new Inbox's left column shows (decisions inbox-v2-content, inbox-left-column-and-headers,
// redesign-slice-3-build-choices): the waiting items of the picked space (all by default) in the host's order,
// newest first; one row per item with the kind word in its colour. Pure, so it is tested without a browser.
import { askKey, type InboxItem } from '@/lib/task-board';
import type { WorkingRow } from '@/lib/working-now';

/** The kind word's colour: orange for the viewer's move, plain for a review, red for an agent that stopped. */
export type KindTone = 'you' | 'review' | 'stopped';

/** The five kinds alpha's Inbox has, in the words it uses. */
export const KIND_WORD: Record<InboxItem['kind'], { word: string; tone: KindTone }> = {
  question: { word: 'question', tone: 'you' },
  do: { word: 'Your move', tone: 'you' },
  review: { word: 'review', tone: 'review' },
  stopped: { word: 'stopped', tone: 'stopped' },
  stalled: { word: 'step stalled', tone: 'stopped' },
};

/** A kind this build does not know (a newer host) reads as a question: it is the viewer's turn either way. */
export const kindOf = (item: InboxItem) => KIND_WORD[item.kind] ?? KIND_WORD.question;

/** The items of one space, or of all (null), in the host's order (newest first). */
export const inboxRows = (inbox: InboxItem[], spaceId: string | null): InboxItem[] =>
  spaceId ? inbox.filter((i) => i.space === spaceId) : inbox;

/** The first row that opens: its task is on the board. Null when none does. */
export const firstOpenable = (rows: InboxItem[], hasTask: (taskId: string) => boolean): InboxItem | null =>
  rows.find((i) => !!i.taskId && hasTask(i.taskId)) ?? null;

/** The row is the one open: by its ask, so two waits of one task do not both light up; by its task when no ask was given. */
export const isCurrent = (item: InboxItem, openId: string | null, openAsk: string | null) =>
  !!openId && item.taskId === openId && (openAsk ? askKey(item) === openAsk : true);

/** A row's key: two waits of one task without a time share the item's key. */
export const rowKey = (item: InboxItem) => `${item.key}:${item.waitId ?? ''}`;

/** The ask on one line, without the "Review:" the host puts before a result to review. */
export const askLine = (item: InboxItem) => item.text.replace(/^Review:\s*/, '');

/** Who runs it: the agent, or the member on whose cockpit it runs. */
export const runningWho = (row: WorkingRow) => (row.kind === 'member' ? `on ${row.member}'s cockpit` : row.agent);
