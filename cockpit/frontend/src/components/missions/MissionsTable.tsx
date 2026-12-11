// The Missions overview: one row per mission, sub-missions indented under their parent (no tree lines, decision
// missions-overview-first-column), foldable per mission.
// Mission · KPI · Latest update · Tasks · Owner (shared spaces only) · Updated. The latest update loads per row on its own; the rest shows
// at once.
import { useMemo } from 'react';
import { ChevronRight } from 'lucide-react';

import { kpiOf, latestUpdate, type MissionCounts, type MissionNode, useMissionState } from '@/lib/missions';
import { agentName, agoShort } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';
import { toggleMissionCollapsed, useMissionsCollapsed } from '@/stores/useMissionsCollapsedStore';

import { KpiCell, TasksCell, UpdateBy } from './MissionParts';

export interface MissionRowData { node: MissionNode; counts: MissionCounts; activity: number }

// The KPI column shows only where the table is wide enough for every column (--container-missions-kpi); narrower, it goes and the
// latest update keeps its room.
const grid = (owner: boolean) => (owner
  ? 'grid-cols-(--grid-missions-row-narrow) @missions-kpi/missions:grid-cols-(--grid-missions-row)'
  : 'grid-cols-(--grid-missions-row-solo-narrow) @missions-kpi/missions:grid-cols-(--grid-missions-row-solo)');
const KPI_COLUMN = 'hidden @missions-kpi/missions:block';

const HEAD = 'text-caption font-semibold uppercase tracking-wide text-muted-foreground';

export function MissionsTable({ rows, now, onOpen, showSpace, showOwner }: {
  rows: MissionRowData[]; now: number; onOpen: (key: string) => void; showSpace: boolean;
  /** Only a shared space has owners to tell apart (Dominik 2026-12-08); without one the column goes. */
  showOwner: boolean;
}) {
  const collapsed = useMissionsCollapsed();
  const { shown, hidden } = useMemo(() => visibleTree(rows, collapsed), [rows, collapsed]);
  return (
    <div role="table" aria-label="Missions" className="@container/missions w-full max-w-(--container-missions)">
      <div role="row" className={cn('grid gap-5 border-b border-border bg-(--color-v2-band) px-5 py-2 max-md:hidden', grid(showOwner))}>
        {['Mission', 'KPI', 'Latest update', 'Tasks', ...(showOwner ? ['Owner'] : []), 'Updated'].map((h) => <span key={h} role="columnheader" className={cn(HEAD, h === 'KPI' && KPI_COLUMN)}>{h}</span>)}
      </div>
      {shown.map((row) => (
        <MissionRow key={row.node.key} row={row} now={now} onOpen={onOpen}
          folded={collapsed.has(row.node.key)} hidden={hidden.get(row.node.key) ?? 0} showSpace={showSpace} showOwner={showOwner} />
      ))}
    </div>
  );
}

/** The rows left once folded missions hide their sub-missions; `hidden` counts what a folded mission hides, all levels. */
function visibleTree(rows: MissionRowData[], collapsed: ReadonlySet<string>) {
  const byKey = new Map(rows.map((r) => [r.node.key, r.node]));
  const hidden = new Map<string, number>();
  const shown = rows.filter((r) => {
    // The outermost folded ancestor is the one still shown: it counts this row.
    let outer: MissionNode | undefined;
    for (let p = r.node.parentKey ? byKey.get(r.node.parentKey) : undefined; p; p = p.parentKey ? byKey.get(p.parentKey) : undefined) {
      if (collapsed.has(p.key)) outer = p;
    }
    if (outer) hidden.set(outer.key, (hidden.get(outer.key) ?? 0) + 1);
    return !outer;
  });
  return { shown, hidden };
}

