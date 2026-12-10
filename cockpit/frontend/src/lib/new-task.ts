// The New task window (components/new-task/NewTaskWindow.tsx): one window creates a task and starts it, from every
// place that makes or starts one (note new-task-window-change-list, mockups row "New task v3.1"). This file holds
// what it opens with, which fields each mode shows, and the request it sends; the window holds the rest.
import type { SplitDraft } from '@/lib/split';
import { autonomyLabel } from '@/lib/autonomy';
import type { BoardTask, ModeInput } from '@/lib/task-board';

/**
 * The window's choice (the host's create modes): with_me is the task's mode with you, you work on it now in a session of
 * your own; alone is autonomous, the agent works on it on its own now or at a time; only creates it and nothing starts.
 */
export type NewTaskMode = 'with_me' | 'alone' | 'only';
export const MODES: ReadonlyArray<[NewTaskMode, string]> = [['with_me', 'With you'], ['alone', 'Autonomous'], ['only', 'Only create']];

export type Checkpoint = NonNullable<ModeInput['checkpoint']>;
/** The autonomy levels in their order, 1 to 3. */
export const CHECKPOINTS: ReadonlyArray<[Checkpoint, string]> = (['before', 'after', 'none'] as const).map((c) => [c, autonomyLabel(c)]);

/** When an autonomous agent starts: now, at one time, or on a rhythm. "Until the goal is reached" is the same as Now (section 0). */
export type When = 'now' | 'tomorrow' | 'monday' | 'pick' | 'weekdays' | 'mondays';
export const repeating = (when: When): boolean => when === 'weekdays' || when === 'mondays';

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Priority = typeof PRIORITIES[number];

export type Relation = 'sub' | 'spun';
export const RELATION_WORD: Record<Relation | 'unrelated', string> = { sub: 'a sub-task of', spun: 'spun off from', unrelated: 'unrelated to' };

/** What the window opens with. Every entry point fills only what it knows; the rest has its default. */
export interface NewTaskPrefill {
  text?: string;
  goal?: string;
  mode?: NewTaskMode;
  /** The space (its id) and the mission (its registry project id) it opens in. */
  spaceId?: string;
  projectId?: string;
  /** The task it belongs to; `fixed`: the entry decided it (Add step, Follow-up), so More does not offer to change it. */
  partOf?: { taskId: string; name: string; relation: Relation; fixed?: boolean };
  /** The brain entry it comes from (Review's "+ New task"): linked derived_from. */
  derivedFrom?: { id: string; name: string };
  /** The desk a With you session opens in; with paneId, the empty pane it opens in. */
  deskId?: string;
  paneId?: string;
  /** Start an existing task (Start, Autonomous…, add time, Advance task) instead of making one. */
  existing?: ExistingPrefill;
  /** Split a topic off a chat: the split's own route, pre-filled with the draft. */
  split?: SplitPrefill;
}

export interface ExistingPrefill {
  taskId: string;
  spaceId: string;
  /** Autonomous at a time: "add time" in the Schedule section opens with When on a time. */
  when?: 'now' | 'schedule';
  mode?: Exclude<NewTaskMode, 'only'>;
  /** Advance task: the task-run prompt; With you starts a session with it, Autonomous a run on the host with it. */
  advance?: { prompt: string; projectId: string; title: string; promptByUser: boolean; opId: string };
  /** The open question the agent asked: "Answer first" closes the window and goes to the reply box. */
  onAnswerFirst?: () => void;
  /** The task as the page already has it, for the first paint before the board is read. */
  task?: BoardTask;
}

export interface SplitPrefill {
  sessionId: string;
  /** The chat's project (registry id): the default when the draft names none. */
  projectId: string;
  /** The chat's name, for the line under the title. */
  chatName?: string;
  upTo?: string;
  offered?: SplitDraft;
  /** The chat's marks: called once the split went through. */
  onDone: (result: SplitDone) => void;
}

export interface SplitDone { opId: string; undoUntil: string; taskId?: string; sessionId?: string; routed?: boolean; title: string; parked: boolean }

/** Opens the New task window from anywhere (the Sidebar mounts it and listens). */
export const NEW_TASK_EVENT = 'cockpit-new-task';
export function openNewTask(prefill: NewTaskPrefill = {}): void {
  window.dispatchEvent(new CustomEvent<NewTaskPrefill>(NEW_TASK_EVENT, { detail: prefill }));
}

/** Which kind of window: a new task, an existing one to start, or a split. */
export type Kind = 'new' | 'existing' | 'split';
export const kindOf = (prefill: NewTaskPrefill): Kind => (prefill.existing ? 'existing' : prefill.split ? 'split' : 'new');

