// The new Tasks page's model (slice 2, change list slice-2-change-list-vs-alpha): which of the six columns a task
// sits in, what its card says and who it shows, which tasks Mine, Team and the people filter keep, the Done column's
// last 7 days and the Routines table. Pure functions over today's board; the host is not changed (decision
// slice-2-build-choices), so what the board does not carry is left out, not guessed.
import { projectNameOf } from '@/lib/open-task';
import { agentName, type Board, type BoardTask, CLOSED_STATUSES, closedAsTask, earlierRunLine, GROUP_META, repeats, repeatsText, statusOrTurn, taskName, TURN_META, when } from '@/lib/task-board';

/** The board's six columns, in their order (decision tasks-six-columns-open-scheduled). */
export type V2Column = 'waiting' | 'running' | 'scheduled' | 'open' | 'parked' | 'done';
/**
 * Each column's name and the line under its heading, as alpha's Now explains its columns (Dominik 2026-12-02: "so
 * wie aktuell in alpha"); where a column takes in several of alpha's, its line says what they share.
 */
export const V2_COLUMNS: ReadonlyArray<{ key: V2Column; name: string; rule: string }> = [
  { key: 'waiting', name: 'Waiting', rule: 'Someone has the next move: you (answer an agent, look at a result, give your OK) or someone outside an agent checks back on.' },
  { key: 'running', name: 'Running', rule: `${TURN_META.agent_working.rule.replace(/\.$/, '')}, or a command it started still runs.` },
  { key: 'scheduled', name: 'Scheduled', rule: TURN_META.agent_scheduled.rule },
  { key: 'open', name: 'Open', rule: 'Nobody started it yet, or nobody works on it any more and no check is set. Write in its chat or hand it over.' },
  { key: 'parked', name: 'Parked', rule: TURN_META.parked.rule },
  { key: 'done', name: 'Done', rule: 'Reviewed by you, or closed in the last 7 days.' },
];

/** How far back the Done column goes (decision done-7-days-inbox-no-heading). */
export const DONE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Its session's turn is over while a command it started still runs. */
export const commandRunning = (task: Pick<BoardTask, 'commands'>): boolean => (task.commands?.length ?? 0) > 0;

/** Someone has the next move on it: a question, a go, a review, a step, an outside reply. */
function waits(task: BoardTask): boolean {
  if (task.turn === 'review') return true;
  if (task.turn === 'needs_you') return !task.place;
  return task.turn === 'waiting_on_others' && !!task.waitingOn;
}

/**
 * The column a task sits in; null: not on the board. A wait wins over a command still running; a routine shows
 * only in the Routines tab (decision slice-2-build-choices; when one needs the viewer, the Inbox has it).
 */
export function v2Column(task: BoardTask): V2Column | null {
  if (CLOSED_STATUSES.has(task.status)) return task.status === 'resolved' ? 'done' : null;
  if (task.turn === 'done') return 'done';
  if (repeats(task)) return null;
  if (waits(task)) return 'waiting';
  if (commandRunning(task) || task.turn === 'agent_working') return 'running';
  if (task.turn === 'agent_scheduled') return 'scheduled';
  if (task.turn === 'parked') return 'parked';
  return 'open';
}

/** The "Waiting · …" line: what the task waits for, and whether it waits on the viewer (orange). */
export interface WaitingText { text: string; you: boolean }

const KIND_WORDS: Record<string, string> = { question: 'question', review: 'review', do: 'your move', stopped: 'agent stopped' };

export function waitingText(task: BoardTask, viewer: string): WaitingText | null {
  if (v2Column(task) !== 'waiting') return null;
  const w = task.waitingOn;
  if (!w) return { text: task.turn === 'review' ? 'Waiting · review' : 'Waiting', you: task.turn === 'review' };
  // Someone outside has the move, and the viewer or the owner keeps an eye on it: its why names the outsider.
  if (w.kind === 'outside' && (w.who === viewer || w.who === task.owner)) return { text: w.why ? `Waiting · ${w.why.replace(/\.$/, '')}` : 'Waiting on someone outside', you: false };
  if (w.who === viewer) {
    if (w.kind === 'go') return { text: 'Waiting for your OK', you: true };
    const word = KIND_WORDS[w.kind ?? ''];
    return { text: word ? `Waiting · ${word}` : 'Waiting', you: true };
  }
  const who = w.who.replace(/^outside:/i, '');
  return { text: `Waiting on ${agentName(who)}${w.kind === 'review' ? ' · review' : ''}`, you: false };
}

