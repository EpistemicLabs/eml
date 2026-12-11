// Unread answers under the Inbox list (on a phone the last fold inside the list's scroll, decision phone-inbox-layout): sessions that
// answered and that nobody has opened since, one line each (name, the answer cut off, time), on every space. In the
// Inbox column it ends the list and scrolls with it, a plain line with its arrow and rows as the Inbox's, without
// lines or a grey band (nothing to do, so it is not pinned);
// the phone sheet keeps it under a band as Running's, its rows scrolling on their own.
// Folded unless the Inbox is empty (unreadFoldOpen); opening a row reads it; Mark all read can be undone.
// Nothing to do, so it has no colour of its own and never counts in the badge.
import { ChevronDown, ChevronRight } from 'lucide-react';

import type { AllSession } from '@/components/sidebar/allSessions';
import { sessionDisplayName } from '@/components/sidebar/utils';
import { readable, when } from '@/lib/task-board';
import { answerLine, answerTime } from '@/lib/unread-answers';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import { BAND } from './parts';

export function UnreadFold({ sessions, now, open, openSessionId, onToggle, onOpen, onMarkAllRead, inList = false }: {
  /** At the end of the Inbox column's list, scrolling with it, as a plain line without a band (Dominik 2026-12-07). */
  inList?: boolean;
  sessions: AllSession[];
  now: number;
  open: boolean;
  /** The session open next to the list. */
  openSessionId: string | null;
  onToggle: () => void;
  onOpen: (session: AllSession) => void;
  onMarkAllRead: () => void;
}) {
  if (sessions.length === 0) return null;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section aria-label="Unread answers" className={cn('shrink-0', inList && 'px-1.5 pb-1.5')}>
      <button type="button" aria-expanded={open} onClick={onToggle} title="Answers you haven't opened, nothing to do"
        className={inList
          ? cn('flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-ui font-semibold text-muted-foreground hover:bg-(--color-v2-hover)', FOCUS)
          : cn(BAND, 'h-(--size-v2-band) max-md:h-(--target-touch) w-full px-3.5 text-left text-ui font-semibold hover:bg-(--color-v2-hover)', FOCUS)}>
        <Chevron aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        Unread answers
        <span className="font-normal tabular-nums text-(--color-v2-faint)">{sessions.length}</span>
      </button>
      {open && (
        <div className={inList ? undefined : 'max-h-(--size-inbox-running) overflow-y-auto max-md:max-h-none max-md:overflow-visible'}>
          {sessions.map((session) => (
            <button key={session.id} type="button" aria-current={session.id === openSessionId || undefined} onClick={() => onOpen(session)}
              className={cn('flex h-8 max-md:h-(--target-touch) w-full min-w-0 items-center gap-2 pr-3 text-left text-ui', inList ? 'pl-2' : 'pl-3', inList ? 'rounded-lg hover:bg-(--color-v2-hover) aria-[current=true]:bg-(--color-v2-selected)' : 'border-b border-border hover:bg-(--color-v2-hover) aria-[current=true]:bg-(--color-v2-selected)', FOCUS)}>
              <span className="max-w-1/2 min-w-0 shrink-0 truncate font-medium">{readable(sessionDisplayName(session))}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{answerLine(session)}</span>
              <time className="shrink-0 text-caption tabular-nums text-muted-foreground">{when(answerTime(session), now)}</time>
            </button>
          ))}
          <div className={cn('flex items-center justify-between gap-3 py-1.5 text-caption text-muted-foreground', inList ? 'px-2' : 'border-b border-border px-3')}>
            <span>Clears when you open a session.</span>
            <button type="button" onClick={onMarkAllRead} className={cn('min-h-(--target-min) text-foreground underline underline-offset-2', FOCUS)}>Mark all read</button>
          </div>
        </div>
      )}
    </section>
  );
}
