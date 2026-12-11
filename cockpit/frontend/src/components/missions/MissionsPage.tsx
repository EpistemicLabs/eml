// Missions: is each mission getting there? One row per mission with its KPI and latest update, its sub-missions
// indented under it. A row opens the mission: KPI, latest update, sub-missions, its tasks by state and a journal.
// A mission is a brain project of any space, called a mission in the UI only.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Plus } from 'lucide-react';

import { openAddProject } from '@/components/projects/useProjectActions';

import { QUIET, SpaceFilter } from '@/components/task-board/FilterBar';
import { countsOf, type Mission, missionActivity, missionKey, missionTree, tasksIn, useMissions, withSubMissions } from '@/lib/missions';
import { resolveFilter, useTaskBoard } from '@/lib/task-board';
import { Empty, PageHeader } from '@/shared/view/ui';
import { useSpaces } from '@/stores/useSpaceStore';
import { setTaskFilter, useTaskFilter } from '@/stores/useTaskFilterStore';

import { MissionDetail } from './MissionDetail';
import { type MissionRowData, MissionsTable } from './MissionsTable';

// The open mission, kept while the page is left and shown again, as the Tasks page keeps its open task.
let openKey: string | null = null;
const listeners = new Set<() => void>();
export function openMission(key: string | null): void {
  openKey = key;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const useOpenMission = () => useSyncExternalStore(subscribe, () => openKey);

const NOW_TICK_MS = 60_000;

export function MissionsPage() {
  const { data: board, isError: boardFailed, refetch } = useTaskBoard();
  const { missions, failed, loading } = useMissions(board?.spaces);
  const raw = useTaskFilter();
  const filter = board ? resolveFilter(raw, board.spaces) : raw;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), NOW_TICK_MS); return () => window.clearInterval(t); }, []);
  useEffect(() => { if (board) setNow(Date.now()); }, [board]);
  const current = useOpenMission();
  const spaces = useSpaces();

  // Every mission with its place in the tree, and its tasks' counts: a sub-mission's tasks count into its parent.
  const rows = useMemo<MissionRowData[]>(() => {
    if (!board) return [];
    const inSpace = missions.filter((m) => !filter.spaceId || m.spaceId === filter.spaceId);
    // The tree first, to know each mission's sub-missions; then the order by the same last activity the Updated
    // column shows (its own tasks and its sub-missions').
    const shape = missionTree(inSpace, () => 0);
    const facts = new Map(shape.map((node) => {
      const tasks = tasksIn(board, withSubMissions(node.key, shape));
      return [node.key, { counts: countsOf(tasks, board.viewer, now), activity: missionActivity(node.mission, tasks) }];
    }));
    return missionTree(inSpace, (k) => facts.get(k)?.activity ?? 0).map((node) => ({ node, ...facts.get(node.key)! }));
  }, [board, missions, filter.spaceId, now]);

  const open = current ? rows.find((r) => r.node.key === current) : undefined;
  // A mission that left (archived, its space gone or filtered out) closes: the overview shows again.
  useEffect(() => { if (current && !loading && board && !open) openMission(null); }, [current, loading, board, open]);

  if (board && open) {
    return <MissionDetail board={board} now={now} row={open} rows={rows} onBack={() => openMission(null)} onOpenMission={(m: Mission) => openMission(missionKey(m))} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <PageHeader title="Missions">
        <span className="flex-1" />
        {board && <SpaceFilter spaceId={filter.spaceId} spaces={board.spaces} onChange={(spaceId) => setTaskFilter({ spaceId })} />}
        {/* The dialog preselects the space the page shows; with all spaces shown, the active one. It shows the space and lets the user change it. */}
        <button type="button" className={QUIET} onClick={() => openAddProject({ space: filter.spaceId ?? undefined, mission: true })}>
          <Plus aria-hidden className="size-3.5" />New mission
        </button>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {boardFailed && !board && (
          <p role="alert" className="m-0 px-5 py-4 text-body text-muted-foreground">
            The missions couldn’t load: the cockpit didn’t answer. <button type="button" onClick={() => { void refetch(); }} className="text-foreground underline underline-offset-2">Try again</button>
          </p>
        )}
        {failed.map((f) => (
          <p key={f.spaceId} role="alert" className="m-0 border-b border-border px-5 py-2.5 text-ui text-muted-foreground">
            The missions of {f.name} couldn’t load. <button type="button" onClick={f.retry} className="text-foreground underline underline-offset-2">Try again</button>
          </p>
        ))}
        {!boardFailed && loading && <div className="px-5 py-4"><Empty>Loading missions…</Empty></div>}
        {board && !loading && rows.length === 0 && failed.length === 0 && (
          <div className="px-5 py-4">
            <Empty>No missions {filter.spaceId ? 'in this space ' : ''}yet. Create one with + New mission; its tasks and updates show here.</Empty>
          </div>
        )}
        {rows.length > 0 && <MissionsTable rows={rows} now={now} onOpen={openMission} showSpace={!filter.spaceId && (board?.spaces.length ?? 0) > 1}
          showOwner={rows.some((r) => spaces.some((s) => s.id === r.node.mission.spaceId && s.shared))} />}
      </div>
    </div>
  );
}
