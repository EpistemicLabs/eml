// The chat view's state as a pure fold over the host's events
// (host domain/session-runtime.ts). One source: a view is rebuilt from the log,
// never merged with anything else.
import { count } from '@/lib/count';
import { SORT_PICKS, type SortRow, type SplitRelation } from '@/lib/split';
import { readable } from '@/lib/task-board';
import { turnEndOfTool, type TurnEndCall } from './turn-end-line';

/** Who wrote a message that is not the user's (host domain/message-origin.ts). `at`: epoch ms. */
export interface CockpitMark { kind: string; at: number }

export type ToolStatus = 'running' | 'completed' | 'failed' | 'launched' | 'interrupted';
export type ToolKind = 'read' | 'edit' | 'execute' | 'search' | 'fetch' | 'agent' | 'other';
export type Activity = 'idle' | 'working' | 'waiting';
export type RequestOutcome = 'allowed' | 'always' | 'denied' | 'answered' | 'cancelled';

export interface Question {
  question: string;
  header: string;
  multiSelect: boolean;
  /** Empty: the answer is free text. */
  options: Array<{ label: string; description: string }>;
  /** The answer is a secret: typed hidden. */
  secret?: boolean;
}

export type AgentTaskStatus = 'running' | 'completed' | 'failed' | 'stopped';

export interface CommandInfo {
  name: string;
  description: string;
  argumentHint: string;
  aliases: string[];
}

export interface EffortOption {
  id: string;
  label: string;
  description: string;
}

export interface ModelOption {
  id: string;
  label: string;
  description: string;
  resolved: string | null;
  /** The reasoning efforts it takes; absent: none to choose. */
  efforts?: EffortOption[];
  defaultEffort?: string | null;
}

export interface ModeOption {
  id: string;
  label: string;
  description: string;
  /** False: Shift+Tab passes over it. */
  cycle?: boolean;
}

/** What a session's runtime can do beside the basics (host domain/session-runtime.ts RuntimeFeature). */
export type RuntimeFeature = 'commands' | 'stopAgent' | 'toolServerToggle' | 'toolServerReconnect' | 'toolServerSignIn' | 'reasoningEffort' | 'rewind';

/**
 * What a `capabilities` event without `features` means: it comes from before they were named, when the
 * chat ran Claude Code only, so the controls shown then stay.
 */
export const UNNAMED_FEATURES: readonly RuntimeFeature[] = ['commands', 'stopAgent', 'toolServerToggle', 'toolServerReconnect'];

export interface ShellTask {
  taskId: string;
  toolId: string | null;
  description: string;
  status: AgentTaskStatus;
}

/** A workflow run (the Workflow tool) in the background, and how far its agents are. */
export interface WorkflowTask {
  taskId: string;
  toolId: string | null;
  name: string;
  status: AgentTaskStatus;
  running: number;
  done: number;
  /** The phase of the agent it started last; null before any. */
  phase: string | null;
}

export interface AgentTask {
  taskId: string;
  toolId: string | null;
  description: string;
  agentType: string | null;
  status: AgentTaskStatus;
  background: boolean;
  activity: string | null;
  tokens: number | null;
  toolUses: number | null;
  durationMs: number | null;
}

export interface AgentTool {
  id: string;
  toolKind: ToolKind;
  title: string;
  status: ToolStatus;
}

export interface ToolServer {
  name: string;
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled';
  error: string | null;
  scope: string | null;
  transport: 'web' | 'process' | null;
  toolCount: number;
}

/** A sign-in to a tool server under way: the page to open, and whether the address it ends on can be pasted back. */
export interface ToolServerSignIn {
  url: string;
  /** The page returns to an address on the cockpit's machine; a browser elsewhere pastes it back. */
  takesCode: boolean;
}

/**
 * A file attached to a message (host domain/chat-attachments.ts). `size` null: it is gone. `path` null: the message
 * is only shown as sent, and the host's copy brings where the file is.
 */
export interface ChatFile {
  name: string;
  size: number | null;
  path: string | null;
}

export type ChatEvent =
  | { kind: 'settings'; model?: string | null; mode?: string; effort?: string | null }
  | { kind: 'capabilities'; models: ModelOption[]; modes: ModeOption[]; features?: RuntimeFeature[] }
  | { kind: 'commands'; commands: CommandInfo[] }
  | { kind: 'context'; usedTokens: number; maxTokens: number }
  | { kind: 'agent_task'; taskId: string; toolId?: string | null; description?: string; agentType?: string | null; status?: AgentTaskStatus; background?: boolean; activity?: string; tokens?: number; toolUses?: number; durationMs?: number }
  | { kind: 'shell_task'; taskId: string; toolId?: string | null; description?: string; status?: AgentTaskStatus }
  | { kind: 'workflow_task'; taskId: string; toolId?: string | null; name?: string; status?: AgentTaskStatus; running?: number; done?: number; phase?: string | null }
  | { kind: 'agent_tool'; parentToolId: string; toolId: string; toolKind?: ToolKind; title?: string; status: ToolStatus }
  | { kind: 'conversation_reset'; conversationId: string }
  | { kind: 'user_message'; id: string; text: string; queued: boolean; images?: Array<{ url: string | null }>; files?: ChatFile[]; origin?: CockpitMark; replaces?: string }
  /** A message that waited for the agent was taken back before it read it. */
  | { kind: 'message_withdrawn'; id: string }
  | { kind: 'text_delta'; blockId: string; delta: string }
  | { kind: 'text'; blockId: string; text: string }
  | { kind: 'thinking_delta'; blockId: string; delta: string }
  | { kind: 'thinking'; blockId: string; text: string }
  | { kind: 'tool_call'; toolId: string; name: string; toolKind: ToolKind; title: string; input: Record<string, unknown> }
  | { kind: 'tool_output_delta'; toolId: string; delta: string }
  | { kind: 'tool_result'; toolId: string; status: 'completed' | 'failed' | 'launched'; output: string }
  | { kind: 'permission_request'; requestId: string; toolId: string | null; toolName: string; title: string; input: Record<string, unknown>; reason: string | null; alwaysScope: string | null; denyStopsTurn?: boolean }
  | { kind: 'question'; requestId: string; questions: Question[] }
  | { kind: 'request_settled'; requestId: string; outcome: RequestOutcome }
  | { kind: 'activity'; state: Activity }
  | { kind: 'usage'; inputTokens: number; outputTokens: number }
  | { kind: 'turn_end'; reason: 'success' | 'interrupted' | 'error' }
  | { kind: 'compaction' }
  /** The steps of the session's task were read for the message `id`; `count` 0: they could not be read. `at`: epoch ms. */
  | { kind: 'steps_read'; id: string; at: number; count: number; same: boolean; lines: string[] }
  | { kind: 'history_end' }
  | { kind: 'process'; state: 'stopped' | 'starting' }
  | { kind: 'notice'; text: string }
  | { kind: 'error'; message: string }
  | { kind: 'runtime_exit'; expected: boolean };

