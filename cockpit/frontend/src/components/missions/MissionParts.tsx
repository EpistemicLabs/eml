// Pieces the Missions overview and the mission share (tokens only): the KPI, the latest update, the counts.
import { StateIcon } from '@/components/task-tree/StateIcon';
import { countsLine, type Kpi, type MissionCounts, type MissionUpdate } from '@/lib/missions';
import { agentName, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';

/** The KPI's bar: how far from the start to the target. Neutral ink: green already means "waits for you" (UI10). */
export function KpiBar({ pct, className }: { pct: number; className?: string }) {
  return (
    <span role="img" aria-label={`${pct}% of the way`} className={cn('block h-1 overflow-hidden rounded-full bg-muted', className)}>
      <span className="block h-full rounded-full bg-muted-foreground" style={{ width: `${pct}%` }} />
    </span>
  );
}

/** A row's KPI: the value large, its label and target, the bar and the share of the way; "No KPI yet" without one. */
export function KpiCell({ kpi }: { kpi: Kpi | null }) {
  if (!kpi) return <span className="text-ui text-muted-foreground">No KPI yet</span>;
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <span className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap">
        <span className="text-heading font-semibold tabular-nums">{kpi.value}</span>
        <span className="min-w-0 truncate text-ui text-muted-foreground" title={`${kpi.label} · target ${kpi.target}`}>{kpi.label} · target {kpi.target}</span>
      </span>
      <KpiBar pct={kpi.pct} />
      <span className="text-caption tabular-nums text-muted-foreground">{kpi.pct}% of the way{kpi.start !== null ? ` · from ${kpi.start}` : ''}</span>
    </span>
  );
}

/** Who wrote an update: an agent is marked as one (UX20). */
export function UpdateBy({ update, now }: { update: MissionUpdate; now: number }) {
  return (
    <span className="flex min-w-0 items-center gap-1 text-caption text-muted-foreground">
      <span className="truncate">{[update.by ? `${agentName(update.by)}${update.agent ? ' · agent' : ''}` : null, when(update.at, now)].filter(Boolean).join(' · ')}</span>
    </span>
  );
}

/** "Your move: N" in plain text after the green state icon (decision 6112ec0e), then what runs and how many tasks are open. */
export function CountsText({ counts, className }: { counts: MissionCounts; className?: string }) {
  return (
    <span className={cn('text-ui text-muted-foreground', className)}>
      {counts.needYou > 0 && <><span className="inline-flex items-center gap-1 text-foreground"><StateIcon kind="you" />Your move: {counts.needYou}</span> · </>}
      {countsLine(counts)}
    </span>
  );
}
