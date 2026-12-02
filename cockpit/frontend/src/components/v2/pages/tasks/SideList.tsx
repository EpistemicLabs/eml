// The left column of an open task's window (decision tasks-page-mine-team-all-routines: "A task opened from a tab
// shows that tab's list on the left"; mockup TasksOpenModern): the tab's list in compact form, one line per task with
// a short status, grouped by column (Routines: by next run), the open task marked. A click opens another task.
import { ChevronLeft } from 'lucide-react';

import { type BoardTask, taskName } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';
import type { V2TasksTab } from '@/stores/useV2TasksStore';

import { Bang, ColumnGlyph } from './parts';
import { TABS } from './TasksHeader';
import { redNote, type RoutineRow, type V2Column, waitingText } from './tasksModel';

const ROW = cn('flex h-7.5 w-full min-w-0 items-center gap-2 pr-3 pl-7 text-left text-ui hover:bg-muted aria-[current=true]:bg-muted aria-[current=true]:font-medium aria-[current=true]:shadow-(--shadow-v2-you)', FOCUS);

/** The short status at the end of a row: what it waits for (orange when on the viewer), else the red "!" note. */
function Short({ task, viewer }: { task: BoardTask; viewer: string }) {
  const wait = waitingText(task, viewer);
  if (wait) return <span className={cn('shrink-0 text-caption font-medium', wait.you ? 'text-you-ink' : 'text-(--color-v2-faint)')}>{wait.text.replace(/^Waiting · /, '')}</span>;
  const note = redNote(task);
  if (note) return <span title={note} className="shrink-0 text-caption"><Bang /></span>;
  return null;
}

export function SideList({ tab, onTab, viewer, columns, routines, openId, onOpen, onBack }: {
  tab: V2TasksTab;
  onTab: (tab: V2TasksTab) => void;
  viewer: string;
  /** Mine and Team: the columns with their tasks. */
  columns?: Array<{ key: V2Column; name: string; tasks: BoardTask[] }>;
  /** Routines: the rows by next run. */
  routines?: RoutineRow[];
  openId: string | null;
  onOpen: (task: BoardTask) => void;
  onBack: () => void;
}) {
  return (
    <nav aria-label="Tasks list" className="flex min-h-0 w-(--size-v2-side) shrink-0 flex-col border-r border-border bg-card">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-border px-3">
        <button type="button" aria-label="Back to the board" title="Back to the board" onClick={onBack}
          className={cn('grid size-6 shrink-0 place-items-center rounded-md text-(--color-v2-faint) hover:bg-muted hover:text-foreground', FOCUS)}>
          <ChevronLeft aria-hidden className="size-4" />
        </button>
        <span className="text-heading font-semibold">Tasks</span>
        <div role="tablist" aria-label="Tasks" className="ml-auto flex h-full gap-3">
          {TABS.map(([key, name]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => onTab(key)}
              className={cn('flex h-full items-center border-b-2 border-transparent text-ui text-muted-foreground hover:text-foreground aria-selected:border-foreground aria-selected:font-medium aria-selected:text-foreground', FOCUS)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {columns?.filter((c) => c.tasks.length > 0).map((col) => (
          <section key={col.key} aria-label={col.name}>
            <h3 className="m-0 mt-1.5 flex h-7 items-center gap-2 px-3 text-ui font-semibold">
              <ColumnGlyph column={col.key} />{col.name}
              <span className="font-medium tabular-nums text-(--color-v2-faint)">{col.tasks.length}</span>
            </h3>
            {col.tasks.map((t) => (
              <button key={`${t.spaceId}:${t.id}`} type="button" aria-current={t.id === openId} onClick={() => onOpen(t)} className={ROW}>
                <span className="min-w-0 flex-1 truncate">{taskName(t)}</span>
                <Short task={t} viewer={viewer} />
              </button>
            ))}
          </section>
        ))}
        {routines?.map((r) => (
          <button key={`${r.task.spaceId}:${r.task.id}`} type="button" aria-current={r.task.id === openId} onClick={() => onOpen(r.task)} className={cn(ROW, 'pl-3')}>
            <span className="min-w-0 flex-1 truncate">{taskName(r.task)}</span>
            {r.failed && <Bang />}
            <span className="shrink-0 text-caption tabular-nums text-(--color-v2-faint)">{r.next}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}