export type ChatItem =
  /** `origin`: the cockpit or another session wrote it, so it shows as a system line. Absent: the user. */
  | { type: 'user'; id: string; text: string; queued: boolean; images: Array<{ url: string | null }>; files?: ChatFile[]; origin?: CockpitMark }
  | { type: 'assistant'; id: string; text: string; streaming: boolean }
  | { type: 'thinking'; id: string; text: string; streaming: boolean }
  | { type: 'tool'; id: string; name: string; toolKind: ToolKind; title: string; input: Record<string, unknown>; status: ToolStatus; output: string; approval?: RequestOutcome }
  /** The read of the task's steps that went with a message; it stands right after it. */
  | { type: 'steps_read'; id: string; at: number; count: number; same: boolean; lines: string[] }
  | { type: 'permission'; id: string; toolId?: string | null; toolName: string; title: string; input: Record<string, unknown>; reason: string | null; alwaysScope: string | null; denyStopsTurn?: boolean; outcome: RequestOutcome | null }
  | { type: 'question'; id: string; questions: Question[]; outcome: RequestOutcome | null }
  | { type: 'notice'; id: string; text: string }
  | { type: 'error'; id: string; text: string }
  | { type: 'interrupted'; id: string };

export interface ChatState {
  items: ChatItem[];
  activity: Activity;
  model: string | null;
  mode: string | null;
  /** The reasoning effort chosen; null: the model's default. */
  effort: string | null;
  models: ModelOption[];
  modes: ModeOption[];
  /** What the runtime can do beside the basics; a control it lacks is not shown. */
  features: readonly RuntimeFeature[];
  commands: CommandInfo[];
  context: { usedTokens: number; maxTokens: number } | null;
  agents: AgentTask[];
  /** Shells running in the background. */
  shells: ShellTask[];
  /** Workflow runs, which always run in the background. */
  workflows: WorkflowTask[];
  /** Tool calls inside subagents, by the call that started the subagent. */
  agentTools: Record<string, AgentTool[]>;
  /** The last turn ended in a failure; cleared by the next one. */
  failed: boolean;
  /** Whether a process runs the session. `unknown`: the host has not said yet, so the view still loads. */
  process: 'unknown' | 'stopped' | 'starting' | 'ready';
}

export const EMPTY_CHAT: ChatState = {
  items: [], activity: 'idle', model: null, mode: null, effort: null, models: [], modes: [], features: UNNAMED_FEATURES, commands: [], context: null, agents: [], shells: [], workflows: [], agentTools: {}, failed: false, process: 'unknown',
};

function indexOfItem(items: ChatItem[], type: ChatItem['type'], id: string): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (items[i].type === type && items[i].id === id) return i;
  }
  return -1;
}

/** The chat without a message the host refused, and that message's text; null when no such message shows. */
export function withoutRefused(state: ChatState, id: string): { state: ChatState; text: string } | null {
  const index = indexOfItem(state.items, 'user', id);
  if (index < 0) return null;
  const item = state.items[index] as Extract<ChatItem, { type: 'user' }>;
  return { state: { ...state, items: [...state.items.slice(0, index), ...state.items.slice(index + 1)] }, text: item.text };
}

/** A read has its message's id, so its line has one of its own. */
const stepsReadId = (messageId: string): string => `steps:${messageId}`;

/**
 * The list a change may write to. One event at a time copies it each time, so the state before keeps its own. A
 * batch copies it at its first change and writes on in that copy, or a long history copies itself once per item.
 */
type Writable = (items: ChatItem[]) => ChatItem[];

const copied: Writable = (items) => items.slice();

function copiedOnce(): Writable {
  let own: ChatItem[] | null = null;
  return (items) => {
    if (items !== own) own = items.slice();
    return own;
  };
}

function append(items: ChatItem[], item: ChatItem, writable: Writable): ChatItem[] {
  const next = writable(items);
  next.push(item);
  return next;
}

function insertAt(items: ChatItem[], index: number, item: ChatItem, writable: Writable): ChatItem[] {
  const next = writable(items);
  next.splice(index, 0, item);
  return next;
}

function replaceAt(items: ChatItem[], index: number, item: ChatItem, writable: Writable): ChatItem[] {
  const next = writable(items);
  next[index] = item;
  return next;
}

