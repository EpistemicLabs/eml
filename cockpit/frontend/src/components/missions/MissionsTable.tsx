// The Missions overview: one row per mission, sub-missions indented
// under their parent. Mission · KPI · Latest update · Tasks · Owner · Updated. The latest update loads per row on its
// own; the rest shows at once.
import { kpiOf, latestUpdate, type MissionCounts, type MissionNode, useMissionState } from '@/lib/missions';
import { agentName, agoShort } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import { CountsText, KpiCell, UpdateBy } from './MissionParts';

export interface MissionRowData { node: MissionNode; counts: MissionCounts; activity: number }

const HEAD = 'text-caption font-semibold uppercase tracking-wide text-muted-foreground';

export function MissionsTable({ rows, now, onOpen }: { rows: MissionRowData[]; now: number; onOpen: (key: string) => void }) {
  return (
    <div role="table" aria-label="Missions" className="w-full max-w-(--container-missions)">
      <div role="row" className="grid grid-cols-(--grid-missions-row) gap-5 border-b border-border bg-(--color-v2-band) px-5 py-2 max-md:hidden">
        {['Mission', 'KPI', 'Latest update', 'Tasks', 'Owner', 'Updated'].map((h) => <span key={h} role="columnheader" className={HEAD}>{h}</span>)}
      </div>
      {rows.map((row) => <MissionRow key={row.node.key} row={row} now={now} onOpen={onOpen} />)}
    </div>
  );
}

function MissionRow({ row, now, onOpen }: { row: MissionRowData; now: number; onOpen: (key: string) => void }) {
  const { node, counts, activity } = row;
  const m = node.mission;
  const kpi = kpiOf(m.metadata);
  return (
    <button type="button" role="row" data-mission={node.key} onClick={() => onOpen(node.key)}
      className={cn('grid w-full grid-cols-(--grid-missions-row) items-start gap-5 border-b border-border px-5 py-3 text-left hover:bg-muted/60 max-md:grid-cols-1 max-md:gap-2', FOCUS)}>
      <span role="cell" className="relative flex min-w-0 flex-col gap-0.5" style={{ paddingLeft: `calc(${node.depth} * var(--space-mission-indent))` }}>
        {node.depth > 0 && <span aria-hidden className="absolute -top-1 h-3 w-2.5 rounded-bl-md border-b border-l border-border-strong" style={{ left: `calc(${node.depth - 1} * var(--space-mission-indent) + var(--spacing) * 1.5)` }} />}
        <span className="truncate text-body font-semibold">{m.name}</span>
        {m.goal ? <span className="line-clamp-2 text-ui text-muted-foreground">{m.goal}</span> : <span className="text-ui text-muted-foreground">No goal yet</span>}
      </span>
      <span role="cell" className="min-w-0"><KpiCell kpi={kpi} /></span>
      <span role="cell" className="min-w-0"><UpdateCell row={row} now={now} /></span>
      <span role="cell" className="min-w-0"><CountsText counts={counts} /></span>
      <span role="cell" className="min-w-0 max-md:hidden">
        {m.owner && <span className="inline-flex h-5 max-w-full items-center rounded-full bg-muted/60 px-2 text-caption font-medium"><span className="truncate">{agentName(m.owner)}</span></span>}
      </span>
      <span role="cell" className="text-caption tabular-nums text-muted-foreground max-md:hidden">{activity > 0 ? agoShort(activity, now) : ''}</span>
    </button>
  );
}

/** The newest status of the mission's brain page; its own request, so a slow or failed one holds up nothing else. */
function UpdateCell({ row, now }: { row: MissionRowData; now: number }) {
  const { data, isPending, isError } = useMissionState(row.node.mission);
  if (isPending) return <span aria-label="Loading the latest update" className="flex flex-col gap-1.5 pt-1"><span className="h-2.5 w-4/5 animate-pulse rounded-sm bg-muted" /><span className="h-2.5 w-1/2 animate-pulse rounded-sm bg-muted" /></span>;
  if (isError) return <span className="text-ui text-muted-foreground">Couldn’t load the latest update.</span>;
  const update = latestUpdate(data);
  if (!update) return <span className="text-ui text-muted-foreground">No update yet</span>;
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="line-clamp-2 text-compact">{update.state}</span>
      {update.next && <span className="truncate text-ui text-muted-foreground">Next: {update.next}</span>}
      <UpdateBy update={update} now={now} />
    </span>
  );
}
