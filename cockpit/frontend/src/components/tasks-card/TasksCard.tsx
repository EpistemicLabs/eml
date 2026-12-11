// The tasks card next to the sidebar: for each project with a session open on this desk, the whole trees those sessions
// belong to (taskTree.ts), drawn like a Related block. A row's dot is its state, the number the pane it is open in; the
// active pane's row is marked. A click focuses the session's pane or opens it, and a task without a session here opens
// its panel: no click starts an agent. It is switched per desk (pane ⋯ menu, G then T) and always sits next to the
// sidebar, flat in the new look: a hairline beside the panes, the project heads as section bands (Dominik 2026-12-04).
import { useCallback, useMemo, useState } from 'react';

import { allSessionState, commandWord, MARK_WORD, sessionMark, waitsForCommand, workingWord, type AllSession } from '@/components/sidebar/allSessions';
import { useAllSessions } from '@/components/sidebar/useAllSessions';
import { projectsOfSpace, type ProjectsBySpace } from '@/hooks/useProjectsState';
import { closedAsTask, useClosedTasks, useTaskBoard } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { Empty, FOCUS, Switch, Tree, TreeItem } from '@/shared/view/ui';
import { CloseTool } from '@/components/ui/pane-tools';
import { BAND } from '@/components/task-board/parts';
import { lineOf, TaskNodeContent } from '@/components/task-tree/TaskNodeContent';
import { DoneRow } from '@/components/task-tree/DoneRow';
import { Search } from 'lucide-react';
import { openTaskSearch, tellOnDesk } from '@/components/search/openTask';
import { MOD } from '@/components/top-bar/shortcuts';
import { openSessionInSpace, useActiveDesk, useActivePane, type DeskState } from '@/stores/usePaneStore';
import { paneSpaceKey, useSpaces } from '@/stores/useSpaceStore';
import { setTasksCardShown } from '@/stores/useTasksCardStore';
import { requestTaskPanel } from '@/stores/useTaskViewStore';
import { setTopView } from '@/stores/useTopViewStore';
import { useTurnStore } from '@/stores/useTurnStateStore';

import {
  moreOpenTasks, buildTaskTree, countTasks, deskTaskProjects, DONE_PAGE, isClosedTask, isDoneBranch, type ClosedTasks, type DeskSession, type NodeState, type ProjectName, type SessionLeaf, type TreeNode,
} from './taskTree';

const FOLDS_KEY = 'cockpit-tasks-card-folds';

function readFolds(deskId: string): string[] {
  try {
    const all = JSON.parse(localStorage.getItem(FOLDS_KEY) ?? '{}') as Record<string, string[]>;
    return Array.isArray(all[deskId]) ? all[deskId] : [];
  } catch {
    return [];
  }
}

function writeFolds(deskId: string, folds: string[]) {
  try {
    const all = JSON.parse(localStorage.getItem(FOLDS_KEY) ?? '{}') as Record<string, string[]>;
    localStorage.setItem(FOLDS_KEY, JSON.stringify({ ...all, [deskId]: folds }));
  } catch { /* storage blocked: folds last for this visit */ }
}

const SWITCHES_KEY = 'cockpit-tasks-card-switches';

/** The footer switches, kept per desk; both start off. */
interface Switches { showDone: boolean; allTasks: boolean }
const NO_SWITCHES: Switches = { showDone: false, allTasks: false };

function readSwitches(deskId: string): Switches {
  try {
    const all = JSON.parse(localStorage.getItem(SWITCHES_KEY) ?? '{}') as Record<string, Partial<Switches>>;
    const mine = all[deskId] ?? {};
    return { showDone: mine.showDone === true, allTasks: mine.allTasks === true };
  } catch {
    return NO_SWITCHES;
  }
}

function writeSwitches(deskId: string, switches: Switches) {
  try {
    const all = JSON.parse(localStorage.getItem(SWITCHES_KEY) ?? '{}') as Record<string, Switches>;
    localStorage.setItem(SWITCHES_KEY, JSON.stringify({ ...all, [deskId]: switches }));
  } catch { /* storage blocked: the switches last for this visit */ }
}

/** The number of the pane a session is open in. */
function PaneNumber({ n, current }: { n: number; current: boolean }) {
  return (
    <span aria-hidden className={cn('block min-w-4 rounded-md border px-1 text-center text-caption tabular-nums', current ? 'border-foreground bg-foreground text-background' : 'border-border-strong text-foreground')}>{n}</span>
  );
}

