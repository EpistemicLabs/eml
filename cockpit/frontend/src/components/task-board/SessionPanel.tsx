// A session without a task, opened from the Inbox's Unread answers or Running: it opens where Inbox items open
// (beside the list, full screen on a phone), never on its desk by itself (2026-11-23). There is no task to show, so
// it is the session's chat in the same flat frame as a task's chat (decision 5b787b23): one header row with the
// session's name, where it sits, Open on desk and ×.
import { X } from 'lucide-react';

import type { AllSession } from '@/components/sidebar/allSessions';
import { sessionDisplayName } from '@/components/sidebar/utils';
import { SessionChat } from '@/components/ui/session-chat';
import { type Board, readable } from '@/lib/task-board';
import { deskOf } from '@/lib/unread-answers';
import { cn } from '@/lib/utils';
import { FOCUS, MINI } from '@/shared/view/ui';
import { paneSpaceKey, type SpaceInfo } from '@/stores/useSpaceStore';

import { CHAT_ID, TASK_BOARD_PANE_ID, TASK_TITLE_ID, useSeenWhileShown } from './TaskPanel';

export function SessionPanel({ session, board, spaces, desk, onClose }: {
  /** Undefined when the session left the list (archived, deleted) while it was open. */
  session: AllSession | undefined;
  board: Pick<Board, 'projects'>;
  spaces: SpaceInfo[];
  /** Where a session is open on a desk, and how to move it there and back (as in the task's chat). */
  desk: { nameOf: (sessionId: string) => string | null; open: (session: AllSession) => void; back: (sessionId: string) => void };
  onClose: () => void;
}) {
  useSeenWhileShown(session?.id ?? null);
  const space = session ? spaces.find((s) => s.id === session.spaceId) : undefined;
  const where = session ? deskOf(session, board, space) : '';
  const onDesk = session ? desk.nameOf(session.id) : null;
  return (
    <section aria-label="Session" id={CHAT_ID} className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pl-4 pr-2">
        <h2 id={TASK_TITLE_ID} tabIndex={-1} data-autofocus className={cn('m-0 min-w-0 truncate text-body font-semibold', FOCUS)}>
          {session ? readable(sessionDisplayName(session)) : 'Session'}
        </h2>
        {where && <span className="min-w-0 shrink truncate text-ui text-muted-foreground">{where}</span>}
        {/* A session whose task is closed is off the board too; it opens here, but it has a task. */}
        {session && !session.taskId && <span className="shrink-0 text-ui text-muted-foreground">no task</span>}
        <span className="flex-1" />
        {session && (onDesk !== null
          ? <button type="button" title={`Also on desk ${onDesk}`} className={MINI} onClick={() => desk.back(session.id)}>Bring back here</button>
          : <button type="button" className={MINI} onClick={() => desk.open(session)}>Open on desk</button>)}
        <button type="button" aria-label="Close" title="Close" onClick={onClose}
          className={cn('grid size-(--target-min) shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/8 hover:text-foreground', FOCUS)}>
          <X aria-hidden className="size-4" />
        </button>
      </div>
      {session ? (
        <SessionChat key={session.id} paneId={TASK_BOARD_PANE_ID} projectId={session.__projectId ?? null} sessionId={session.id} session={session} spaceId={space ? paneSpaceKey(space) : null} />
      ) : (
        <p className="m-auto px-5 py-10 text-center text-body text-muted-foreground">This session is no longer in the list.</p>
      )}
    </section>
  );
}