export const TITLES: Record<Kind, string> = { new: 'New task', existing: 'Start task', split: 'Split off as a task' };

/** The modes a window offers: an existing task is started, not made again. */
export const modesFor = (kind: Kind): ReadonlyArray<[NewTaskMode, string]> => (kind === 'existing' ? MODES.filter(([m]) => m !== 'only') : MODES);

/** The fields a mode shows (mockups NT31WithMe, NT31Alone, NT31Later, NT31Create, NT31Existing, NT31Split). */
export interface Fields {
  /** "with <agent>" */
  agent: boolean;
  /** With you: agent CLI and model (the agent picker). Autonomous: the agent CLI only ("Runs on"). */
  runsOn: 'model' | 'provider' | null;
  desk: boolean;
  when: boolean;
  checkpoint: boolean;
  /** Only once When repeats. */
  eachRun: boolean;
  /** Done when must be filled in before Start (Autonomous: the host refuses without a goal). */
  goalRequired: boolean;
}

export function fieldsFor(mode: NewTaskMode, when: When): Fields {
  return {
    agent: mode !== 'only',
    runsOn: mode === 'with_me' ? 'model' : mode === 'alone' ? 'provider' : null,
    desk: mode === 'with_me',
    when: mode === 'alone',
    checkpoint: mode === 'alone',
    eachRun: mode === 'alone' && repeating(when),
    goalRequired: mode === 'alone',
  };
}

/** The line under the mode switch: what happens when it is pressed. */
export function modeLine(mode: NewTaskMode, agent: string): string {
  if (mode === 'with_me') return `Opens the chat now; ${agent} works on it with you.`;
  if (mode === 'alone') return `Autonomous: ${agent} works on it on its own; you see it under Agents and hear back in the Inbox.`;
  return 'Nothing starts. The task waits on the board until you or an agent take it.';
}

/** What an autonomous agent does at the end, by its autonomy level (lib/autonomy.ts names the same three). */
const AUTONOMY_TAIL: Record<Checkpoint, string> = {
  after: 'asks you for a review when it is done',
  before: 'plans first, then asks you before it acts',
  none: 'runs on its own',
};

/**
 * The line above the buttons: what pressing the primary button does, in the window's current choices. The window leaves
 * it out where the line under the mode switch already says it all (Advance task autonomous, a split onto an open task,
 * taking over a session).
 */
export function summaryLine(o: {
  mode: NewTaskMode; agent: string; when: When; whenText: string; checkpoint: Checkpoint;
  /** With you: the desk's name, null for a new desk. */
  desk: string | null;
  mission: string | null;
}): string {
  if (o.mode === 'only') return o.mission ? `Creates the task in ${o.mission}. Nothing starts.` : 'Creates the task. Nothing starts.';
  if (o.mode === 'with_me') return `A chat with ${o.agent} opens now ${o.desk ? `on desk ${o.desk}` : 'on a new desk'}.`;
  const tail = AUTONOMY_TAIL[o.checkpoint];
  if (o.when === 'now') return `${o.agent} starts now and ${tail}.`;
  if (repeating(o.when)) return `Runs ${o.whenText.toLowerCase()}: each time ${o.agent} ${tail}.`;
  return `First run ${o.whenText}. ${o.agent} then ${tail}.`;
}

/** The primary button. */
export function actionLabel(kind: Kind, mode: NewTaskMode, when: When, agent: string): string {
  if (mode === 'only') return 'Create';
  if (mode === 'with_me') return 'Start';
  if (when !== 'now') return `Schedule for ${agent}`;
  return kind === 'existing' ? 'Switch to autonomous' : 'Start autonomous';
}

/** A time picked in the window, in the user's time zone: a date and a time of day. */
export interface Picked { date: string; time: string }

/**
 * The schedule a switch to autonomous takes: one time (at) for a wake-up, a repeat rule (cron) for a repeating time, both read in
 * `zone`. `times`: tomorrow's and Monday's 09:00 as local stamps; `picked`: the date and time picked by hand (the time
 * is also the time a repeating When runs at).
 */
export function scheduleOf(when: When, times: { tomorrow: Picked; monday: Picked }, picked: Picked, zone: string): ModeInput['schedule'] | undefined {
  if (when === 'now') return undefined;
  if (repeating(when)) {
    const [hour, minute] = picked.time.split(':').map(Number);
    return { cron: `${minute} ${hour} * * ${when === 'weekdays' ? '1-5' : '1'}`, timeZone: zone };
  }
  const at = when === 'tomorrow' ? times.tomorrow : when === 'monday' ? times.monday : picked;
  return { at: `${at.date}T${at.time}`, timeZone: zone };
}