/** A turn is over: nothing in it runs any more, and queued messages are next. */
function settleTools(items: ChatItem[], writable: Writable): ChatItem[] {
  let next = items;
  items.forEach((item, index) => {
    if (item.type === 'tool' && item.status === 'running') {
      if (next === items) next = writable(items);
      next[index] = { ...item, status: 'interrupted' };
    } else if ((item.type === 'assistant' || item.type === 'thinking') && item.streaming) {
      if (next === items) next = writable(items);
      next[index] = { ...item, streaming: false };
    }
  });
  return next;
}

/** Running subagents are over. `foregroundOnly`: a background one outlives the turn. */
function stopAgents(agents: AgentTask[], foregroundOnly: boolean): AgentTask[] {
  if (!agents.some((agent) => agent.status === 'running' && !(foregroundOnly && agent.background))) return agents;
  return agents.map((agent) => (agent.status === 'running' && !(foregroundOnly && agent.background) ? { ...agent, status: 'stopped' } : agent));
}

function reduceAgentTask(agents: AgentTask[], event: Extract<ChatEvent, { kind: 'agent_task' }>): AgentTask[] {
  const { kind: _kind, ...patch } = event;
  const index = agents.findIndex((agent) => agent.taskId === event.taskId);
  if (index >= 0) {
    const next = agents.slice();
    next[index] = { ...agents[index], ...patch };
    return next;
  }
  return [...agents, {
    toolId: null, description: 'Subagent', agentType: null, status: 'running', background: false,
    activity: null, tokens: null, toolUses: null, durationMs: null, ...patch,
  }];
}

function reduceShellTask(shells: ShellTask[], event: Extract<ChatEvent, { kind: 'shell_task' }>): ShellTask[] {
  const { kind: _kind, ...patch } = event;
  const index = shells.findIndex((shell) => shell.taskId === event.taskId);
  if (index >= 0) {
    const next = shells.slice();
    next[index] = { ...shells[index], ...patch };
    return next;
  }
  return [...shells, { toolId: null, description: 'Shell', status: 'running', ...patch }];
}

function reduceWorkflowTask(workflows: WorkflowTask[], event: Extract<ChatEvent, { kind: 'workflow_task' }>): WorkflowTask[] {
  const { kind: _kind, ...patch } = event;
  const index = workflows.findIndex((run) => run.taskId === event.taskId);
  if (index >= 0) {
    const next = workflows.slice();
    next[index] = { ...workflows[index], ...patch };
    return next;
  }
  return [...workflows, { toolId: null, name: 'Workflow', status: 'running', running: 0, done: 0, phase: null, ...patch }];
}

/** The background chip's label: "1 workflow · 3 agents · 1 shell". Agents counts subagents and the agents running in workflow runs; null when nothing runs. */
export function backgroundLabel(chat: Pick<ChatState, 'agents' | 'shells' | 'workflows'>): string | null {
  const workflows = chat.workflows.filter((run) => run.status === 'running');
  const agents = chat.agents.filter((agent) => agent.status === 'running').length + workflows.reduce((sum, run) => sum + run.running, 0);
  const shells = chat.shells.filter((shell) => shell.status === 'running').length;
  const parts = [
    workflows.length ? count(workflows.length, 'workflow') : '',
    agents ? count(agents, 'agent') : '',
    shells ? count(shells, 'shell') : '',
  ].filter(Boolean);
  // A workflow run whose agents have not started yet still runs.
  return parts.length ? parts.join(' · ') : null;
}

/** A workflow run's line under its name: "Review · 3 running, 4 done"; a count of 0 is left out. */
export function workflowDetail(run: Pick<WorkflowTask, 'running' | 'done' | 'phase'>): string | null {
  const counts = [run.running > 0 ? `${run.running} running` : '', run.done > 0 ? `${run.done} done` : ''].filter(Boolean).join(', ');
  return [run.phase ?? '', counts].filter(Boolean).join(' · ') || null;
}

function reduceAgentTool(tools: Record<string, AgentTool[]>, event: Extract<ChatEvent, { kind: 'agent_tool' }>): Record<string, AgentTool[]> {
  const list = tools[event.parentToolId] ?? [];
  const index = list.findIndex((tool) => tool.id === event.toolId);
  if (index >= 0) {
    const next = list.slice();
    next[index] = { ...list[index], status: event.status };
    return { ...tools, [event.parentToolId]: next };
  }
  // A result without its call (the call was before this process): nothing to show it on.
  if (!event.title) return tools;
  return { ...tools, [event.parentToolId]: [...list, { id: event.toolId, toolKind: event.toolKind ?? 'other', title: event.title, status: event.status }] };
}

function unqueueFirst(items: ChatItem[], writable: Writable): ChatItem[] {
  const index = items.findIndex((item) => item.type === 'user' && item.queued);
  if (index < 0) return items;
  return replaceAt(items, index, { ...(items[index] as Extract<ChatItem, { type: 'user' }>), queued: false }, writable);
}

const SHOWS_IT_RUNS = new Set<ChatEvent['kind']>(['capabilities', 'text_delta', 'text', 'thinking_delta', 'thinking', 'tool_call', 'turn_end']);

export function reduceChat(state: ChatState, event: ChatEvent, seq: number): ChatState {
  return applyEvent(state, event, seq, copied);
}

function applyEvent(state: ChatState, event: ChatEvent, seq: number, writable: Writable): ChatState {
  const next = foldEvent(state, event, seq, writable);
  return next.process === 'starting' && SHOWS_IT_RUNS.has(event.kind) ? { ...next, process: 'ready' } : next;
}