/**
 * The red "!" note: a task stuck until someone acts (decision card-red-stuck-and-worker-name). Nobody on it,
 * delegated with nothing to start it, or an agent that stopped. The viewer's own task nobody started carries none.
 */
export function redNote(task: BoardTask): string | null {
  if (CLOSED_STATUSES.has(task.status) || task.turn === 'done') return null;
  if (task.group === 'failed') return GROUP_META.failed.name;
  if (task.coverage && !task.coverage.ok && task.coverage.group === 'idle') return 'Delegated, but nothing will start it';
  if (task.group === 'nobody') return 'Nobody on it';
  return null;
}

/**
 * The status line under the title: a command still running, a closed task's outcome, else the task's own status
 * line wherever it has one (decision tasks-card-fields-v2), else today's card line. A red note already says why a
 * task is stuck: then only a status line of its own shows.
 */
export function statusText(task: BoardTask, now: number): string | null {
  if (CLOSED_STATUSES.has(task.status)) return task.outcome ?? null;
  if (v2Column(task) === 'running' && commandRunning(task) && task.turn !== 'agent_working') return 'Command still running';
  if (task.statusLine?.now) return task.statusLine.now;
  if (redNote(task)) return null;
  return statusOrTurn(task, now) || null;
}

/** The open steps below a task, as the board knows them (it has no total yet). */
export function stepsText(task: Pick<BoardTask, 'steps'>): string | null {
  const n = task.steps?.open.length ?? 0;
  return n > 0 ? `${n} step${n === 1 ? '' : 's'} open` : null;
}

/** Who works on a task, as one chip. */
export interface Worker { handle: string; name: string; kind: 'person' | 'agent' }

/** Every agent the board knows, across its spaces. */
export const agentsOf = (board: Pick<Board, 'spaces'>): Set<string> => new Set(board.spaces.flatMap((s) => s.agents));

/**
 * The one chip for who works on it (decision tasks-card-fields-v2): another person wins over an agent; never the
 * viewer, so the viewer working with an agent shows the agent; nothing for the viewer's own work.
 */
export function workerOf(task: BoardTask, viewer: string, agents: ReadonlySet<string>): Worker | null {
  const running = task.runs?.find((r) => r.state === 'running') ?? task.runs?.[0];
  const person = [task.owner, running?.member].find((h) => h && h !== viewer && !agents.has(h));
  if (person) return { handle: person, name: agentName(person), kind: 'person' };
  const agent = task.delegate ?? running?.agent ?? undefined;
  if (agent && agent !== viewer) return { handle: agent, name: agentName(agent), kind: 'agent' };
  return null;
}

/** Mine: the viewer's tasks, those of their agents (owned by the viewer) and, as today's Me filter, those nobody owns. */
export const isMine = (task: Pick<BoardTask, 'owner'>, viewer: string): boolean => !task.owner || task.owner === viewer;

/** The people filter: null keeps everyone; else the task's owner, delegate or a running session's member or agent is picked. */
export function inPeople(task: BoardTask, people: ReadonlySet<string> | null): boolean {
  if (!people) return true;
  const who = [task.owner, task.delegate, ...(task.runs ?? []).flatMap((r) => [r.member, r.agent ?? undefined])];
  return who.some((h) => !!h && people.has(h));
}

/** A person or agent the people filter offers. */
export interface Person { handle: string; name: string; kind: 'person' | 'agent' }

/** Everyone the board names: owners and session members (people), the spaces' agents and delegates (agents); people first. */
export function peopleOf(board: Pick<Board, 'spaces' | 'tasks' | 'viewer'>): Person[] {
  const agents = agentsOf(board);
  const people = new Set<string>([board.viewer]);
  for (const t of board.tasks) {
    if (t.delegate) agents.add(t.delegate);
    for (const h of [t.owner, ...(t.runs ?? []).map((r) => r.member)]) if (h && !agents.has(h)) people.add(h);
  }
  const byName = (a: Person, b: Person) => a.name.localeCompare(b.name);
  return [
    ...[...people].filter((h) => !agents.has(h)).map((h): Person => ({ handle: h, name: h === board.viewer ? 'You' : agentName(h), kind: 'person' })).sort(byName),
    ...[...agents].map((h): Person => ({ handle: h, name: agentName(h), kind: 'agent' })).sort(byName),
  ];
}

/**
 * The Done column: done on the board, and closed as done in the last 7 days from the board's closed list (the
 * host keeps at most 50 per space there), newest first.
 */
