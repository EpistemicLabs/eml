// Pieces the Missions overview and the mission share (tokens only): the KPI, the latest update, the counts.
import { StateIcon } from '@/components/task-tree/StateIcon';
import { countsLine, type Kpi, type MissionCounts, type MissionUpdate } from '@/lib/missions';
import { agentName, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';

/** The KPI's bar: how far from the start to the target; any progress shows. Neutral ink: green already means "waits for you" (UI10). */
export function KpiBar({ pct, share, className }: { pct: number; share?: string; className?: string }) {
  return (
    <span role="img" aria-label={`${share ?? `${pct}%`} of the way`} className={cn('block h-1 overflow-hidden rounded-full bg-muted', className)}>
      <span className="block h-full rounded-full bg-muted-foreground" style={{ width: share === '<1%' ? '2px' : `${pct}%` }} />
    </span>
  );
}

/** A row's KPI (decision missions-overview-kpi-cell): the value large, the target beside it, the label below, then
 *  the bar with the share of the way. Without a KPI a quiet dash. */
export function KpiCell({ kpi }: { kpi: Kpi | null }) {
  if (!kpi) return <span aria-label="No KPI yet" className="text-body text-muted-foreground">—</span>;
  const m = kpi.measure;
  // A KPI that is only a target date: the date large, the label below.
  if (!m) {
    return (
      <span className="flex min-w-0 flex-col gap-1">
        <span className="whitespace-nowrap text-display font-semibold tabular-nums">{kpi.due}</span>
        <span className="truncate text-ui text-muted-foreground" title={kpi.label}>{kpi.label === 'KPI' ? 'target date' : kpi.label}</span>
      </span>
    );
  }
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <span className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap">
        <span className="text-display font-semibold tabular-nums">{m.amount}</span>
        <span className="min-w-0 truncate text-body tabular-nums text-muted-foreground" title={`target ${m.target}`}>/ {m.target}</span>
      </span>
      <span className="truncate text-ui text-muted-foreground" title={kpi.label}>{kpi.label}{kpi.due ? ` · by ${kpi.due}` : ''}</span>
      <span className="flex items-center gap-2">
        <KpiBar pct={m.pct} share={m.share} className="flex-1" />
        <span className="text-caption tabular-nums text-muted-foreground">{m.share}</span>
      </span>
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

/** The overview's Tasks cell (Dominik 2026-12-08, mockup T2): the open tasks, then what waits for you, "N waiting for you" (the green state
 *  icon, decision 6112ec0e) and what runs. */
export function TasksCell({ counts }: { counts: MissionCounts }) {
  if (counts.total === 0) return <span className="text-ui text-muted-foreground">No open tasks</span>;
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="text-body font-medium tabular-nums">{counts.total} task{counts.total === 1 ? '' : 's'}</span>
      {(counts.needYou > 0 || counts.running > 0) && (
        <span className="flex flex-wrap items-center gap-x-1 text-ui tabular-nums text-muted-foreground">
          {counts.needYou > 0 && <span className="inline-flex items-center gap-1 text-foreground"><StateIcon kind="you" />{counts.needYou} waiting for you</span>}
          {counts.needYou > 0 && counts.running > 0 && <span aria-hidden>·</span>}
          {counts.running > 0 && <span>{counts.running} running</span>}
        </span>
      )}
    </span>
  );
}