/** An event with its number in the session's log. */
export interface LoggedEvent { seq: number; event: ChatEvent }

/** The events folded in one go, for what comes in a batch. */
export function foldEvents(state: ChatState, events: readonly LoggedEvent[]): ChatState {
  const writable = copiedOnce();
  return events.reduce((chat, { seq, event }) => applyEvent(chat, event, seq, writable), state);
}

function foldEvent(state: ChatState, event: ChatEvent, seq: number, writable: Writable): ChatState {
  const { items } = state;
  switch (event.kind) {
    case 'settings':
      return {
        ...state,
        ...(event.model !== undefined ? { model: event.model } : {}),
        ...(event.mode !== undefined ? { mode: event.mode } : {}),
        ...(event.effort !== undefined ? { effort: event.effort } : {}),
      };
    case 'process':
      return { ...state, process: event.state };
    case 'capabilities':
      return { ...state, models: event.models, modes: event.modes, features: event.features ?? UNNAMED_FEATURES };
    case 'commands':
      return { ...state, commands: event.commands };
    case 'context':
      return { ...state, context: { usedTokens: event.usedTokens, maxTokens: event.maxTokens } };
    case 'agent_task':
      return { ...state, agents: reduceAgentTask(state.agents, event) };
    case 'shell_task':
      return { ...state, shells: reduceShellTask(state.shells, event) };
    case 'workflow_task':
      return { ...state, workflows: reduceWorkflowTask(state.workflows, event) };
    case 'agent_tool':
      return { ...state, agentTools: reduceAgentTool(state.agentTools, event) };
    case 'conversation_reset':
      return {
        ...state, agents: [], shells: [], workflows: [], agentTools: {}, context: null, failed: false,
        items: [{ type: 'notice', id: `s${seq}`, text: 'Started a new conversation.' }],
      };
    case 'user_message': {
      // The view shows a message from the moment it is sent; here it comes back from the host.
      // The host may have given it another id than the one it was shown under.
      const shown = indexOfItem(items, 'user', event.replaces ?? event.id);
      if (shown >= 0) {
        const item = items[shown] as Extract<ChatItem, { type: 'user' }>;
        const files = event.files ?? item.files;
        return { ...state, failed: false, items: replaceAt(items, shown, { ...item, id: event.id, queued: event.queued, images: event.images ?? item.images, ...(files ? { files } : {}) }, writable) };
      }
      return {
        ...state,
        failed: false,
        items: append(items, { type: 'user', id: event.id, text: event.text, queued: event.queued, images: event.images ?? [], ...(event.files ? { files: event.files } : {}), ...(event.origin ? { origin: event.origin } : {}) }, writable),
      };
    }
    case 'message_withdrawn': {
      const taken = withoutRefused(state, event.id);
      return taken ? taken.state : state;
    }
    case 'text_delta':
    case 'thinking_delta': {
      const type = event.kind === 'text_delta' ? 'assistant' : 'thinking';
      const index = indexOfItem(items, type, event.blockId);
      if (index < 0) return { ...state, items: append(items, { type, id: event.blockId, text: event.delta, streaming: true }, writable) };
      const item = items[index] as Extract<ChatItem, { type: 'assistant' | 'thinking' }>;
      return { ...state, items: replaceAt(items, index, { ...item, text: item.text + event.delta }, writable) };
    }
    case 'text':
    case 'thinking': {
      const type = event.kind === 'text' ? 'assistant' : 'thinking';
      const index = indexOfItem(items, type, event.blockId);
      const item = { type, id: event.blockId, text: event.text, streaming: false } as const;
      return { ...state, items: index < 0 ? append(items, item, writable) : replaceAt(items, index, item, writable) };
    }
    case 'tool_call':
      return {
        ...state,
        items: append(items, {
          type: 'tool', id: event.toolId, name: event.name, toolKind: event.toolKind, title: event.title,
          input: event.input, status: 'running', output: '',
        }, writable),
      };
    case 'tool_output_delta': {
      // Only while it runs: a result already has all of it.
      const index = indexOfItem(items, 'tool', event.toolId);
      if (index < 0) return state;
      const item = items[index] as Extract<ChatItem, { type: 'tool' }>;
      if (item.status !== 'running') return state;
      return { ...state, items: replaceAt(items, index, { ...item, output: item.output + event.delta }, writable) };
    }
    case 'tool_result': {
      const index = indexOfItem(items, 'tool', event.toolId);
      if (index < 0) return state;
      const item = items[index] as Extract<ChatItem, { type: 'tool' }>;
      return { ...state, items: replaceAt(items, index, { ...item, status: event.status, output: event.output }, writable) };
    }
    case 'steps_read': {
      // Nothing new: the host sends no lines again, they are those of the read before it.
      const before = event.same && event.lines.length === 0 ? [...items].reverse().find((i) => i.type === 'steps_read' && i.lines.length > 0) : undefined;
      const lines = before?.type === 'steps_read' ? before.lines : event.lines;
      const item: ChatItem = { type: 'steps_read', id: stepsReadId(event.id), at: event.at, count: event.count, same: event.same, lines };
      const shown = indexOfItem(items, 'steps_read', item.id);
      if (shown >= 0) return { ...state, items: replaceAt(items, shown, item, writable) };
      const message = indexOfItem(items, 'user', event.id);
      return { ...state, items: message < 0 ? append(items, item, writable) : insertAt(items, message + 1, item, writable) };
    }
    case 'permission_request':
      return {
        ...state,
        items: append(items, {
          type: 'permission', id: event.requestId, toolId: event.toolId, toolName: event.toolName, title: event.title,
          input: event.input, reason: event.reason, alwaysScope: event.alwaysScope, outcome: null,
          ...(event.denyStopsTurn ? { denyStopsTurn: true } : {}),
        }, writable),
      };
    case 'question':
      return { ...state, items: append(items, { type: 'question', id: event.requestId, questions: event.questions, outcome: null }, writable) };
    case 'request_settled': {
      let index = indexOfItem(items, 'permission', event.requestId);
      if (index < 0) index = indexOfItem(items, 'question', event.requestId);
      if (index < 0) return state;
      const item = items[index] as Extract<ChatItem, { type: 'permission' | 'question' }>;
      const settled = replaceAt(items, index, { ...item, outcome: event.outcome }, writable);
      // The tool row keeps the decision, for when it is opened.
      const toolIndex = item.type === 'permission' && item.toolId ? indexOfItem(settled, 'tool', item.toolId) : -1;
      if (toolIndex >= 0) settled[toolIndex] = { ...(settled[toolIndex] as Extract<ChatItem, { type: 'tool' }>), approval: event.outcome };
      return { ...state, items: settled };
    }
    case 'activity':
      return { ...state, activity: event.state };
    case 'turn_end': {
      const settled = unqueueFirst(settleTools(items, writable), writable);
      return {
        ...state,
        failed: event.reason === 'error',
        agents: event.reason === 'interrupted' ? stopAgents(state.agents, true) : state.agents,
        items: event.reason === 'interrupted' ? append(settled, { type: 'interrupted', id: `s${seq}` }, writable) : settled,
      };
    }
    case 'history_end':
      return { ...state, items: settleTools(items, writable) };
    case 'compaction':
      return { ...state, items: append(items, { type: 'notice', id: `s${seq}`, text: 'The conversation was compacted.' }, writable) };
    case 'notice':
      return { ...state, items: append(items, { type: 'notice', id: `s${seq}`, text: event.text }, writable) };
    case 'error':
      return { ...state, items: append(items, { type: 'error', id: `s${seq}`, text: event.message }, writable) };
    case 'runtime_exit':
      // Whatever was running or asking went with the process; the status line must not stay stuck.
      return { ...state, activity: 'idle', process: 'stopped', items: settleTools(items, writable),
        agents: stopAgents(state.agents, false),
        shells: state.shells.map((shell) => (shell.status === 'running' ? { ...shell, status: 'stopped' } : shell)),
        workflows: state.workflows.map((run) => (run.status === 'running' ? { ...run, status: 'stopped' } : run)),
      };
    case 'usage':
      return state;
  }
}