export function doneLast7Days(board: Pick<Board, 'tasks' | 'closed'>, now: number): BoardTask[] {
  const seen = new Set<string>();
  const out: Array<{ task: BoardTask; at: string }> = [];
  for (const t of board.tasks) {
    if (t.turn !== 'done') continue;
    seen.add(`${t.spaceId}:${t.id}`);
    out.push({ task: t, at: t.closedAt ?? t.updatedAt ?? '' });
  }
  for (const c of board.closed ?? []) {
    if (c.status !== 'resolved' || !c.closedAt || seen.has(`${c.spaceId}:${c.id}`)) continue;
    if (now - Date.parse(c.closedAt) > DONE_DAYS * DAY_MS) continue;
    out.push({ task: closedAsTask(c), at: c.closedAt });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).map((x) => x.task);
}

/** The mission a task belongs to: in this stage its project's name (decision card-chip-says-mission). */
export const missionOf = (board: Pick<Board, 'projects'>, task: BoardTask): string => projectNameOf(board, task);

/** The name of a task's parent, when the board knows it (open, or a closed ancestor). */
export function parentName(task: BoardTask, board: Pick<Board, 'tasks' | 'lineage' | 'closed'>): string | null {
  if (!task.parentId) return null;
  const same = (t: { id: string; spaceId: string }) => t.id === task.parentId && t.spaceId === task.spaceId;
  const parent = board.tasks.find(same) ?? board.lineage?.find(same) ?? board.closed?.find(same);
  return parent ? taskName(parent) : null;
}

/** One row of the Routines table. */
export interface RoutineRow {
  task: BoardTask;
  /** When it runs next, in words; "Running" while a run is on. */
  next: string;
  /** Sorts by the next run; a routine without one goes last. */
  at: number;
  running: boolean;
  /** Its repeating times in words; empty when another member's cockpit fires it and the board does not spell it out. */
  rhythm: string;
  /** Its last run on this board: how it ended, and whether it failed (red "!"). */
  last: string;
  failed: boolean;
}

/** The routines (tasks with repeating times), sorted by their next run (decision routines-tab-flat-by-next-run). */
export function routineRows(tasks: BoardTask[], now: number): RoutineRow[] {
  return tasks.filter((t) => repeats(t)).map((task): RoutineRow => {
    const running = task.turn === 'agent_working';
    const paused = task.schedule?.paused === true;
    const at = task.nextRunAt ? Date.parse(task.nextRunAt) : Number.POSITIVE_INFINITY;
    const next = running ? 'Running' : paused ? 'Paused' : task.nextRunAt ? when(task.nextRunAt, now) : '';
    // As alpha's panel says them: the repeating times in words (with their time zone when it is not the viewer's),
    // nothing when another member's cockpit fires it; the last run as alpha's earlier-run line.
    const rhythm = repeatsText(task.schedule).replace(/^Repeats ?/, '');
    const run = task.earlierRuns?.[0];
    const failed = run?.endReason === 'failed' || run?.endReason === 'crashed';
    const last = run ? earlierRunLine(run, now) : '';
    return { task, next, at: running ? Number.NEGATIVE_INFINITY : at, running, rhythm, last, failed };
  }).sort((a, b) => a.at - b.at || taskName(a.task).localeCompare(taskName(b.task)));
}

/** What the page shows: Mine or Team, one space or all, the people picked on Team, the Done column or not. */
export interface V2TasksFilter {
  tab: 'mine' | 'team';
  spaceId: string | null;
  people: ReadonlySet<string> | null;
  showDone: boolean;
}

/** A task the filter keeps. */
export const keeps = (task: BoardTask, viewer: string, f: Pick<V2TasksFilter, 'tab' | 'spaceId' | 'people'>): boolean =>
  (!f.spaceId || task.spaceId === f.spaceId) && (f.tab === 'mine' ? isMine(task, viewer) : inPeople(task, f.people));

const latest = (t: BoardTask) => t.waitingOn?.since ?? t.updatedAt ?? '';

/** The columns with their tasks, newest first; Done (the last 7 days) only when it is shown. */
export function boardColumns(board: Board, now: number, f: V2TasksFilter): Array<{ key: V2Column; name: string; rule: string; tasks: BoardTask[] }> {
  const open = board.tasks.filter((t) => t.turn !== 'done' && keeps(t, board.viewer, f));
  const done = doneLast7Days(board, now).filter((t) => keeps(t, board.viewer, f));
  return V2_COLUMNS.filter((c) => c.key !== 'done' || f.showDone).map((c) => ({
    ...c,
    tasks: c.key === 'done' ? done : open.filter((t) => v2Column(t) === c.key).sort((a, b) => latest(b).localeCompare(latest(a))),
  }));
}
