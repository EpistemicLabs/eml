// What a session's row says about it: its state, its mark, the words for what it waits on.
// Pure, so the rules are tested without a browser.
import { count } from '@/lib/count';
import { agentLetter as letterOf } from '@/shared/view/ui/AgentTile';
import type { SpaceInfo } from '@/stores/useSpaceStore';
import type { TurnInfo, TurnState, WorkflowWait } from '@/stores/useTurnStateStore';
import type { ProjectSession } from '@/types/app';

/** A session as GET /api/sessions/all returns it. */
export type AllSession = ProjectSession & { spaceId: string; projectId?: string | null };

/** A worker waiting for free memory: it has no session yet (GET /api/sessions/all). */
export type QueuedWorker = { id: string; parentSessionId: string };

/** What a session's row says about it; null: nothing, it reads as a plain row. */
export type SessionMark = 'question' | 'failed' | 'waiting' | 'review' | 'result';


export const MARK_WORD: Record<SessionMark, string> = {
  question: 'Question',
  failed: 'Failed',
  waiting: 'Your move',
  review: 'Your move · review',
  result: 'New result',
};

/** Who a session of this space is, for a row or its letter: the agent's name (host sessionAgentName); without an agent bound the row falls back to the space. */
export const agentLabel = (space: SpaceInfo): string => space.agentName ?? space.name;

export const agentLetter = (space: SpaceInfo): string => letterOf(agentLabel(space));

/**
 * The turn state to show. The host keeps a session's last state after its
 * process ended, so an ended session counts as idle here.
 */
export function allSessionState(session: ProjectSession, turn: TurnInfo | undefined): TurnState {
  if (session.state === 'ended') return 'idle';
  return turn?.state ?? session.turnState ?? 'idle';
}

/** How far a workflow run's agents are: "3 agents running, 4 done"; a count of 0 is left out. */
export function workflowProgress(run: Pick<WorkflowWait, 'running' | 'done'>): string {
  return [run.running > 0 ? `${count(run.running, 'agent')} running` : '', run.done > 0 ? `${run.done} done` : ''].filter(Boolean).join(', ');
}

/**
 * What a working session waits for once its own turn is over: the subagents and workflow runs it
 * started ("Waiting for 2 subagents", "Waiting for review-changes · 3 agents running, 4 done",
 * "Waiting for 2 subagents and 1 workflow"); null while its own turn runs.
 */
export function waitingWord(turn: TurnInfo | undefined): string | null {
  if (turn?.state !== 'working') return null;
  const helpers = turn.helpers ?? 0;
  const workflows = turn.workflows ?? [];
  if (helpers > 0 && workflows.length > 0) return `Waiting for ${count(helpers, 'subagent')} and ${count(workflows.length, 'workflow')}`;
  if (helpers > 0) return `Waiting for ${count(helpers, 'subagent')}`;
  if (workflows.length > 1) return `Waiting for ${count(workflows.length, 'workflow')}`;
  if (workflows.length === 1) {
    const progress = workflowProgress(workflows[0]);
    return `Waiting for ${workflows[0].name}${progress ? ` · ${progress}` : ''}`;
  }
  return null;
}

/**
 * Its turn is over, nothing asks the user, and background commands it started still run: it goes on
 * when they finish. Display only; the session is not working.
 */
export function waitsForCommand(session: ProjectSession, turn: TurnInfo | undefined): boolean {
  if (!turn?.commands?.length) return false;
  const state = allSessionState(session, turn);
  if (state !== 'done') return false;
  const kind = session.attention?.kind;
  return kind !== 'question' && kind !== 'failed';
}

/** The words for the commands it waits for: "Waiting for a command", "Waiting for 2 commands". */
export function commandWord(turn: TurnInfo | undefined): string {
  const n = turn?.commands?.length ?? 0;
  return n > 1 ? `Waiting for ${n} commands` : 'Waiting for a command';
}

/** What a working session's dot says: its own turn may be over while helpers it started still run. */
export function workingWord(turn: TurnInfo | undefined): string {
  return waitingWord(turn) ?? 'Working';
}

/**
 * How the session stands for the user. The one model for every session: a request
 * stays until it is dealt with; a result without a request stays until someone has
 * seen it. What is saved holds after the process stopped.
 */
export function sessionMark(session: ProjectSession, turn: TurnInfo | undefined): SessionMark | null {
  const state = allSessionState(session, turn);
  if (state === 'working') return null;
  const kind = session.attention?.kind;
  if (kind === 'question' || kind === 'failed') return kind;
  if (state === 'waiting') return 'waiting';
  if (kind === 'review') return 'review';
  if (session.resultAt || (kind === 'done' && !isRead(session))) return 'result';
  return null;
}

/** Whether seeing it now would change anything: what makes the host worth telling. */
export function isUnseen(session: ProjectSession): boolean {
  return Boolean(session.resultAt) || (Boolean(session.attention) && !isRead(session));
}

/** Whether the user has opened it since it reported. Marks the row as read; it stays listed. */
export function isRead(session: ProjectSession): boolean {
  const { attention, readAt } = session;
  return Boolean(attention && readAt && readAt >= attention.at);
}