/** What folds into one line and opens on demand: the work behind an answer. */
export type FoldedItem = Extract<ChatItem, { type: 'tool' | 'thinking' }>;

export type StepsRead = Extract<ChatItem, { type: 'steps_read' }>;

/** `read`: the steps that were read for it; they are part of its line. */
export interface SystemMessage { id: string; text: string; queued: boolean; origin: CockpitMark; read?: StepsRead }

export type RenderGroup =
  /** What the cockpit wrote, one after the other. */
  | { kind: 'system'; id: string; lines: SystemMessage[] }
  | { kind: 'item'; item: Exclude<ChatItem, { type: 'tool' | 'thinking' }> }
  | { kind: 'tools'; id: string; tools: FoldedItem[] }
  | { kind: 'agent'; tool: Extract<ChatItem, { type: 'tool' }> }
  /** The agent read the whole tree before it acts (the cockpit's read_tree tool): one line. */
  | { kind: 'tree'; tool: Extract<ChatItem, { type: 'tool' }> }
  /** Where the agent ended its turn: one line under the turn's reply. */
  | { kind: 'status'; id: string; call: TurnEndCall }
  | { kind: 'offer'; id: string; offer: SplitOffer }
  | { kind: 'sort'; id: string; rows: SortProposal[]; reason: string }
  | { kind: 'created'; id: string; taskId: string; title: string; displayTitle?: string };

/** A task the agent created (the brain's eml_create_task, once it answered): shown as a bar with Undo, not folded away. */
export function createdTaskOfTool(item: Extract<ChatItem, { type: 'tool' }>): { taskId: string; title: string; displayTitle?: string } | null {
  if (!/(^|__)eml_create_task$/.test(item.name) || item.status !== 'completed') return null;
  const id = /"id"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/.exec(item.output)?.[1];
  if (!id) return null;
  const displayTitle = text(item.input.display_title);
  return { taskId: id, title: typeof item.input.title === 'string' && item.input.title ? item.input.title : id, ...(displayTitle ? { displayTitle } : {}) };
}

/**
 * The name the New task bar shows: the task's name on the board now (so a rename shows here too), else the
 * display title the agent created it with, else its kebab anchor as words.
 */
export function createdTaskName(created: { title: string; displayTitle?: string }, live: { title: string; displayTitle?: string } | undefined): string {
  return live?.displayTitle ?? created.displayTitle ?? readable(live?.title ?? created.title);
}

/** The cockpit's read_tree tool, under whatever name the runtime gives its server. */
export const isTreeRead = (item: Pick<Extract<ChatItem, { type: 'tool' }>, 'name'>): boolean => /(^|__cockpit__)read_tree$/.test(item.name);

