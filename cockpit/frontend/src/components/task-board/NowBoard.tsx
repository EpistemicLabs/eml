// Mine and Team (decisions bc4bd937, 6430c890, 48f64fbb): the tab's tasks by state, as a board of columns
// (Waiting · Running · Scheduled · Open · Parked; Open's Backlog folded at its end) or as a list grouped the same
// way, one line per task. Done slides in as a panel from the right (decision 7a67113b). The window's left column, once a task is open, is the same list made compact.
import { type ReactNode, useEffect, useMemo } from 'react';

import { StateIcon } from '@/components/task-tree/StateIcon';
import { switchTasksKeepingOpen } from '@/components/top-bar/taskPages';
import { missionBoard } from '@/lib/missions';
import { projectNameOf } from '@/lib/open-task';
import { agentsOf, type Board, type BoardCol, type BoardColumn, BOARD_COLUMNS, boardColumns, boardTime, type BoardTask, cardStatus, COLUMN_META, doneOf, parkedUntil, cardWaiting, readableTimes, resolveFilter, routineRows, stuckHelp, stuckNote, type TaskFilter, type TasksTab, taskName, workerOf } from '@/lib/task-board';
import { cn } from '@/lib/utils';
import { Button, Empty, FOCUS } from '@/shared/view/ui';
import { Sheet } from '@/shared/view/ui/Sheet';
import { setDonePanel, setFold, useTaskBoardPage } from '@/stores/useTaskBoardPageStore';
import { useTaskFilter } from '@/stores/useTaskFilterStore';
import { setTaskOrigin, useTaskOrigin } from '@/stores/useTaskViewStore';

import { BacklogFold, Bang, BoardTimeLabel, boardIconOf, ColumnHead, Mission, SectionBand, WorkerChip } from './parts';
import { TasksTabs } from './TasksPageHeader';

/** Open's Backlog fold: folded at first, its state kept while the page lives (as the Inbox's folds). */
function useBacklogFold(): [boolean, () => void] {
  const open = useTaskBoardPage().folds.backlog;
  return [open, () => setFold('backlog', !open)];
}

const tipOf = (key: BoardColumn) => BOARD_COLUMNS.find((c) => c.key === key)!.tip;

interface Shared { board: Board; now: number; tab: Exclude<TasksTab, 'routines'>; agents: ReadonlySet<string>; onOpen: (task: BoardTask) => void; onStart?: (task: BoardTask) => void; movedId: string | null }

/** What one card or row shows, worked out once. */
function cardFacts(task: BoardTask, column: BoardColumn, { board, now, agents }: Shared) {
  return {
    wait: (() => { const w = column === 'waiting' ? cardWaiting(task, board.viewer, now) : null; return w && { ...w, text: readableTimes(w.text, now) }; })(),
    status: cardStatus(task, column, now),
    note: stuckNote(task),
    noteHelp: stuckHelp(task),
    worker: workerOf(task, board.viewer, agents),
    mission: projectNameOf(board, task),
    time: boardTime(task, column, now, parkedUntil(task, board.snoozed)),
  };
}

/**
 * `filter`: the picks to use instead of the Tasks page's own (the Missions page shows one mission's tasks with no
 * people or space filter, and its own board or list).
 */
