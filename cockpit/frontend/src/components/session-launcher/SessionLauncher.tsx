// The empty pane: a desk pane without a session. A new session starts from the New task window (note
// new-task-window-change-list, section 3): its button opens the window with this desk and pane filled in, so a With you
// session opens right here. Under it, the space's sessions to continue: the newest few, the older ones once asked for.
// Tokens v2; colour only for "waits for you".
import { useState, useSyncExternalStore } from 'react';
import { Plus } from 'lucide-react';

import { useAllSessions } from '@/components/sidebar/useAllSessions';
import { sessionDisplayName } from '@/components/sidebar/utils';
import { Chip, FOCUS, LABEL, LINK, PRIMARY } from '@/shared/view/ui';
import { count } from '@/lib/count';
import { openNewTask } from '@/lib/new-task';
import { readable, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { getDeskOfPane, lastProjectOfDesk, resumeSessionInPane } from '@/stores/usePaneStore';
import { paneSpaceKey, useSpaces } from '@/stores/useSpaceStore';

import { asksYou, recentSessions } from './launcher';
import { getLauncherProjects, subscribeLauncherProjects } from './launcher-projects';

const RECENT_SESSIONS = 5;

export function SessionLauncher({ paneId }: { paneId: string }) {
  const projects = useSyncExternalStore(subscribeLauncherProjects, getLauncherProjects);
  const { sessions } = useAllSessions(true);
  const spaces = useSpaces();
  const desk = getDeskOfPane(paneId);
  const deskSpace = desk?.spaceId ?? null;
  const space = spaces.find((s) => paneSpaceKey(s) === deskSpace);
  const now = Date.now();
  const [olderShown, setOlderShown] = useState(false);

  const newTask = () => {
    const projectId = lastProjectOfDesk(paneId);
    openNewTask({ mode: 'with_me', paneId, ...(desk ? { deskId: desk.id } : {}), ...(space ? { spaceId: space.id } : {}), ...(projectId ? { projectId } : {}) });
  };

  const ofSpace = space ? recentSessions(sessions ?? [], space.id, Infinity) : [];
  const continueList = olderShown ? ofSpace : ofSpace.slice(0, RECENT_SESSIONS);
  const older = ofSpace.length - continueList.length;

  return (
    <div className="flex h-full flex-col items-center overflow-y-auto bg-background px-5 pt-14 pb-8">
      <div className="flex w-full max-w-(--container-measure) flex-col gap-5">
        <div className="flex flex-col items-start gap-3">
          <p className="m-0 text-body text-muted-foreground">This pane is empty. Start a task here, or continue a session.</p>
          <button type="button" autoFocus onClick={newTask} className={PRIMARY}>
            <Plus aria-hidden /> New task
          </button>
        </div>

        {continueList.length > 0 && (
          <section aria-label="Continue a session" className="flex flex-col gap-2">
            <span className={LABEL}>Continue a session</span>
            <div className="flex flex-col overflow-hidden rounded-xl border border-border">
              {continueList.map((s) => (
                <button key={s.id} type="button"
                  onClick={() => resumeSessionInPane(paneId, { projectId: s.__projectId ?? '', sessionId: s.id })}
                  className={cn('grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-t border-border bg-card px-3 py-2 text-left first:border-t-0 hover:bg-(--color-v2-hover)', FOCUS)}>
                  <span className="flex min-w-0 items-center gap-2 text-body font-medium">
                    <span className="truncate">{readable(sessionDisplayName(s) || 'Untitled session')}</span>
                    {asksYou(s) && <Chip hue="you">waits for you</Chip>}
                  </span>
                  <time className="row-span-2 self-center text-ui text-muted-foreground tabular-nums">{when(s.lastActivity ?? s.createdAt, now)}</time>
                  <span className="truncate text-ui text-muted-foreground">{projects.find((p) => p.projectId === s.__projectId)?.displayName ?? s.__projectId}</span>
                </button>
              ))}
            </div>
            {older > 0 && (
              <button type="button" onClick={() => setOlderShown(true)} className={cn(LINK, 'self-start')}>Show {count(older, 'older session')}</button>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