/** One topic of a sort the agent proposed (the cockpit's propose_sort tool). */
export type SortProposal = SortRow;

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** The agent proposed sorting this session: shown as a card, its rows read tolerantly. */
export function sortOfTool(item: Extract<ChatItem, { type: 'tool' }>): { rows: SortProposal[]; reason: string } | null {
  if (!/(^|__)propose_sort$/.test(item.name) || !Array.isArray(item.input.rows)) return null;
  const rows = (item.input.rows as Array<Record<string, unknown>>).flatMap((r): SortProposal[] => {
    const topic = text(r?.topic);
    if (!topic) return [];
    const pick = SORT_PICKS.find((p) => p === r.pick) ?? 'keep';
    return [{ topic, pick, ...(text(r.when) ? { when: text(r.when) } : {}), ...(text(r.summary) ? { summary: text(r.summary) } : {}), ...(text(r.today) ? { today: text(r.today) } : {}), ...(text(r.taskId) ? { taskId: text(r.taskId) } : {}), ...(text(r.brief) ? { brief: text(r.brief) } : {}) }];
  });
  return rows.length > 0 ? { rows, reason: text(item.input.reason) ?? '' } : null;
}

/** A split the agent offered (the cockpit's offer_split tool): its draft for the split dialog. */
export interface SplitOffer {
  title: string;
  relation: SplitRelation;
  /** A project id or name, as the agent wrote it. */
  project: string | null;
  /** The open task the agent says the topic already has. */
  task: string | null;
  brief: string;
  reason: string;
}

/** The agent offered to split a topic off: shown as a card with the choice, not folded away with the tools. */
export function offerOfTool(item: Extract<ChatItem, { type: 'tool' }>): SplitOffer | null {
  if (!/(^|__)offer_split$/.test(item.name)) return null;
  const { title, relation, project, task, brief, reason } = item.input;
  if (typeof title !== 'string' || typeof brief !== 'string') return null;
  return {
    title,
    relation: relation === 'sub' || relation === 'unrelated' ? relation : 'spun',
    project: typeof project === 'string' && project ? project : null,
    task: typeof task === 'string' && task ? task : null,
    brief,
    reason: typeof reason === 'string' ? reason : '',
  };
}

/**
 * Looking around folds: adjacent reads, searches and thinking sit in one group, named
 * by foldSummary, and a settled card goes (its tool row keeps the decision). What
 * changes or can fail stays a row of its own: edits, commands, whatever failed. What
 * stays open: messages, answers, cards still waiting for the user, errors, subagents.
 * The call that ends a turn is one line at the turn's end, under the reply: the agent makes
 * the call before it writes the reply. A later call in the same turn replaces the earlier one.
 */
export function groupItems(items: ChatItem[]): RenderGroup[] {
  const groups: RenderGroup[] = [];
  let run: FoldedItem[] = [];
  const flush = () => {
    if (run.length > 0) groups.push({ kind: 'tools', id: run[0].id, tools: run });
    run = [];
  };
  let ended: Extract<RenderGroup, { kind: 'status' }> | null = null;
  const endTurn = () => {
    flush();
    if (ended) groups.push(ended);
    ended = null;
  };
  for (const item of items) {
    if (item.type === 'thinking') {
      if (item.text) run.push(item);
    } else if (item.type === 'tool') {
      const said = turnEndOfTool(item);
      const offer = offerOfTool(item);
      const sort = sortOfTool(item);
      const created = createdTaskOfTool(item);
      if (said) {
        ended = { kind: 'status', id: item.id, call: said };
      } else if (offer) {
        flush();
        groups.push({ kind: 'offer', id: item.id, offer });
      } else if (sort) {
        flush();
        groups.push({ kind: 'sort', id: item.id, ...sort });
      } else if (created) {
        flush();
        groups.push({ kind: 'created', id: item.id, ...created });
      } else if (isTreeRead(item)) {
        flush();
        groups.push({ kind: 'tree', tool: item });
      } else if (item.toolKind === 'agent') {
        flush();
        groups.push({ kind: 'agent', tool: item });
      } else if (item.status === 'failed' || item.toolKind === 'edit' || item.toolKind === 'execute') {
        flush();
        groups.push({ kind: 'tools', id: item.id, tools: [item] });
      } else {
        run.push(item);
      }
    } else if ((item.type === 'permission' || item.type === 'question') && item.outcome) {
      continue;
    } else {
      const before = groups.at(-1);
      const message = before?.kind === 'system' ? before.lines.at(-1) : undefined;
      if (item.type === 'steps_read' && message && run.length === 0 && stepsReadId(message.id) === item.id) {
        message.read = item;
        continue;
      }
      if (item.type === 'user') endTurn();
      flush();
      if (item.type === 'user' && item.origin) {
        const last = groups.at(-1);
        const line = { id: item.id, text: item.text, queued: item.queued, origin: item.origin };
        // Nothing in between: they fold together once there are several.
        if (last?.kind === 'system') last.lines.push(line);
        else groups.push({ kind: 'system', id: item.id, lines: [line] });
        continue;
      }
      groups.push({ kind: 'item', item });
    }
  }
  endTurn();
  return groups;
}

const SUMMARY_VERBS: Partial<Record<ToolKind, string>> = { read: 'Read', search: 'Searched', fetch: 'Fetched' };
// Per verb; the row cuts off what still doesn't fit.
const SUMMARY_TARGETS = 3;

function summaryTarget(tool: Extract<ChatItem, { type: 'tool' }>): string {
  const field = (...keys: string[]) => keys.map((key) => tool.input[key]).find((value): value is string => typeof value === 'string' && !!value);
  const path = field('file_path', 'notebook_path');
  if (path) return path.split(/[\\/]/).pop() ?? path;
  const query = field('pattern', 'query');
  if (query) return `"${query}"`;
  return field('url', 'path', 'description') ?? '';
}

