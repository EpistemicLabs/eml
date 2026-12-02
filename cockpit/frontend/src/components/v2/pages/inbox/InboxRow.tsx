// One waiting item in the Inbox's left column (decision inbox-left-column-and-headers, mockup InboxV2): the kind word
// in its colour, the title and the time; below it the ask on one cut-off line. An orange stripe on the left edge;
// the open item a grey fill. No due date, chips or dot (decision inbox-v2-content).
import { type InboxItem, readable, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import { askLine, kindOf, type KindTone } from './inboxModel';

const TONE: Record<KindTone, string> = { you: 'text-you-ink', review: 'text-foreground', stopped: 'text-stopped-ink' };

export function InboxRow({ item, now, current, onOpen }: { item: InboxItem; now: number; current: boolean; onOpen: (item: InboxItem) => void }) {
  const kind = kindOf(item);
  const ask = askLine(item);
  return (
    <button type="button" aria-current={current} onClick={() => onOpen(item)}
      className={cn('flex w-full min-w-0 flex-col gap-px border-b border-border py-2 pr-3 pl-3.5 text-left shadow-(--shadow-v2-you) hover:bg-muted aria-[current=true]:bg-muted', FOCUS)}>
      <span className="flex min-w-0 items-center gap-2">
        <span className={cn('shrink-0 text-caption font-semibold', TONE[kind.tone])}>{kind.word}</span>
        <span className="min-w-0 flex-1 truncate text-body font-medium">{readable(item.title)}</span>
        <time className="shrink-0 text-caption tabular-nums text-(--color-v2-faint)">{when(item.since, now)}</time>
      </span>
      {ask && <span className="truncate text-ui text-muted-foreground">{ask}</span>}
    </button>
  );
}