/** What the window holds when it is sent. */
export interface Draft {
  text: string;
  goal: string;
  spaceId: string;
  projectId: string;
  mode: NewTaskMode;
  /** The agent's handle; '' is the space's own agent. */
  agent: string;
  /** With you: the agent picker's choice. Autonomous: provider only ('' the cockpit's default). */
  provider: string;
  model: string;
  deskId: string;
  when: When;
  schedule?: ModeInput['schedule'];
  checkpoint: Checkpoint;
  /** Each run: true continues the last session, false starts fresh. */
  sameSession: boolean;
  priority: Priority;
  /** YYYY-MM-DD or ''. */
  due: string;
  partOf: { taskId: string; relation: Relation } | null;
  derivedFrom: string | null;
  dependsOn: string[];
}

/**
 * The Mission pick for a task that serves no mission: it belongs to the space (scope global, decision
 * space-level-tasks-allowed). The host's registry id of the space's own folder, where its sessions run.
 */
export const NO_MISSION = 'space';

/** What is still missing before the window can send; null when nothing is. */
export function missing(kind: Kind, draft: Pick<Draft, 'text' | 'goal' | 'projectId' | 'mode'>, existingGoal?: string): string | null {
  if (kind !== 'existing' && !draft.text.trim()) return kind === 'split' ? 'Give it a title.' : 'Say what should happen.';
  if (kind !== 'existing' && !draft.projectId) return 'Pick a mission.';
  if (draft.mode === 'alone' && !draft.goal.trim() && !existingGoal?.trim()) return 'An autonomous agent needs to know when it is done: fill in Done when.';
  return null;
}

/** The body of POST /api/v1/tasks (host tasks-api.ts readCreate). */
export function createBody(draft: Draft, opId: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    opId, spaceId: draft.spaceId, text: draft.text.trim(), projectId: draft.projectId, mode: draft.mode,
  };
  if (draft.goal.trim()) body.goal = draft.goal.trim();
  if (draft.partOf) body.partOf = draft.partOf;
  if (draft.derivedFrom) body.derivedFrom = draft.derivedFrom;
  if (draft.dependsOn.length) body.dependsOn = draft.dependsOn;
  if (draft.priority !== 'normal') body.priority = draft.priority;
  if (draft.due) body.dueDate = draft.due;
  if (draft.mode === 'alone') {
    body.agentMode = {
      mode: 'autonomous',
      ...(draft.agent ? { agent: draft.agent } : {}),
      checkpoint: draft.checkpoint,
      ...(draft.schedule ? { schedule: draft.schedule } : {}),
    };
    if (draft.provider) body.provider = draft.provider;
    if (repeating(draft.when)) body.sameSession = draft.sameSession;
  }
  if (draft.mode === 'with_me') {
    body.deskId = draft.deskId;
    if (draft.agent) body.agentMode = { mode: 'with_you', agent: draft.agent };
    if (draft.provider) body.provider = draft.provider;
    if (draft.model) body.model = draft.model;
  }
  return body;
}

/** The mode switch an existing task gets (POST /api/v1/tasks/<id>/mode), as the Autonomous dialog sent it. */
export function existingMode(task: Pick<BoardTask, 'provider' | 'goal'>, draft: Draft, opts: { fresh: boolean; deskName: string }): ModeInput {
  if (draft.mode === 'with_me') return { mode: 'with_you', ...(draft.agent ? { agent: draft.agent } : {}), desk: opts.deskName };
  return {
    mode: 'autonomous',
    ...(draft.agent ? { agent: draft.agent } : {}),
    checkpoint: draft.checkpoint,
    ...(draft.schedule ? { schedule: draft.schedule } : {}),
    ...(draft.when === 'now' && opts.fresh ? { fresh: true } : {}),
    ...(!task.goal?.trim() && draft.goal.trim() ? { goal: draft.goal.trim() } : {}),
    ...(draft.provider !== (task.provider ?? '') ? { provider: draft.provider || null } : {}),
  };
}

/** The first line of what was written: the toast names the task by it. */
export const shortName = (text: string): string => {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > 60 ? `${line.slice(0, 57)}…` : line;
};

/** What the page says once the window sent. */
export function doneText(mode: NewTaskMode, when: When, agent: string, name: string): string {
  if (mode === 'only') return `Created: ${name}.`;
  if (mode === 'with_me') return `Started: ${name}. Its chat opens in a moment.`;
  return when === 'now' ? `Autonomous: ${agent} works on it on its own: ${name}. You stay the owner.` : `Autonomous from the set time: ${agent} starts then: ${name}.`;
}
