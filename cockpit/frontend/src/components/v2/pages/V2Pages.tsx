// The pages of the new sidebar's four rows. Each reuses today's screen under a page header:
// Brain picks its space with tabs that carry each space's review count (decision
// space-choice-where-needed, mockup SpaceBBrain); Tasks is today's task board with Now / Plan;
// Inbox is the board's Inbox; Missions stays empty until it has content (decision
// slice-1-sidebar-details).
import type { ReactNode } from 'react';

import BrainDashboard from '@/components/brain/BrainDashboard';
import type { ProjectActions } from '@/components/projects/useProjectActions';
import { TaskBoard } from '@/components/task-board/TaskBoard';
import type { ProjectsBySpace } from '@/hooks/useProjectsState';
import { reset as resetBrainSurface } from '@/lib/brain-nav';
import { cn } from '@/lib/utils';
import { FOCUS, TAB, TRACK } from '@/shared/view/ui';
import * as paneStore from '@/stores/usePaneStore';
import { paneSpaceKey } from '@/stores/useSpaceStore';
import { useTaskView } from '@/stores/useTaskViewStore';

import { useReviewCounts } from '../useReviewCounts';
import { openTasks } from './taskPages';

function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex h-11 flex-shrink-0 items-center gap-4 border-b border-border bg-card px-5">
      <h1 className="m-0 text-heading font-semibold text-foreground">{title}</h1>
      {children}
    </div>
  );
}

export function V2BrainPage() {
  const { bySpace, spaces } = useReviewCounts();
  const activeSpaceId = paneStore.useActiveSpaceId();
  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <PageHeader title="Brain">
        {spaces.length > 1 && (
          <div role="tablist" aria-label="Space" className="flex h-full gap-4.5">
            {spaces.map((space) => {
              const key = paneSpaceKey(space);
              const selected = key === activeSpaceId;
              const count = bySpace.get(space.id) ?? 0;
              return (
                <button key={space.id} type="button" role="tab" aria-selected={selected}
                  onClick={() => { if (selected) resetBrainSurface('tab'); else paneStore.activateSpace(key); }}
                  className={cn('flex h-full items-center gap-1.5 border-b-2 border-transparent text-body text-muted-foreground hover:text-foreground aria-selected:border-foreground aria-selected:font-medium aria-selected:text-foreground', FOCUS)}>
                  {space.name}
                  {count > 0 && (
                    <span title={`${count} to review`} aria-label={`${count} to review`}
                      className="rounded-full bg-(--color-v2-you-tint) px-1.5 font-code text-caption font-semibold text-you-ink tabular-nums">{count}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </PageHeader>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <BrainDashboard />
      </div>
    </div>
  );
}

export function V2TasksPage({ projects, projectActions }: { projects: ProjectsBySpace; projectActions: ProjectActions }) {
  const { view } = useTaskView();
  const inbox = view === 'inbox';
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <PageHeader title={inbox ? 'Inbox' : 'Tasks'}>
        {!inbox && (
          <div role="tablist" aria-label="Tasks view" className={cn(TRACK, 'bg-muted')}>
            {(['now', 'plan'] as const).map((v) => (
              <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => openTasks(v)} title={`${v === 'now' ? 'Now' : 'Plan'} (G then ${v === 'now' ? 'N' : 'P'})`} className={TAB}>
                {v === 'now' ? 'Now' : 'Plan'}
              </button>
            ))}
          </div>
        )}
      </PageHeader>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <TaskBoard projects={projects} projectActions={projectActions} />
      </div>
    </div>
  );
}

export function V2MissionsPage() {
  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <PageHeader title="Missions" />
    </div>
  );
}
