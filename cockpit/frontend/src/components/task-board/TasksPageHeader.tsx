// The header over the task board: "Tasks" with the Now / Plan tabs, or "Inbox" (decision
// navigation-with-missions: Tasks holds Now and Plan, Inbox is its own page).
import { openTasks } from '@/components/top-bar/taskPages';
import { cn } from '@/lib/utils';
import { PageHeader, TAB, TRACK } from '@/shared/view/ui';
import { useTaskView } from '@/stores/useTaskViewStore';

export function TasksPageHeader() {
  const { view } = useTaskView();
  if (view === 'inbox') return <PageHeader title="Inbox" />;
  return (
    <PageHeader title="Tasks">
      <div role="tablist" aria-label="Tasks view" className={cn(TRACK, 'bg-muted')}>
        {(['now', 'plan'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => openTasks(v)} title={`${v === 'now' ? 'Now' : 'Plan'} (G then ${v === 'now' ? 'N' : 'P'})`} className={TAB}>
            {v === 'now' ? 'Now' : 'Plan'}
          </button>
        ))}
      </div>
    </PageHeader>
  );
}
