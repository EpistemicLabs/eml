// The Tasks page's header in one row (decision page-header-quiet-controls): title, tabs Mine · Team · Routines,
// then the filters with Space first (on Team and Routines also the people filter), "Show done", a thin divider
// and the view switch (board, list) at the end. No counts in the header.
import { CircleCheck, Columns3, LayoutGrid, List, Sparkle, User, Users } from 'lucide-react';

import type { Board } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';
import type { V2TasksLayout, V2TasksTab } from '@/stores/useV2TasksStore';

import { FilterMenu, QUIET, QUIET_SET } from './FilterMenu';
import type { Person } from './tasksModel';

export const TABS: Array<[V2TasksTab, string]> = [['mine', 'Mine'], ['team', 'Team'], ['routines', 'Routines']];
/** The people filter's first entry: everyone, the default. */
export const EVERYONE = '*';

export function TasksHeader({ spaces, spaceId, people, picked, tab, layout, showDone, onTab, onSpace, onPerson, onShowDone, onLayout }: {
  spaces: Board['spaces'];
  spaceId: string | null;
  /** Everyone the people filter offers. */
  people: Person[];
  /** The picked handles; null is Everyone. */
  picked: ReadonlySet<string> | null;
  tab: V2TasksTab;
  layout: V2TasksLayout;
  showDone: boolean;
  onTab: (tab: V2TasksTab) => void;
  onSpace: (spaceId: string | null) => void;
  /** A handle, or EVERYONE. */
  onPerson: (handle: string) => void;
  onShowDone: () => void;
  onLayout: (layout: V2TasksLayout) => void;
}) {
  const space = spaces.find((s) => s.id === spaceId);
  const peopleText = !picked ? 'Everyone' : picked.size === 1 ? (people.find((p) => picked.has(p.handle))?.name ?? '1 picked') : `${picked.size} picked`;
  const tasksTab = tab !== 'routines';
  return (
    <div className="sticky top-0 z-(--z-raised) flex h-11 flex-shrink-0 items-center gap-5 border-b border-border bg-card px-5">
      <h1 className="m-0 text-heading font-semibold text-foreground">Tasks</h1>
      <div role="tablist" aria-label="Tasks" className="flex h-full gap-4.5">
        {TABS.map(([key, name]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => onTab(key)}
            className={cn('flex h-full items-center border-b-2 border-transparent text-body text-muted-foreground hover:text-foreground aria-selected:border-foreground aria-selected:font-medium aria-selected:text-foreground', FOCUS)}>
            {name}
          </button>
        ))}
      </div>
      <span className="flex-1" />
      <div className="flex items-center gap-1">
        <FilterMenu label="Space" icon={LayoutGrid} text={space?.name ?? 'All spaces'} set={!!space}
          options={[{ value: '', label: 'All spaces' }, ...spaces.map((s) => ({ value: s.id, label: s.name }))]}
          picked={new Set([space?.id ?? ''])} onPick={(v) => onSpace(v || null)} />
        {tab !== 'mine' && (
          <FilterMenu label="People" icon={Users} text={peopleText} set={!!picked} multiple
            options={[{ value: EVERYONE, label: 'Everyone' }, ...people.map((p) => ({ value: p.handle, label: p.name, icon: p.kind === 'agent' ? Sparkle : User }))]}
            picked={picked ?? new Set([EVERYONE])} onPick={onPerson} />
        )}
        {tasksTab && (
          <button type="button" aria-pressed={showDone} onClick={onShowDone} title="Show the Done column (last 7 days)" className={cn(QUIET, showDone && QUIET_SET)}>
            <CircleCheck aria-hidden className="size-3.5 shrink-0" strokeWidth={1.6} />
            Show done
          </button>
        )}
      </div>
      {tasksTab && (
        <>
          <span aria-hidden className="h-4.5 w-px bg-border" />
          <div role="group" aria-label="View" className="flex gap-0.5">
            {([['board', 'Board', Columns3], ['list', 'List', List]] as const).map(([key, name, Icon]) => (
              <button key={key} type="button" aria-label={name} title={name} aria-pressed={layout === key} onClick={() => onLayout(key)}
                className={cn('grid size-7 place-items-center rounded-md text-(--color-v2-faint) hover:text-foreground aria-pressed:bg-(--color-v2-picked) aria-pressed:text-foreground', FOCUS)}>
                <Icon aria-hidden className="size-4" strokeWidth={1.6} />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