/** One line for a folded run that says what was looked at, so a wrong turn shows without opening it. */
export function foldSummary(items: FoldedItem[]): string {
  const parts: Array<{ verb: string; targets: string[] }> = [];
  for (const item of items) {
    if (item.type !== 'tool') continue;
    const verb = SUMMARY_VERBS[item.toolKind] ?? item.name;
    const last = parts[parts.length - 1];
    const target = summaryTarget(item);
    if (last?.verb === verb) { if (target && !last.targets.includes(target)) last.targets.push(target); } else parts.push({ verb, targets: target ? [target] : [] });
  }
  if (parts.length === 0) return 'Thinking';
  return parts.map(({ verb, targets }) => {
    const shown = targets.slice(0, SUMMARY_TARGETS).join(', ');
    const more = targets.length > SUMMARY_TARGETS ? ` +${targets.length - SUMMARY_TARGETS} more` : '';
    return [verb, shown].filter(Boolean).join(' ') + more;
  }).join(' · ');
}

export interface DiffLine {
  sign: ' ' | '+' | '-';
  text: string;
}

function diffOf(before: string, after: string): DiffLine[] {
  const old = before ? before.split('\n') : [];
  const next = after ? after.split('\n') : [];
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start += 1;
  let end = 0;
  while (end < old.length - start && end < next.length - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end += 1;
  const same = (line: string): DiffLine => ({ sign: ' ', text: line });
  return [
    ...old.slice(0, start).map(same),
    ...old.slice(start, old.length - end).map((text): DiffLine => ({ sign: '-', text })),
    ...next.slice(start, next.length - end).map((text): DiffLine => ({ sign: '+', text })),
    ...old.slice(old.length - end).map(same),
  ];
}

/** An edit call's change, from its input; null when the input doesn't say. */
export function editDiff(input: Record<string, unknown>): { lines: DiffLine[]; added: number; removed: number } | null {
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  let lines: DiffLine[] | null = null;
  if (Array.isArray(input.edits)) lines = (input.edits as Array<Record<string, unknown>>).flatMap((edit) => diffOf(text(edit.old_string), text(edit.new_string)));
  else if (typeof input.old_string === 'string' || typeof input.new_string === 'string') lines = diffOf(text(input.old_string), text(input.new_string));
  else if (typeof input.content === 'string') lines = diffOf('', input.content);
  if (!lines) return null;
  return {
    lines,
    added: lines.filter((line) => line.sign === '+').length,
    removed: lines.filter((line) => line.sign === '-').length,
  };
}

const PREVIEW_LINES = 3;

/** A command's output in a few lines: its start and, where a failure usually says why, its end. */
export function outputPreview(output: string): { head: string[]; hidden: number; tail: string[] } {
  const lines = output.replace(/\n+$/, '').split('\n');
  if (lines.length <= PREVIEW_LINES) return { head: lines, hidden: 0, tail: [] };
  return { head: lines.slice(0, 1), hidden: lines.length - PREVIEW_LINES, tail: lines.slice(-2) };
}

// As near the bottom as still counts as being there.
const AT_BOTTOM_PX = 70;

/** Whether a view that just got shorter had its reader at the bottom before that. */
export function wasAtBottom(view: { scrollHeight: number; scrollTop: number; clientHeight: number }, previousHeight: number): boolean {
  const shrunk = previousHeight - view.clientHeight;
  if (shrunk <= 0) return false;
  return view.scrollHeight - view.scrollTop - previousHeight <= AT_BOTTOM_PX;
}

const lineHolds = (line: SystemMessage, itemId: string): boolean => line.id === itemId || line.read?.id === itemId;

/** Whether the group shows the item, in itself or folded inside it. */
export function groupHolds(group: RenderGroup, itemId: string): boolean {
  switch (group.kind) {
    case 'item': return group.item.id === itemId;
    case 'system': return group.lines.some((line) => lineHolds(line, itemId));
    case 'tools': return group.tools.some((tool) => tool.id === itemId);
    case 'agent':
    case 'tree': return group.tool.id === itemId;
    default: return group.id === itemId;
  }
}

/** What has to be open to see an item: its row, and the group it is folded into. */
export function keysToReveal(items: ChatItem[], id: string): string[] {
  const group = groupItems(items).find((one) => groupHolds(one, id));
  switch (group?.kind) {
    case 'agent':
    case 'tree': return [id];
    case 'item': return group.item.type === 'steps_read' ? [id] : [];
    case 'system': return [`group:${group.id}`, `system:${group.lines.find((line) => lineHolds(line, id))!.id}`];
    case 'tools': return group.tools.length > 1 ? [`group:${group.id}`, id] : [id];
    default: return [];
  }
}

/** The tool call Ctrl+O acts on: the newest one that has a row. */
export function latestToolId(items: ChatItem[]): string | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (items[i].type === 'tool') return items[i].id;
  }
  return null;
}

/** The items whose text holds the query, oldest first. Folded rows count, whether open or not. */
export function searchItems(items: ChatItem[], query: string): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return items.filter((item) => {
    const text = item.type === 'tool' ? `${item.title}\n${item.output}`
      // What nothing changed since is found where it was read.
      : item.type === 'steps_read' ? (item.same ? '' : item.lines.join('\n'))
      : item.type === 'user' || item.type === 'assistant' || item.type === 'thinking' ? item.text
        : '';
    return text.toLowerCase().includes(needle);
  }).map((item) => item.id);
}

/** The user's messages, oldest first, for going back through them with the arrow keys. */
export function sentMessages(items: ChatItem[]): string[] {
  return items.flatMap((item) => (item.type === 'user' && !item.origin && item.text ? [item.text] : []));
}

