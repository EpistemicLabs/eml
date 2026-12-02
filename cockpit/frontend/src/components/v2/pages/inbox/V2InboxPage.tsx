// The new Inbox (slice 3; decisions inbox-window-middle-as-alpha, inbox-left-column-and-headers,
// redesign-slice-3-build-choices): the window list · task · chat with no page header. It draws inside today's task
// board (its renderInbox), so the task and chat columns are alpha's task panel in its new look with every action it
// has today. Every pick of the Inbox opens the newest item of the filtered list (with All spaces the active space
// switches with it); so does picking a space when the open item is not in it. × leaves the middle column empty.
import { useEffect, useMemo, useRef, useState } from 'react';

import type { ProjectActions } from '@/components/projects/useProjectActions';
import { TaskBoard, type TaskBoardInboxApi } from '@/components/task-board/TaskBoard';
import type { ProjectsBySpace } from '@/hooks/useProjectsState';
import { resolveFilter } from '@/lib/task-board';
import { setTaskFilter, useTaskFilter } from '@/stores/useTaskFilterStore';
import { useTaskView } from '@/stores/useTaskViewStore';

import { InboxSide } from './InboxSide';
import { firstOpenable, inboxRows, isCurrent } from './inboxModel';

/**
 * The last pick of the view the Inbox has answered. It outlives the page: coming back from a desk is no pick and keeps
 * what was open, while a pick (sidebar, ⌘., G then I) opens the newest item even when the page mounts afresh with it.
 */
let answeredPick: number | null = null;
export const resetInboxPicksForTests = () => { answeredPick = null; };

export function V2InboxPage({ projects, projectActions }: { projects?: ProjectsBySpace; projectActions?: ProjectActions }) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="relative flex min-h-0 flex-1 flex-col">
        <TaskBoard projects={projects} projectActions={projectActions} renderInbox={(api) => <InboxWindow api={api} />} />
      </div>
    </div>
  );
}

type Owed = { why: 'pick' | 'space'; armed: boolean };

function InboxWindow({ api }: { api: TaskBoardInboxApi }) {
  const { board } = api;
  const { picks } = useTaskView();
  const { spaceId } = resolveFilter(useTaskFilter(), board.spaces);
  const rows = useMemo(() => inboxRows(board.inbox, spaceId), [board.inbox, spaceId]);
  const hasTask = (id: string) => board.tasks.some((t) => t.id === id) || (board.closed ?? []).some((t) => t.id === id);

  // What opens on its own: decided one render after the pick, since the board closes the open item on a pick in the
  // same commit as this page's effect runs.
  const owed = useRef<Owed | null>(null);
  const seenSpace = useRef(spaceId);
  const [, kick] = useState(0);
  useEffect(() => {
    if (picks !== answeredPick) { answeredPick = picks; seenSpace.current = spaceId; owed.current = { why: 'pick', armed: false }; }
    else if (spaceId !== seenSpace.current) { seenSpace.current = spaceId; owed.current = { why: 'space', armed: false }; }
    const o = owed.current;
    if (!o) return;
    if (!o.armed) { o.armed = true; kick((n) => n + 1); return; }
    owed.current = null;
    const first = firstOpenable(rows, hasTask);
    const somethingOpen = Boolean(api.openId || api.openSessionId);
    if (o.why === 'space' && somethingOpen && rows.some((r) => r.taskId === api.openId)) return;
    if (!first) { if (o.why === 'pick') api.closeTask(); return; }
    if (!isCurrent(first, api.openId, api.openAsk)) api.openItem(first);
  });

  return (
    <div className="flex min-h-0 flex-1 bg-card">
      <InboxSide spaces={board.spaces} spaceId={spaceId} onSpace={(id) => setTaskFilter({ spaceId: id })} rows={rows} now={api.now}
        openId={api.openId} openAsk={api.openAsk} openSessionId={api.panel ? api.openSessionId : null} onOpen={api.openItem} unread={api.unread}
        running={{ rows: api.working, open: api.runningOpen, current: api.panel ? api.currentWorking : null, onToggle: api.onToggleRunning, onOpen: api.openWorking }} />
      {api.panel ?? <div aria-label="Nothing open" role="region" className="min-w-0 flex-1 bg-card" />}
    </div>
  );
}
