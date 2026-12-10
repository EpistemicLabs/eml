// One mission: where it stands (goal, people, KPI), its latest update
// with the earlier ones, its sub-missions, its tasks by state as on the Tasks page, and a journal from what its tasks
// did. Its knowledge (decisions, rules, graph) stays in Brain.
import { ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { LayoutSwitch, ToggleFilter } from '@/components/task-board/FilterBar';
import { DonePanel, NowBoard } from '@/components/task-board/NowBoard';
import { journalOf, kpiOf, latestUpdate, type Mission, peopleOn, tasksIn, useEarlierUpdates, useMissionState, useMissionWorkspaces, withSubMissions } from '@/lib/missions';
import { agentName, agentsOf, type Board, type BoardTask, type TaskFilter, type TasksLayout, when } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { Empty, FOCUS, Input, LABEL } from '@/shared/view/ui';
import { getTaskView, requestTaskPanel, setTaskOrigin, switchTaskView } from '@/stores/useTaskViewStore';
import { setTopView } from '@/stores/useTopViewStore';

import { MissionMenu, renameMission } from './MissionActions';
import { CountsText, KpiBar, UpdateBy } from './MissionParts';
import type { MissionRowData } from './MissionsTable';

/**
 * A task opens in the Tasks page's window, whose "‹" names the mission and comes back to it. From the Inbox view the
 * Tasks page switches to Team first, without a pick, so the task's list holds it.
 */
function openTaskFrom(mission: Mission, task: BoardTask): void {
  if (getTaskView() === 'inbox') switchTaskView('team');
  setTaskOrigin({ name: mission.name, back: () => setTopView('missions') });
  requestTaskPanel(task.id, task);
  setTopView('tasks');
}

export function MissionDetail({ board, now, row, rows, onBack, onOpenMission }: {
  board: Board; now: number; row: MissionRowData; rows: MissionRowData[]; onBack: () => void; onOpenMission: (m: Mission) => void;
}) {
  const m = row.node.mission;
  const nodes = useMemo(() => rows.map((r) => r.node), [rows]);
  const keys = useMemo(() => withSubMissions(row.node.key, nodes), [row.node.key, nodes]);
  // The mission's tasks and its sub-missions': the board shows exactly them, with no people or space filter of Tasks.
  const missionBoard = useMemo<Board>(() => ({ ...board, tasks: tasksIn(board, keys), closed: (board.closed ?? []).filter((c) => c.project && keys.has(`${c.spaceId}/${c.project}`)) }), [board, keys]);
  const [layout, setLayout] = useState<TasksLayout>('list');
  const [doneOpen, setDoneOpen] = useState(false);
  const filter = useMemo<TaskFilter>(() => ({ spaceId: null, people: null, layout }), [layout]);
  const agents = useMemo(() => agentsOf(board), [board]);
  const people = useMemo(() => peopleOn(m, missionBoard.tasks), [m, missionBoard.tasks]);
  const journal = useMemo(() => journalOf(board, keys), [board, keys]);
  const subs = rows.filter((r) => r.node.parentKey === row.node.key);
  const parent = row.node.parentKey ? rows.find((r) => r.node.key === row.node.parentKey) : undefined;
  const kpi = kpiOf(m.kpi);
  const workspaces = useMissionWorkspaces(m);
  const openTask = (t: BoardTask) => openTaskFrom(m, t);
  const qc = useQueryClient();
  // Renaming in place: the title becomes a field; Enter saves, Escape or leaving it unchanged cancels.
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [savingName, setSavingName] = useState(false);
  const startRename = () => { setName(m.name); setRenameError(null); setRenaming(true); };
  const saveName = async () => {
    const next = name.trim();
    if (!next || next === m.name) { setRenaming(false); return; }
    setSavingName(true);
    try {
      await renameMission(m, next);
      void qc.invalidateQueries({ queryKey: ['missions'] });
      void qc.invalidateQueries({ queryKey: ['projects'] });
      setRenaming(false);
    } catch (e) {
      setRenameError(e instanceof Error && e.message ? e.message : 'The name was not saved.');
    } finally {
      setSavingName(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-border px-5">
        <span className="flex min-w-0 items-center gap-1.5">
          <button type="button" aria-label="Back to Missions" title="Back to Missions" onClick={onBack}
            className={cn('-ml-1.5 grid h-5.5 w-4.5 place-items-center rounded-md text-heading text-muted-foreground hover:bg-(--color-v2-hover) hover:text-foreground', FOCUS)}>‹</button>
          <h1 className="m-0 text-heading font-semibold text-foreground">Missions</h1>
        </span>
        <span className="truncate text-ui text-muted-foreground">{m.spaceName}</span>
        <span className="flex-1" />
        <ToggleFilter label="Show done" title="Show what was done in this mission in the last 7 days" on={doneOpen} onChange={setDoneOpen} />
        <span className="max-md:hidden"><LayoutSwitch layout={layout} onChange={setLayout} /></span>
        <MissionMenu mission={m} onRename={startRename} />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_var(--container-mission-journal)] max-md:flex max-md:flex-col max-md:overflow-y-auto">
        <div className="flex min-h-0 min-w-0 flex-col overflow-y-auto border-r border-border max-md:overflow-visible max-md:border-r-0">
          <section aria-label="Where it stands" className="grid shrink-0 grid-cols-(--grid-mission-head) gap-8 px-6 pb-4 pt-4.5 max-md:grid-cols-1 max-md:gap-4">
            <div className="min-w-0">
              {parent && (
                <button type="button" onClick={() => onOpenMission(parent.node.mission)} className={cn('mb-1 truncate text-ui text-muted-foreground hover:text-foreground hover:underline', FOCUS)}>
                  Part of {parent.node.mission.name}
                </button>
              )}
              {renaming ? (
                <div>
                  <Input aria-label="Mission name" type="text" value={name} autoFocus disabled={savingName} className="text-display font-semibold"
                    onChange={(e) => setName(e.target.value)} onBlur={() => { if (!savingName && !renameError) void saveName(); }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') { e.preventDefault(); void saveName(); }
                      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setRenaming(false); }
                    }} />
                  <p role={renameError ? 'alert' : undefined} className={cn('m-0 mt-1 text-ui', renameError ? 'text-stopped-ink' : 'text-muted-foreground')}>
                    {renameError ?? 'Enter saves · Esc cancels. The name changes in the brain too, so agents see it.'}
                  </p>
                </div>
              ) : (
                <h2 className="m-0 text-display font-semibold">{m.name}</h2>
              )}
              <p className="m-0 mt-1.5 max-w-(--container-measure) text-body text-muted-foreground">{m.goal || 'No goal yet — brain hygiene asks for one.'}</p>
              {workspaces.length > 0 && (
                <p aria-label="Workspaces" className="m-0 mt-1 text-ui text-muted-foreground">
                  Works in {workspaces.map((w, i) => (
                    <span key={w.id}>{i > 0 && ' · '}<span className="font-medium text-foreground" title={w.repo_url ?? undefined}>{w.name}</span></span>
                  ))}
                </p>
              )}
              {people.length > 0 && (
                <div aria-label="People on this mission" className="mt-3 flex flex-wrap gap-1.5">
                  {people.map((p) => {
                    const agent = agents.has(p);
                    return (
                      <span key={p} className="inline-flex h-5.5 items-center gap-1 rounded-full bg-muted/60 px-2 text-caption font-medium">
                        {agentName(p)}
                        {p === m.owner && <span className="font-normal text-muted-foreground">· owner</span>}
                        {agent && <span className="font-normal text-muted-foreground">· agent</span>}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
            <div aria-label="KPI" className="min-w-0">
              {kpi?.measure ? (
                <>
                  <div className={LABEL}>{kpi.label}</div>
                  <div className="mt-1 text-display font-semibold tabular-nums">{kpi.measure.value}</div>
                  <div className="text-ui text-muted-foreground">{kpi.measure.start !== null ? `from ${kpi.measure.start} · ` : ''}target {kpi.measure.target}{kpi.due ? ` by ${kpi.due}` : ''}</div>
                  <KpiBar pct={kpi.measure.pct} className="mt-2 h-1.5" />
                  <div className="mt-1 text-caption tabular-nums text-muted-foreground">{kpi.measure.pct}% of the way</div>
                </>
              ) : kpi ? (
                <>
                  <div className={LABEL}>{kpi.label === 'KPI' ? 'Target date' : kpi.label}</div>
                  <div className="mt-1 text-display font-semibold tabular-nums">{kpi.due}</div>
                </>
              ) : (
                <>
                  <div className={LABEL}>KPI</div>
                  <p className="m-0 mt-1 text-ui text-muted-foreground">No KPI yet. Set one in the ··· menu (KPI…): a target to reach, a target date, or both.</p>
                </>
              )}
            </div>
          </section>

          <LatestUpdate mission={m} now={now} />

          {subs.length > 0 && (
            <section aria-label="Sub-missions" className="flex shrink-0 flex-wrap gap-2 px-6 pb-4">
              {subs.map((s) => {
                const sk = kpiOf(s.node.mission.kpi);
                return (
                  <button key={s.node.key} type="button" onClick={() => onOpenMission(s.node.mission)}
                    className={cn('flex min-w-56 max-w-80 flex-col gap-0.5 rounded-lg border border-border px-3 py-2 text-left hover:border-border-strong', FOCUS)}>
                    <span className="truncate text-body font-medium">↳ {s.node.mission.name}</span>
                    <CountsText counts={s.counts} className="text-caption" />
                    {sk && <span className="text-caption tabular-nums text-muted-foreground">{sk.measure ? `${sk.measure.value} · ${sk.measure.pct}% of the way` : `by ${sk.due}`}</span>}
                  </button>
                );
              })}
            </section>
          )}

          <section aria-label="Tasks" className="flex min-h-0 flex-1 flex-col max-md:flex-none">
            {row.counts.total === 0
              ? <div className="border-t border-border px-6 py-4"><Empty>No open tasks in this mission.</Empty></div>
              : <NowBoard board={missionBoard} now={now} tab="team" filter={filter} onOpen={openTask} movedId={null} />}
          </section>
        </div>

        <aside aria-label="Journal" className="flex min-h-0 flex-col max-md:border-t max-md:border-border">
          <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-4">
            <h2 className="m-0 text-body font-semibold">Journal</h2>
            <span className="text-caption text-muted-foreground">what its tasks did</span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {journal.length === 0 && <div className="px-4 py-3"><Empty>Nothing happened here lately.</Empty></div>}
            {journal.map((j, i) => {
              const t = missionBoard.tasks.find((x) => x.id === j.taskId && x.spaceId === j.spaceId);
              return (
                <div key={`${j.at}-${j.taskId}-${i}`} className="grid grid-cols-(--grid-mission-journal) gap-2 border-b border-border/60 px-4 py-1.75 text-compact">
                  <time className="text-caption tabular-nums text-muted-foreground">{when(j.at, now)}</time>
                  <span className="min-w-0 text-muted-foreground">
                    {t ? <button type="button" onClick={() => openTask(t)} className={cn('text-left font-medium text-foreground hover:underline', FOCUS)}>{j.task}</button> : <span className="font-medium text-foreground">{j.task}</span>}
                    {' · '}{j.what}
                  </span>
                </div>
              );
            })}
          </div>
        </aside>
      </div>

      <DonePanel board={missionBoard} now={now} tab="team" filter={filter} open={doneOpen} onClose={() => setDoneOpen(false)} onOpen={openTask} />
    </div>
  );
}

/** The mission's newest update, and its earlier ones behind "All updates" (the brain keeps them as superseded). */
function LatestUpdate({ mission, now }: { mission: Mission; now: number }) {
  const { data, isPending, isError, refetch } = useMissionState(mission);
  const [all, setAll] = useState(false);
  const earlier = useEarlierUpdates(mission, true);
  const count = earlier.data ? earlier.data.length + 1 : null;
  const update = latestUpdate(data);
  return (
    <section aria-label="Latest update" className="mx-6 mb-4 flex shrink-0 flex-col gap-1 rounded-lg border border-border bg-background px-3.5 py-2.5">
      <div className="flex items-center gap-2">
        <span className={LABEL}>Latest update</span>
        <span className="flex-1" />
        {update && (
          <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={cn('flex items-center gap-0.5 text-caption text-muted-foreground hover:text-foreground', FOCUS)}>
            {all ? 'Hide earlier updates' : `All updates${count ? ` · ${count}` : ''}`} <ChevronRight aria-hidden className={cn('size-3 transition-transform duration-(--duration-fast)', all && 'rotate-90')} />
          </button>
        )}
      </div>
      {isPending && <span className="h-3 w-2/3 animate-pulse rounded-sm bg-muted" aria-label="Loading the latest update" />}
      {isError && <span className="text-ui text-muted-foreground">Couldn’t load the latest update. <button type="button" onClick={() => { void refetch(); }} className="text-foreground underline underline-offset-2">Try again</button></span>}
      {!isPending && !isError && !update && <span className="text-ui text-muted-foreground">No update yet. An agent writes one as the mission’s status in the brain.</span>}
      {update && (
        <>
          <span className="text-body font-medium">{update.state}</span>
          {update.next && <span className="text-compact text-muted-foreground">Next: {update.next}</span>}
          <UpdateBy update={update} now={now} />
        </>
      )}
      {all && (
        <div className="mt-2 flex flex-col gap-2 border-t border-border pt-2">
          {earlier.isPending && <span className="text-ui text-muted-foreground">Loading earlier updates…</span>}
          {earlier.isError && <span className="text-ui text-muted-foreground">Couldn’t load the earlier updates.</span>}
          {earlier.data?.length === 0 && <span className="text-ui text-muted-foreground">No earlier updates.</span>}
          {earlier.data?.map((u) => (
            <div key={u.id} className="flex flex-col gap-0.5">
              <span className="text-compact">{u.state}</span>
              {u.next && <span className="text-ui text-muted-foreground">Next: {u.next}</span>}
              <UpdateBy update={u} now={now} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