/**
 * The message of the running turn that Esc or Stop takes back into the box: the user's newest message the agent has
 * taken, while nothing came of it yet (queued messages after it and the cockpit's own lines are no answer). Null: just stop.
 */
export function takeBackTarget(items: ChatItem[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.type === 'steps_read' || item.type === 'notice' || (item.type === 'user' && !item.origin && item.queued)) continue;
    return item.type === 'user' && !item.origin ? item.id : null;
  }
  return null;
}

/** The newest message of the user, also one with images only. */
export function latestUserMessageId(items: ChatItem[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.type === 'user' && !item.origin) return item.id;
  }
  return null;
}

/**
 * One step through the sent messages. `index` null: not browsing them. Back from there
 * starts at the newest; forward past the newest leaves the list, which gives null.
 */
export function stepHistory(count: number, index: number | null, step: -1 | 1): number | null {
  if (count === 0) return null;
  if (index === null) return step === -1 ? count - 1 : null;
  const next = index + step;
  if (next < 0) return 0;
  return next >= count ? null : next;
}

/** What the chat sends the agent when the user keeps an offered topic here: it carries on and does not offer it again. */
export const keepItHereMessage = (title: string) => `Keep it here: we stay on "${title}" in this chat.`;
/** What the chat sends the agent when the user puts a proposed sort off: no new proposal before the next compaction. */
export const SORT_LATER_MESSAGE = 'Later: no sort now.';

/** Whether a sent message is one of the pane's own commands (PANE_COMMANDS), e.g. "/split". */
export const isPaneCommand = (text: string, name: string) => text.trim() === `/${name}`;

/** Commands the chat pane handles itself (ChatPane onSend), listed before the agent's own. */
export const PANE_COMMANDS: CommandInfo[] = [
  { name: 'split', description: 'Split the latest topic off into a task and a session of its own', argumentHint: '', aliases: [] },
];

/** The pane's command for a runtime with the `rewind` feature. */
export const REWIND_COMMAND: CommandInfo = { name: 'rewind', description: 'Go back to before a message you sent: the conversation, the files, or both', argumentHint: '', aliases: [] };

/** The pane's commands and the agent's, each name once; `rewind`: the runtime rewinds, so /rewind is one of them. */
export function withPaneCommands(commands: CommandInfo[], rewind: boolean): CommandInfo[] {
  const pane = rewind ? [...PANE_COMMANDS, REWIND_COMMAND] : PANE_COMMANDS;
  return [...pane, ...commands.filter((c) => !pane.some((p) => p.name === c.name))];
}

/** Whether the session's runtime offers this. */
export function hasFeature(state: Pick<ChatState, 'features'>, feature: RuntimeFeature): boolean {
  return state.features.includes(feature);
}

/** The mode Shift+Tab goes to: the next one that takes part in the cycle; null when there is none. */
export function nextCycleMode(modes: ModeOption[], current: string | null): string | null {
  const index = modes.findIndex((option) => option.id === current);
  for (let step = 1; step <= modes.length; step += 1) {
    const next = modes[(index + step + modes.length) % modes.length];
    if (next && next.cycle !== false && next.id !== current) return next.id;
  }
  return null;
}

/** The efforts the current model takes, and the one it runs with now; null when there is nothing to choose. */
export function effortChoice(state: Pick<ChatState, 'model' | 'models' | 'effort' | 'features'>): { options: EffortOption[]; current: string | null; isDefault: boolean } | null {
  if (!hasFeature(state, 'reasoningEffort')) return null;
  const model = currentModelOption(state) ?? state.models[0] ?? null;
  const options = model?.efforts ?? [];
  if (options.length === 0) return null;
  const chosen = state.effort && options.some((option) => option.id === state.effort) ? state.effort : null;
  return { options, current: chosen ?? model?.defaultEffort ?? null, isDefault: chosen === null };
}

/** The commands a draft is asking for: only while it is a bare `/word`. Name matches first, in the list's order. */
export function matchCommands(commands: CommandInfo[], draft: string): CommandInfo[] {
  const typed = /^\/(\S*)$/.exec(draft)?.[1];
  if (typed === undefined) return [];
  const query = typed.toLowerCase();
  const rank = (command: CommandInfo): number => {
    const name = command.name.toLowerCase();
    if (name.startsWith(query)) return 0;
    if (command.aliases.some((alias) => alias.toLowerCase().startsWith(query))) return 1;
    return name.includes(query) ? 2 : 3;
  };
  return commands
    .map((command) => ({ command, rank: rank(command) }))
    .filter(({ rank: r }) => r < 3)
    .sort((a, b) => a.rank - b.rank)
    .map(({ command }) => command);
}

/** The option a session's model shows as: several can stand for one model, the first one speaks. */
export function currentModelOption(state: Pick<ChatState, 'model' | 'models'>): ModelOption | null {
  return state.models.find((option) => option.id === state.model || option.resolved === state.model) ?? null;
}

/** The status line above the input; null when there is nothing to say. */
export function statusLine(state: ChatState): string | null {
  if (state.items.some((item) => (item.type === 'permission' || item.type === 'question') && item.outcome === null)) {
    return 'Waiting for your answer';
  }
  if (state.activity === 'waiting') return 'Waiting for your answer';
  if (state.process === 'starting') return 'Starting session…';
  if (state.activity === 'working') return 'Working…';
  if (state.failed) return 'The last turn failed';
  // An empty new session has nothing that stopped.
  if (state.process === 'stopped' && state.items.length > 0) return 'Session stopped. It starts when you send a message.';
  return null;
}