/** The card of the desk shown; none while the space shown has no desk. */
export function TasksCard({ projects }: { projects: ProjectsBySpace }) {
  const desk = useActiveDesk();
  return desk ? <DeskTasksCard desk={desk} projects={projects} /> : null;
}

function DeskTasksCard({ desk, projects: bySpace }: { desk: DeskState; projects: ProjectsBySpace }) {
  const activePane = useActivePane();
  const spaces = useSpaces();
  const { data: board, isPending } = useTaskBoard();
  const { sessions } = useAllSessions(true);
  const { turns } = useTurnStore();
  const [switchState, setSwitchState] = useState<{ deskId: string; value: Switches }>(() => ({ deskId: desk.id, value: readSwitches(desk.id) }));
  const { showDone, allTasks } = switchState.deskId === desk.id ? switchState.value : readSwitches(desk.id);
  const setSwitch = useCallback((name: keyof Switches, on: boolean) => {
    const next = { showDone, allTasks, [name]: on };
    writeSwitches(desk.id, next);
    setSwitchState({ deskId: desk.id, value: next });
  }, [desk.id, showDone, allTasks]);
  const [folds, setFolds] = useState<{ deskId: string; keys: string[] }>(() => ({ deskId: desk.id, keys: readFolds(desk.id) }));
  const folded = folds.deskId === desk.id ? folds.keys : readFolds(desk.id);

  const toggleFold = useCallback((key: string) => {
    const next = folded.includes(key) ? folded.filter((k) => k !== key) : [...folded, key];
    writeFolds(desk.id, next);
    setFolds({ deskId: desk.id, keys: next });
  }, [desk.id, folded]);

  const projectNames = useMemo<ProjectName[]>(() => spaces.flatMap((space) =>
    projectsOfSpace(bySpace, paneSpaceKey(space)).map((p) => ({ spaceId: space.id, projectId: p.projectId, brainProjectId: p.brainProjectId ?? null, name: p.displayName }))), [bySpace, spaces]);

  const deskSessions = useMemo<DeskSession[]>(() => desk.panes.flatMap((p) =>
    p.sessionId && p.paneView === 'chat' ? [{ sessionId: p.sessionId, paneId: p.id }] : []), [desk.panes]);

  // Show done: how many pages of closed work each section shows ("Show older" adds one); for this visit only.
  const [older, setOlder] = useState<Record<string, number>>({});
  const doneLimit = useCallback((sectionKey: string) => DONE_PAGE * (1 + (older[sectionKey] ?? 0)), [older]);
  const closedProjects = useMemo(() => (showDone
    ? deskTaskProjects({ board: board ?? null, sessions: sessions ?? [], desk: deskSessions, projects: projectNames })
      .map((p) => ({ ...p, limit: doneLimit(`t:${p.spaceId}/${p.project}`) }))
    : []), [showDone, board, sessions, deskSessions, projectNames, doneLimit]);
  const closedPages = useClosedTasks(closedProjects, showDone);
  // useQueries answers a new array on every render: the tree is built again only when a page's data changed.
  const pagesAt = closedPages.map((p) => p.dataUpdatedAt).join();
  const closed = useMemo<ClosedTasks>(() => {
    const tasks: ClosedTasks['tasks'] = [];
    const more = new Set<string>();
    closedPages.forEach((page, i) => {
      const p = closedProjects[i];
      if (!page.data || !p) return;
      tasks.push(...page.data.tasks);
      if (page.data.more) more.add(`${p.spaceId}/${p.project}`);
    });
    return { tasks, more };
  }, [closedProjects, pagesAt]); // eslint-disable-line react-hooks/exhaustive-deps -- closedPages is read through pagesAt

  const stateOfSession = useCallback((s: AllSession): NodeState => {
    const turn = turns[s.id];
    if (allSessionState(s, turn) === 'working') return { icon: 'working', hue: 'agent', hollow: false, label: workingWord(turn) };
    // Its turn is over while a command it started runs: still working.
    if (waitsForCommand(s, turn)) return { icon: 'working', hue: 'agent', hollow: false, label: commandWord(turn) };
    const mark = sessionMark(s, turn);
    if (mark === 'failed') return { icon: 'stopped', hue: 'stopped', hollow: false, label: MARK_WORD[mark] };
    // A question, a wait, a result to check: all the person's turn, so all green.
    if (mark) return { icon: 'you', hue: 'you', hollow: false, label: MARK_WORD[mark] };
    return { icon: 'quiet', hue: 'waiting', hollow: true, label: 'Idle' };
  }, [turns]);

  const sections = useMemo(() => buildTaskTree({
    board: board ?? null,
    sessions: sessions ?? [],
    desk: deskSessions,
    projects: projectNames,
    activeSessionId: activePane?.sessionId ?? null,
    showDone,
    closed,
    doneLimit,
    allTasks,
    stateOfSession,
    ...(board ? { viewer: board.viewer } : {}),
    // Said at the board's refresh: the tree is built again with each one.
    now: Date.now(),
  }), [board, sessions, deskSessions, projectNames, activePane?.sessionId, showDone, closed, doneLimit, allTasks, stateOfSession]);

  const spaceKeyOf = (spaceId: string) => {
    const space = spaces.find((s) => s.id === spaceId);
    return space ? paneSpaceKey(space) : null;
  };
  const openSession = (leaf: SessionLeaf) => {
    openSessionInSpace(spaceKeyOf(leaf.spaceId), { surface: 'session', projectId: leaf.projectId, sessionId: leaf.id });
  };
  /** A closed task row: the task's panel on the Tasks screen, where Reopen is. */
  const openClosedTask = (node: TreeNode) => {
    const found = closedPages.flatMap((p) => p.data?.tasks ?? []).find((c) => c.id === node.id) ?? board?.closed?.find((c) => c.id === node.id);
    if (!found) { tellOnDesk(`${node.title} is closed and older than what the board holds: find it in Search (${MOD}K).`); return; }
    requestTaskPanel(found.id, closedAsTask(found));
    setTopView('tasks');
  };
  const selectNode = (node: TreeNode) => {
    if (isClosedTask(node)) { openClosedTask(node); return; }
    const leaf = node.sessions.find((s) => s.current) ?? node.sessions.find((s) => s.open) ?? node.sessions[0];
    // An open task's session that was put away does not come back by a click on the task.
    if (leaf && (leaf.open || !leaf.archived || node.kind === 'session')) { openSession(leaf); return; }
    // No session here, perhaps one in another member's cockpit: the task's panel, where it can be started.
    requestTaskPanel(node.id);
    setTopView('tasks');
  };

  const paneNumbers = new Map(desk.panes.flatMap((p, i) => (p.sessionId && p.paneView === 'chat' ? [[p.sessionId, i + 1] as const] : [])));
  const paneOf = (leaf: SessionLeaf) => paneNumbers.get(leaf.id);
  const sessionWords = (leaf: SessionLeaf) => (leaf.open ? `session open on this desk in pane ${paneOf(leaf)}` : 'session');

  /** A task's sessions that are rows of their own: several at once, or a closed task's, whose row opens its panel. */
  const leavesOf = (node: TreeNode): SessionLeaf[] => {
    const open = node.sessions.filter((s) => s.open);
    if (isClosedTask(node)) return showDone || allTasks ? node.sessions : open;
    if (allTasks) return node.sessions.length > 1 ? node.sessions : [];
    return open.length > 1 ? open : [];
  };

  const renderNode = (node: TreeNode) => {
    const leaves = leavesOf(node);
    const isFolded = folded.includes(node.key);
    const shown = leaves.length && !isFolded ? undefined : node.sessions.find((s) => s.current) ?? node.sessions.find((s) => s.open);
    const session = shown ?? (leaves.length ? undefined : node.sessions.find((s) => !s.archived));
    const pane = shown && paneOf(shown);
    const done = node.children.filter(isDoneBranch);
    const doneKey = `${node.key}:done`;
    const unfolded = folded.includes(doneKey);
    const words = [node.state.label, ...(node.chips ?? []).map((c) => c.words), node.otherProject ? `in ${node.otherProject}` : ''].filter(Boolean);
    const hasChildren = leaves.length > 0 || node.children.length > 0;
    return (
      <TreeItem
        key={node.key}
        line={lineOf(node.rel)}
        label={[node.title, ...words, session ? sessionWords(session) : ''].filter(Boolean).join(', ')}
        selected={Boolean(shown?.current)}
        expanded={hasChildren ? !isFolded : undefined}
        quietToggle
        onToggle={() => toggleFold(node.key)}
        onSelect={() => selectNode(node)}
        content={(
          <span title={[node.title, ...words].join(' · ')} className="flex min-w-0 flex-1">
            <TaskNodeContent state={node.state} title={node.title} muted={isClosedTask(node)} aside={pane && <PaneNumber n={pane} current={Boolean(shown?.current)} />} />
          </span>
        )}
      >
        {leaves.map((leaf) => {
          const n = paneOf(leaf);
          return (
            <TreeItem
              key={`${node.key}:${leaf.id}`}
              line="solid"
              label={`${leaf.title}, ${sessionWords(leaf)}`}
              selected={leaf.current}
              onSelect={() => openSession(leaf)}
              content={<><span title={leaf.title} className="min-w-0 flex-1 truncate text-muted-foreground">{leaf.title}</span>{n && <PaneNumber n={n} current={leaf.current} />}</>}
            />
          );
        })}
        {node.children.filter((c) => !done.includes(c)).map(renderNode)}
        {done.length > 0 && <DoneRow key={doneKey} branches={done} open={unfolded} onToggle={() => toggleFold(doneKey)} />}
        {unfolded && done.map(renderNode)}
      </TreeItem>
    );
  };

  return (
    <aside aria-label={`Tasks on ${desk.name}`} className="flex h-full w-(--size-tasks-card) flex-col overflow-hidden border-r border-border bg-card">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-2 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-foreground">Tasks · {desk.name}</h2>
        <CloseTool label="Hide the tasks card (G then T)" onClick={() => setTasksCardShown(desk.id, false)} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-2">
        {/* Until the board is in, a session with a task would show as a bare session and then jump. */}
        {isPending && <Empty>Loading tasks…</Empty>}
        {!isPending && sections.length === 0 && <Empty>No sessions on this desk yet.</Empty>}
        {!isPending && sections.map((section) => {
          const count = countTasks(section.nodes);
          return (
          <section key={section.key} aria-label={section.title} className="flex flex-col gap-1 first:-mt-px">
            <div className={cn(BAND, 'h-7.5 justify-between px-3')}>
              <h3 className="m-0 min-w-0 truncate text-ui font-semibold">{section.title}</h3>
              {count.total > 1 && <span className="shrink-0 text-caption text-muted-foreground tabular-nums">{count.done} of {count.total} done</span>}
            </div>
            <div className="px-2"><Tree label={section.title}>{section.nodes.map(renderNode)}</Tree></div>
            {(() => {
              const more = moreOpenTasks(section, board?.tasks ?? []);
              return more > 0 && section.project ? (
                <button type="button" onClick={() => openTaskSearch(section.project!.id ? { spaceId: section.project!.spaceId, id: section.project!.id } : null)} className={cn('min-h-(--target-min) self-start rounded-md px-2 text-caption text-muted-foreground hover:text-foreground', FOCUS)}>
                  {more} more open task{more === 1 ? '' : 's'} in {section.title}
                </button>
              ) : null;
            })()}
            {showDone && section.doneMore && (
              <button type="button" onClick={() => setOlder((prev) => ({ ...prev, [section.key]: (prev[section.key] ?? 0) + 1 }))} className={cn('min-h-(--target-min) self-start rounded-md px-2 text-caption text-muted-foreground hover:text-foreground', FOCUS)}>
                Show older in {section.title}
              </button>
            )}
          </section>
          );
        })}
        {!isPending && (
          <button type="button" onClick={() => openTaskSearch()} className={cn('mx-2 flex min-h-(--target-comfortable) items-center gap-2 rounded-lg border border-dashed border-border px-2 text-ui text-muted-foreground hover:text-foreground', FOCUS)}>
            <Search aria-hidden className="size-3.5" />
            <span className="flex-1 text-left">Open task…</span>
            <kbd className="font-code text-caption">{MOD}K</kbd>
          </button>
        )}
      </div>
      <div className="flex flex-col gap-1 border-t border-border px-3 py-2">
        <label className="flex min-h-(--target-min) items-center justify-between gap-2 text-ui text-foreground">
          Show done
          <Switch checked={showDone} onChange={(on) => setSwitch('showDone', on)} ariaLabel="Show done" />
        </label>
        <label className="flex min-h-(--target-min) items-center justify-between gap-2 text-ui text-foreground">
          All tasks
          <Switch checked={allTasks} onChange={(on) => setSwitch('allTasks', on)} ariaLabel="All tasks" />
        </label>
      </div>
    </aside>
  );
}
