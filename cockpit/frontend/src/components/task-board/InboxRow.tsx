// One row of the Inbox list and the sign of its kind.
import { askKey, type InboxItem, readable, whenDay } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

/** The kind's sign: green for a question, red for an agent that stopped or a stalled step, neutral else. */
export type KindTone = 'you' | 'neutral' | 'stopped';

const KIND: Record<InboxItem['kind'], { glyph: string; tone: KindTone; need: string | null }> = {
  question: { glyph: '?', tone: 'you', need: null },
  do: { glyph: '→', tone: 'neutral', need: 'Your move: do it, then mark it done' },
  review: { glyph: '✓', tone: 'neutral', need: 'Check the result and close it' },
  stopped: { glyph: '!', tone: 'stopped', need: 'Look at why the agent stopped' },
  stalled: { glyph: '!', tone: 'stopped', need: 'Restart, switch to autonomous or close the sub-task' },
  contact: { glyph: '+', tone: 'neutral', need: 'Create a task, add it to one or ignore it' },
};
/** A kind this build does not know (a newer host) reads as a question: it is the viewer's turn either way. */
export const kindOf = (item: InboxItem) => KIND[item.kind] ?? KIND.question;

/** The ask on one line, without the "Review:" the host puts before a result to review. */
export const askLine = (item: InboxItem) => item.text.replace(/^Review:\s*/, '');

/** What the row asks of the viewer: a question's own text, else what to do about the kind (the ask of an unknown kind). */
export const needOf = (item: InboxItem): string => kindOf(item).need ?? askLine(item);

/** The sign's square: green and red on a light tint of their colour, the neutral ones in ink on the card with a strong hairline. */
const SIGN: Record<KindTone, string> = {
  you: 'bg-(--color-v2-you-tint) text-you-ink',
  neutral: 'border border-border-strong bg-card text-foreground',
  stopped: 'bg-(--color-v2-stopped-tint) text-stopped-ink',
};

/** The small square at the start of a row with the kind's glyph (? → ✓ ! +), over both of the row's lines. */
function Sign({ glyph, tone }: { glyph: string; tone: KindTone }) {
  return (
    <span aria-hidden data-tone={tone} className={cn('row-span-2 grid size-5 place-items-center self-start rounded-md text-caption font-semibold', SIGN[tone])}>
      {glyph}
    </span>
  );
}

/**
 * One waiting item: the sign of its kind over both lines; beside it the task's name in ink on up to two lines, under it
 * one faint line with what is needed from the viewer; on the right the time in a column of its own, today's clock
 * time, else only the date (whenDay; never "yesterday" or a weekday). No mission, no agent, no lines between rows.
 * Hover and the open row in a light wash of muted (40%, 60%). A row has no buttons: it opens its task next to the list.
 */
export function InboxRow({ item, now, current, fresh, onOpen }: { item: InboxItem; now: number; current: boolean; fresh: boolean; onOpen: (item: InboxItem) => void }) {
  const kind = kindOf(item);
  return (
    <button type="button" aria-current={current || undefined} data-new={fresh || undefined} data-ask={askKey(item)} onClick={() => onOpen(item)}
      className={cn('grid w-full grid-cols-(--grid-inbox-row) gap-x-2.5 gap-y-px rounded-lg px-3 py-2.5 text-left hover:bg-(--color-v2-hover) aria-[current=true]:bg-(--color-v2-selected)', FOCUS)}>
      <Sign glyph={kind.glyph} tone={kind.tone} />
      <span className="col-start-2 row-start-1 line-clamp-2 min-w-0 text-body leading-4.5 font-medium break-words text-foreground">{readable(item.title)}</span>
      <time className="col-start-3 row-span-2 row-start-1 self-start text-right text-caption leading-4.5 whitespace-nowrap text-(--color-v2-faint) tabular-nums">{whenDay(item.since, now)}</time>
      <span className="col-start-2 row-start-2 min-w-0 truncate text-ui text-(--color-v2-faint)">{needOf(item)}</span>
    </button>
  );
}
