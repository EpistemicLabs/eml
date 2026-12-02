// A session without a task, opened from the Inbox's Unread fold: it opens where Inbox items open
// (beside the list, full screen on a phone), never on its desk (Lasse 2026-11-23). There is no task
// to show, so it is the session's name, where it sits and its chat. In the new interface (`frame='v2'`) it is one flat
// column with a one-row header (name, desk, ×), as the task panel's chat column is there.
import { X } from 'lucide-react';

import MainContentTabSwitcher from '@/components/main-content/view/subcomponents/MainContentTabSwitcher';
import type { AllSession } from '@/components/sidebar/allSessions';
import { sessionDisplayName } from '@/components/sidebar/utils';
import { SessionChat } from '@/components/ui/session-chat';
import { type Board, readable } from '@/lib/task-board';
import { deskOf } from '@/lib/unread-answers';
import { cn } from '@/lib/utils';
import { Chip, FOCUS } from '@/shared/view/ui';
import { paneSpaceKey, type SpaceInfo } from '@/stores/useSpaceStore';

import { CHAT_ID, TASK_BOARD_PANE_ID, TASK_TITLE_ID, useSeenWhileShown } from './TaskPanel';

export function SessionPanel({ session, board, spaces, onClose, frame }: {
  /** Undefined when the session left the list (archived, deleted) while it was open. */
  session: AllSession | undefined;
  board: Pick<Board, 'projects'>;
  spaces: SpaceInfo[];
  onClose: () => void;
  /** 'v2': the new interface's look; without it today's card. */
  frame?: 'v2';
}) {
  useSeenWhileShown(session?.id ?? null);
  const space = session ? spaces.find((s) => s.id === session.spaceId) : undefined;
  const desk = session ? deskOf(session, board, space) : '';
  if (frame === 'v2') {
    return (
      <section aria-label="Session" id={CHAT_ID} className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
        <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-border pr-3.5 pl-3">
          <h2 id={TASK_TITLE_ID} tabIndex={-1} data-autofocus className={cn('m-0 min-w-0 truncate text-body font-semibold', FOCUS)}>
            {session ? readable(sessionDisplayName(session)) : 'Session'}
          </h2>
          {desk && <span className="inline-flex h-6 shrink-0 items-center rounded-md border border-border px-2 text-caption text-muted-foreground">{desk}</span>}
          {session && !session.taskId && <span className="shrink-0 text-ui text-muted-foreground">no task</span>}
          <span className="flex-1" />
          <button type="button" aria-label="Close" title="Close" onClick={onClose} className={cn('grid size-6 shrink-0 place-items-center rounded-md text-(--color-v2-faint) hover:bg-muted hover:text-foreground', FOCUS)}><X aria-hidden className="size-4" /></button>
        </div>
        {session ? (
          <SessionChat key={session.id} paneId={TASK_BOARD_PANE_ID} projectId={session.__projectId ?? null} sessionId={session.id} session={session} spaceId={space ? paneSpaceKey(space) : null} />
        ) : (
          <p className="m-auto px-5 py-10 text-center text-body text-muted-foreground">This session is no longer in the list.</p>
        )}
      </section>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <header className="flex shrink-0 flex-col gap-1.5 border-b border-border px-4 py-3">
        <h2 id={TASK_TITLE_ID} tabIndex={-1} data-autofocus className={cn('m-0 line-clamp-2 text-display font-semibold tracking-title text-balance', FOCUS)}>
          {session ? readable(sessionDisplayName(session)) : 'Session'}
        </h2>
        {session && (
          <span className="flex flex-wrap items-center gap-2 text-ui text-muted-foreground">
            {desk && <Chip>{desk}</Chip>}
            {/* A session whose task is closed is off the board too; it opens here, but it has a task. */}
            {!session.taskId && <span>no task</span>}
          </span>
        )}
      </header>
      <section aria-label="Session" id={CHAT_ID} className="flex min-h-(--size-split-panel-min) min-w-0 flex-1 flex-col">
        {session ? (
          <SessionChat key={session.id} paneId={TASK_BOARD_PANE_ID} projectId={session.__projectId ?? null} sessionId={session.id} session={session} spaceId={space ? paneSpaceKey(space) : null} toolbar={{ onClosePane: onClose }} />
        ) : (
          <>
            <div className="flex shrink-0 justify-end px-2 py-1.5">
              <MainContentTabSwitcher groups={[]} paneView="chat" onSetPaneView={() => {}} onClosePane={onClose} />
            </div>
            <p className="m-auto px-5 py-10 text-center text-body text-muted-foreground">This session is no longer in the list.</p>
          </>
        )}
      </section>
    </div>
  );
}
