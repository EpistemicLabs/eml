// Unread answers at the end of the Inbox list (decisions inbox-v2-content, redesign-slice-3-build-choices): sessions
// that answered and that nobody has opened since, one line each (name, the answer cut off, time). Folded unless the
// Inbox is empty (the board's rule); opening a row reads it; Mark all read can be undone. Nothing to do, so no colour.
import { ChevronDown, ChevronRight } from 'lucide-react';

import type { UnreadProps } from '@/components/task-board/InboxView';
import { sessionDisplayName } from '@/components/sidebar/utils';
import { readable, when } from '@/lib/task-board';
import { answerLine, answerTime } from '@/lib/unread-answers';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

export function UnreadSection({ unread, now, openSessionId }: { unread: UnreadProps; now: number; openSessionId: string | null }) {
  const { sessions, open } = unread;
  if (sessions.length === 0) return null;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section aria-label="Unread answers">
      <button type="button" aria-expanded={open} onClick={unread.onToggle}
        className={cn('flex h-9 w-full items-center gap-2 border-b border-border px-3.5 text-left text-ui font-semibold text-muted-foreground hover:bg-muted', FOCUS)}>
        <Chevron aria-hidden className="size-3.5 shrink-0" />
        Unread answers
        <span className="font-medium tabular-nums text-(--color-v2-faint)">{sessions.length}</span>
      </button>
      {open && sessions.map((session) => (
        <button key={session.id} type="button" aria-current={session.id === openSessionId} onClick={() => unread.onOpen(session)}
          className={cn('flex h-8 w-full min-w-0 items-center gap-2 border-b border-border pr-3 pl-3.5 text-left text-ui hover:bg-muted aria-[current=true]:bg-muted', FOCUS)}>
          <span className="max-w-1/2 min-w-0 shrink-0 truncate font-medium">{readable(sessionDisplayName(session))}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{answerLine(session)}</span>
          <time className="shrink-0 text-caption tabular-nums text-(--color-v2-faint)">{when(answerTime(session), now)}</time>
        </button>
      ))}
      {open && (
        <div className="flex items-center justify-between gap-3 border-b border-border px-3.5 py-1.5 text-caption text-muted-foreground">
          <span>Clears when you open a session.</span>
          <button type="button" onClick={unread.onMarkAllRead} className={cn('min-h-(--target-min) text-foreground underline underline-offset-2', FOCUS)}>Mark all read</button>
        </div>
      )}
    </section>
  );
}