function MissionRow({ row, now, onOpen, folded, hidden, showSpace, showOwner }: {
  row: MissionRowData; now: number; onOpen: (key: string) => void; folded: boolean; hidden: number; showSpace: boolean; showOwner: boolean;
}) {
  const { node, counts, activity } = row;
  const m = node.mission;
  const kpi = kpiOf(m.kpi);
  const top = node.depth === 0;
  const toggle = node.children.length > 0;
  return (
    // A click anywhere on the row opens the mission; the name is its button for the keyboard, the fold toggle stops
    // its click from reaching the row.
    <div role="row" data-mission={node.key} onClick={() => onOpen(node.key)}
      className={cn('grid w-full cursor-pointer items-start gap-5 border-b border-border px-5 py-3 text-left hover:bg-(--color-v2-hover) max-md:grid-cols-1 max-md:gap-2', grid(showOwner))}>
      <span role="cell" className="flex min-w-0 gap-0.5" style={{ paddingLeft: `calc(${node.depth} * var(--space-mission-indent))` }}>
        {toggle ? (
          <button type="button" aria-expanded={!folded} aria-label={`${folded ? 'Show' : 'Hide'} the sub-missions of ${m.name}`}
            onClick={(e) => { e.stopPropagation(); toggleMissionCollapsed(node.key); }}
            className={cn('flex h-5 w-4.5 flex-none items-center justify-center rounded-sm text-muted-foreground hover:bg-(--color-v2-hover) hover:text-foreground', FOCUS)}>
            <ChevronRight aria-hidden className={cn('size-3.5 transition-transform duration-(--duration-fast)', !folded && 'rotate-90')} />
          </button>
        ) : <span aria-hidden className="w-4.5 flex-none" />}
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-2">
            <button type="button" data-mission-name
              className={cn('min-w-0 truncate rounded-sm text-left', top ? 'text-heading font-semibold tracking-(--tracking-title)' : 'text-body font-medium', FOCUS)}>
              {m.name}
            </button>
            {top && showSpace && <span className="inline-flex h-4.5 flex-none items-center rounded-sm bg-muted px-1.5 text-caption font-medium text-muted-foreground">{m.spaceName}</span>}
          </span>
          {m.goal
            ? <span className="line-clamp-2 text-ui text-muted-foreground">{m.goal}</span>
            : <span className="text-ui italic text-muted-foreground">No goal yet</span>}
          {folded && hidden > 0 && <span className="pt-0.5 text-caption text-muted-foreground">{hidden} sub-mission{hidden === 1 ? '' : 's'} hidden</span>}
        </span>
      </span>
      <span role="cell" className={cn('min-w-0', KPI_COLUMN, 'max-md:block')}><KpiCell kpi={kpi} /></span>
      <span role="cell" className="min-w-0"><UpdateCell row={row} now={now} /></span>
      <span role="cell" className="min-w-0"><TasksCell counts={counts} /></span>
      {showOwner && (
        <span role="cell" className="min-w-0 max-md:hidden">
          {m.owner && <span className="inline-flex h-5 max-w-full items-center rounded-full bg-muted/60 px-2 text-caption font-medium"><span className="truncate">{agentName(m.owner)}</span></span>}
        </span>
      )}
      <span role="cell" className="text-caption tabular-nums text-muted-foreground max-md:hidden">{activity > 0 ? agoShort(activity, now) : ''}</span>
    </div>
  );
}

/** The newest status of the mission's brain page, without its next step (Dominik 2026-12-08); its own request, so a slow or failed one holds up nothing else. */
function UpdateCell({ row, now }: { row: MissionRowData; now: number }) {
  const { data, isPending, isError } = useMissionState(row.node.mission);
  if (isPending) return <span aria-label="Loading the latest update" className="flex flex-col gap-1.5 pt-1"><span className="h-2.5 w-4/5 animate-pulse rounded-sm bg-muted" /><span className="h-2.5 w-1/2 animate-pulse rounded-sm bg-muted" /></span>;
  if (isError) return <span className="text-ui text-muted-foreground">Couldn’t load the latest update.</span>;
  const update = latestUpdate(data);
  if (!update) return <span className="text-ui text-muted-foreground">No update yet</span>;
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="line-clamp-2 text-compact">{update.state}</span>
      <UpdateBy update={update} now={now} />
    </span>
  );
}