export function NowBoard({ board, now, tab, onOpen, onStart, movedId, compact = false, filter: own }: { board: Board; now: number; tab: Exclude<TasksTab, 'routines'>; onOpen: (task: BoardTask) => void; onStart?: (task: BoardTask) => void; movedId: string | null; compact?: boolean; filter?: TaskFilter }) {
  const stored = resolveFilter(useTaskFilter(), board.spaces);
  const filter = own ?? stored;
  const cols = useMemo(() => boardColumns(board, filter, tab, now), [board, filter, tab, now]);
  const agents = useMemo(() => agentsOf(board), [board]);
  const shared: Shared = { board, now, tab, agents, onOpen, onStart, movedId };
  const [backlogOpen, toggleBacklog] = useBacklogFold();
  if (filter.layout === 'list' && !compact) return <TaskList cols={cols} shared={shared} backlogOpen={backlogOpen} onToggleBacklog={toggleBacklog} />;
  return (
    // On a phone the columns stack: one column per screen width, no sideways scrolling.
    <div className="flex min-h-0 flex-1 overflow-x-auto max-md:flex-col max-md:gap-6 max-md:overflow-x-visible">
      {cols.map((col) => (
        <section key={col.key} aria-label={BOARD_COLUMNS.find((c) => c.key === col.key)!.name}
          // Every column has the same width, empty or not: the board stays calm.
          className="flex min-w-(--container-board-col) flex-1 basis-0 flex-col gap-2 border-r border-border px-2.5 py-3 last:border-r-0 max-md:min-w-0 max-md:border-r-0 max-md:px-0 md:min-h-0">
          <ColumnHead column={col.key} count={col.tasks.length} tip={tipOf(col.key)} className="h-7 shrink-0 px-1" />
          {col.tasks.length === 0 && col.backlog.length === 0 && <Empty>{col.key === 'running' ? 'No agent is working right now.' : 'Empty.'}</Empty>}
          {/* The cards keep their height; the column scrolls. */}
          <div className="flex flex-col gap-2 md:min-h-0 md:overflow-y-auto">
            {col.tasks.map((t) => <Card key={`${t.spaceId}/${t.id}`} task={t} column={col.key} shared={shared} />)}
            {col.backlog.length > 0 && <BacklogFold count={col.backlog.length} open={backlogOpen} onToggle={toggleBacklog} className="mt-1 min-h-(--target-min) px-1" />}
            {backlogOpen && col.backlog.map((t) => <Card key={`${t.spaceId}/${t.id}`} task={t} column={col.key} shared={shared} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

/**
 * The green edge of a card that waits on the viewer: in Team only, where it picks the viewer's own out of
 * everyone's; Mine is all the viewer's anyway (decision 7a67113b).
 */
const YouEdge = () => <span aria-hidden data-you-edge className="absolute inset-y-0 left-0 w-0.75 bg-status-you" />;

/**
 * A card (decisions ac617fee, 71f71ed6, 4da160c0): the name on up to two lines, Waiting line, mission · who · time, red "!".
 * No status line. An autonomous task nothing starts carries Start below (decision C2 of the task-system review): it opens
 * the start window, where the viewer starts it now or sets a time.
 */
function Card({ task, column, shared }: { task: BoardTask; column: BoardColumn; shared: Shared }) {
  const { wait, note, noteHelp, worker, mission, time } = cardFacts(task, column, shared);
  const start = task.place === 'not_running' && shared.onStart ? shared.onStart : null;
  return (
    <div className={cn('relative flex w-full shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-card hover:border-border-strong', shared.movedId === task.id && 'animate-arrive')}>
      {wait?.you && shared.tab === 'team' && <YouEdge />}
      <button type="button" data-task={task.id} onClick={() => shared.onOpen(task)}
        className={cn('flex w-full flex-col gap-1.25 rounded-lg px-2.5 py-2.25 text-left', FOCUS)}>
        {/* The name on up to two lines; no status line on a card (Dominik 2026-12-03): the list rows keep theirs. */}
        <span className={cn('line-clamp-2 break-words text-body font-medium', column === 'done' && 'text-muted-foreground')}>{taskName(task)}</span>
        {wait && <span className={cn('truncate text-ui font-medium', wait.you ? 'text-you-ink' : 'text-muted-foreground')}>{wait.text}</span>}
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 border-t border-border pt-1.5">
          {/* The mission left, who works on it in the middle, the time right. Only the mission gives way: the chip and
              the time always show in full, and the chip stays centred while there is room. */}
          <span className="flex min-w-0 flex-1 basis-0"><Mission name={mission} /></span>
          {worker && <WorkerChip worker={worker} />}
          <span className="flex min-w-max flex-1 basis-0 justify-end"><BoardTimeLabel time={time} /></span>
        </span>
        {note && <span title={noteHelp ?? undefined} className="flex items-center gap-1.5 border-t border-dashed border-border pt-1.25 text-caption text-muted-foreground"><Bang />{note}</span>}
      </button>
      {start && (
        <span className="mx-2.5 flex items-center gap-2 border-t border-dashed border-border pt-1.25 pb-2 text-caption text-muted-foreground">
          <span className="min-w-0 flex-1 truncate" title={COLUMN_META.not_running.rule}>{COLUMN_META.not_running.name}</span>
          <Button size="sm" variant="outline" onClick={() => start(task)}>Start</Button>
        </span>
      )}
    </div>
  );
}

/** The list (decision 48f64fbb): a maximum width, a section per state, every row on one line. */
function TaskList({ cols, shared, backlogOpen, onToggleBacklog }: { cols: BoardCol[]; shared: Shared; backlogOpen: boolean; onToggleBacklog: () => void }) {
  const shown = cols.filter((c) => c.tasks.length > 0 || c.backlog.length > 0);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="w-full max-w-(--container-tasks-list) py-2">
        {shown.length === 0 && <div className="px-5 py-4"><Empty>Nothing here.</Empty></div>}
        {shown.map((col) => (
          <section key={col.key} aria-label={BOARD_COLUMNS.find((c) => c.key === col.key)!.name}>
            <SectionBand column={col.key} count={col.tasks.length} tip={tipOf(col.key)} className="mt-3 h-8 px-5" />
            {col.tasks.map((t) => <Row key={`${t.spaceId}/${t.id}`} task={t} column={col.key} shared={shared} />)}
            {col.backlog.length > 0 && <BacklogFold count={col.backlog.length} open={backlogOpen} onToggle={onToggleBacklog} className="h-9 border-b border-border px-5" />}
            {backlogOpen && col.backlog.map((t) => <Row key={`${t.spaceId}/${t.id}`} task={t} column={col.key} shared={shared} />)}
          </section>
        ))}
      </div>
    </div>
  );
}

/** A list row (decision 6112ec0e): the state icon before the name, no green edge; the red "!" became the red icon. */
function Row({ task, column, shared }: { task: BoardTask; column: BoardColumn; shared: Shared }) {
  const { wait, status, note, noteHelp, worker, mission, time } = cardFacts(task, column, shared);
  return (
    <button type="button" data-task={task.id} onClick={() => shared.onOpen(task)}
      className={cn('relative grid h-9 w-full grid-cols-(--grid-tasks-row) items-center gap-4 border-b border-border px-5 text-left hover:bg-(--color-v2-hover)', FOCUS)}>
      <span className="flex min-w-0 items-center gap-2">
        <StateIcon kind={boardIconOf(task, shared.board.viewer)} label />
        <span className={cn('truncate text-body font-medium', column === 'done' && 'text-muted-foreground')}>{taskName(task)}</span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-ui text-muted-foreground">
        {wait && <><span className={cn('shrink-0 font-medium', wait.you ? 'text-you-ink' : 'text-muted-foreground')}>{wait.text}</span>{(note || status) && <span aria-hidden>·</span>}</>}
        {note && <><span title={noteHelp ?? undefined} className="shrink-0">{note}</span>{status && <span aria-hidden>·</span>}</>}
        {status && <span className="min-w-0 truncate">{status}</span>}
      </span>
      <Mission name={mission} />
      <span className="flex">{worker && <WorkerChip worker={worker} />}</span>
      <BoardTimeLabel time={time} className="justify-end" />
    </button>
  );
}

/**
 * The window's left column (decision bc4bd937, mockup TasksOpenModern): the tab's list in compact rows under the grey
 * state bands, the open task picked. Its head is the page header's: "‹" back to the tab, "Tasks" and the tabs
 * Mine · Team · Routines, which switch the list and keep the task open.
 * Opened from a mission, it lists that mission's tasks as the Missions page does (everyone's, no people or space
 * filter, sub-missions included), names the mission and has no tabs (Dominik 2026-12-11).
 */
export function TaskWindowList({ board: all, now, tab: ownTab, current, onOpen, onBack }: { board: Board; now: number; tab: TasksTab; current: BoardTask | undefined; onOpen: (task: BoardTask) => void; onBack: () => void }) {
  // Opened from a mission: "‹" goes back to it, and the head names it. The way back ends when the window closes.
  const origin = useTaskOrigin();
  useEffect(() => () => setTaskOrigin(null), []);
  const stored = resolveFilter(useTaskFilter(), all.spaces);
  const board = useMemo(() => (origin ? missionBoard(all, origin.keys) : all), [all, origin]);
  const filter = useMemo<TaskFilter>(() => (origin ? { spaceId: null, people: null, layout: stored.layout } : stored), [origin, stored]);
  const tab: TasksTab = origin ? 'team' : ownTab;
  const cols = useMemo(() => (tab === 'routines' ? [] : boardColumns(board, filter, tab, now)), [board, filter, tab, now]);
  const routines = useMemo(() => (tab === 'routines' ? routineRows(board, filter, now) : []), [board, filter, tab, now]);
  const name = tab === 'mine' ? 'Mine' : tab === 'team' ? 'Team' : 'Routines';
  const back = origin ? () => { onBack(); origin.back(); } : onBack;
  const backTo = origin ? origin.name : name;
  const isCurrent = (t: BoardTask) => current?.id === t.id && current.spaceId === t.spaceId;
  const [backlogOpen, toggleBacklog] = useBacklogFold();
  // A compact row (mockup TasksOpenModern): 28px, the name cut off, a short label on the right. No glyph before the name:
  // the state's glyph sits only on the grey section band (decision 53cf67c8, Dominik 2026-12-03).
  const row = (t: BoardTask, meta: ReactNode) => (
    <button key={`${t.spaceId}/${t.id}`} type="button" data-task={t.id} aria-current={isCurrent(t) || undefined} onClick={() => onOpen(t)}
      className={cn('relative flex h-7 w-full items-center gap-2 px-3 text-left text-compact hover:bg-(--color-v2-hover) aria-[current=true]:bg-(--color-v2-selected) aria-[current=true]:font-medium', FOCUS)}>
      {isCurrent(t) && <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-foreground" />}
      <span className="min-w-0 flex-1 truncate">{taskName(t)}</span>
      {meta}
    </button>
  );
  const listRow = (t: BoardTask, column: BoardColumn) => {
    const wait = column === 'waiting' ? cardWaiting(t, board.viewer, now) : null;
    const note = stuckNote(t);
    const noteHelp = stuckHelp(t);
    // The section already says Waiting: the row names what is to do (Dominik 2026-12-04).
    return row(t, wait?.you ? <span className="shrink-0 text-caption font-medium text-you-ink">{wait.text}</span>
      : note ? <span title={noteHelp ? `${note}: ${noteHelp}` : note} className="shrink-0 text-caption"><Bang /></span>
        : <BoardTimeLabel time={boardTime(t, column, now, parkedUntil(t, board.snoozed))} />);
  };
  return (
    <section aria-label={origin ? origin.name : name} className="flex min-h-0 w-(--container-window-list) shrink-0 flex-col border-r border-border bg-card">
      {/* The head is the Tasks page header's, with "‹" before "Tasks" back to the overview. Its tabs switch the
          list and keep the task open; only "‹" goes back (Dominik 2026-12-03). */}
      <div className="flex h-11 shrink-0 items-center gap-4 border-b border-border px-5">
        <span className="flex items-center gap-1.5">
          <button type="button" aria-label={`Back to ${backTo}`} title={`Back to ${backTo}`} onClick={back}
            className={cn('-ml-1.5 grid h-5.5 w-4.5 place-items-center rounded-md text-heading text-muted-foreground hover:bg-(--color-v2-hover) hover:text-foreground', FOCUS)}>‹</button>
          <h1 className="m-0 truncate text-heading font-semibold text-foreground">{origin ? origin.name : 'Tasks'}</h1>
        </span>
        {!origin && <TasksTabs view={tab} onPick={switchTasksKeepingOpen} />}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {tab === 'routines'
          ? routines.map((r) => row(r.task, <span className="shrink-0 text-caption tabular-nums text-muted-foreground">{r.next}</span>))
          : cols.filter((c) => c.tasks.length > 0 || c.backlog.length > 0).map((col) => (
            <div key={col.key}>
              <SectionBand column={col.key} count={col.tasks.length} tip={tipOf(col.key)} className="mt-3 h-7 px-3" />
              {col.tasks.map((t) => listRow(t, col.key))}
              {col.backlog.length > 0 && <BacklogFold count={col.backlog.length} open={backlogOpen} onToggle={toggleBacklog} className="h-7.5 px-3" />}
              {/* The open task shows even while its Backlog is folded. */}
              {col.backlog.filter((t) => backlogOpen || isCurrent(t)).map((t) => listRow(t, col.key))}
            </div>
          ))}
      </div>
    </section>
  );
}

const DONE_TITLE_ID = 'done-panel-title';

/**
 * Done (decision 7a67113b): no column, a panel that slides in from the right over Mine or Team with the tab's tasks
 * done in the last 7 days, as cards, newest first. Escape, × or a click beside it closes it; a card opens its task.
 */
export function DonePanel({ board, now, tab, onOpen, open: ownOpen, onClose, filter: ownFilter }: { board: Board; now: number; tab: TasksTab; onOpen: (task: BoardTask) => void; open?: boolean; onClose?: () => void; filter?: TaskFilter }) {
  // The Missions page passes its own open state, close and picks; the Tasks page uses the shared ones.
  const { done: storedOpen } = useTaskBoardPage();
  const storedFilter = resolveFilter(useTaskFilter(), board.spaces);
  const open = ownOpen ?? storedOpen;
  const filter = ownFilter ?? storedFilter;
  const close = onClose ?? (() => setDonePanel(false));
  const shown = open && tab !== 'routines';
  const tasks = useMemo(() => (shown ? doneOf(board, filter, tab, now) : []), [shown, board, filter, tab, now]);
  const agents = useMemo(() => agentsOf(board), [board]);
  if (tab === 'routines') return null;
  const shared: Shared = { board, now, tab, agents, movedId: null, onOpen: (t) => { close(); onOpen(t); } };
  return (
    <Sheet open={shown} onClose={close} labelledBy={DONE_TITLE_ID} className="max-w-(--container-done-panel) gap-0 p-0">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <ColumnHead column="done" count={tasks.length} tip={tipOf('done')} className="flex-1" />
        <span id={DONE_TITLE_ID} className="sr-only">Done in the last 7 days</span>
        <button type="button" aria-label="Close" title="Close (Esc)" onClick={close}
          className={cn('grid size-7 place-items-center rounded-md text-body text-muted-foreground hover:bg-(--color-v2-hover) hover:text-foreground', FOCUS)}>×</button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
        {tasks.length === 0 && <Empty>Nothing done in the last 7 days.</Empty>}
        {tasks.map((t) => <Card key={`${t.spaceId}/${t.id}`} task={t} column="done" shared={shared} />)}
      </div>
    </Sheet>
  );
}
