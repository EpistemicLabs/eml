// Invite a friend and "Do you like EML?": the account's referral through the host
// (GET /api/account/referral, which answers only the cockpit page), the link sent by email, the like prompt's
// answers sent as feedback, and when that prompt shows. The account session never reaches the page.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { brainGet, brainPost, ApiError } from '@/lib/api';
import { postToHost } from '@/lib/host-error';
import { followUpTitle } from '@/lib/queries';
import { newOpId, startTaskSession, type Board, type StartOutcome } from '@/lib/task-board';
import type { LikePromptDismissal } from '@/components/settings/types/types';

/** GET /api/account/referral (host account.ts Referral). */
export interface Referral {
  code: string;
  link: string;
  quota: number;
  left: number;
  joined: Array<{ email: string; joined_at: string }>;
  feedback_answered: boolean;
}

export const REFERRAL_KEY = ['account-referral'] as const;

/** The referral, or null when there is none to show: not signed in, or the account service did not answer. */
export async function fetchReferral(signal?: AbortSignal): Promise<Referral | null> {
  try {
    const res = await fetch('/api/account/referral', { headers: { Accept: 'application/json' }, signal });
    return res.ok ? ((await res.json()) as Referral) : null;
  } catch {
    return null;
  }
}

/** The referral as the sidebar and the dialog share it. */
export function useReferral() {
  return useQuery({ queryKey: REFERRAL_KEY, queryFn: ({ signal }) => fetchReferral(signal), staleTime: 5 * 60_000, networkMode: 'always' });
}

export type Sent = { ok: true } | { ok: false; message: string };

async function postAccount(path: string, body: unknown): Promise<Sent> {
  const posted = await postToHost(path, body);
  return posted.ok ? { ok: true } : posted;
}

/** Mails the invite link; `opId` makes Send again after a lost answer the same send. */
export const sendInvite = (email: string, opId: string): Promise<Sent> => postAccount('/api/account/referral/send', { email, opId });

/** A help request from Settings › Help, as feedback to the makers of EML; `diagnostics` the versions, when the user adds them. */
export const sendHelp = (text: string, diagnostics: string | null, opId: string): Promise<Sent> =>
  postAccount('/api/account/feedback', { kind: 'feedback', text, ...(diagnostics ? { diagnostics } : {}), opId });

/** The like prompt's answer, as feedback to the makers of EML. */
export const sendLike = (kind: 'like' | 'dislike', opId: string = newOpId()): Promise<Sent> => postAccount('/api/account/feedback', { kind, opId });

// ---- when "Do you like EML?" shows ----

/** The prompt shows from the third resolved task on. */
export const LIKE_PROMPT_AFTER = 3;
/** After a first ×, it comes back once this many days later; after a second, never. */
export const LIKE_PROMPT_AGAIN_DAYS = 30;
const DAY_MS = 86_400_000;

/** The resolved tasks the page has: the board's own and the closed ones it keeps, each once. */
export function resolvedTasks(board: Pick<Board, 'tasks' | 'closed'>): number {
  const seen = new Set<string>();
  for (const t of [...board.tasks, ...(board.closed ?? [])]) if (t.status === 'resolved') seen.add(`${t.spaceId}/${t.id}`);
  return seen.size;
}

/** Whether "Do you like EML?" stands in place of the invite row. */
export function likePromptDue(input: { resolved: number; answered: boolean; dismissal: LikePromptDismissal | null; now: number }): boolean {
  if (input.answered || input.resolved < LIKE_PROMPT_AFTER) return false;
  const { dismissal } = input;
  if (!dismissal) return true;
  if (dismissal.dismissCount >= 2) return false;
  const at = Date.parse(dismissal.dismissedAt);
  return Number.isNaN(at) || input.now - at > LIKE_PROMPT_AGAIN_DAYS * DAY_MS;
}

/** × on the prompt: one more dismissal, now. */
export const dismissed = (before: LikePromptDismissal | null, now: number): LikePromptDismissal =>
  ({ dismissedAt: new Date(now).toISOString(), dismissCount: (before?.dismissCount ?? 0) + 1 });

/** Marks the prompt answered in the page at once; the next read of the referral says the same. */
export function useAnswered(): () => void {
  const client = useQueryClient();
  return useCallback(() => {
    client.setQueryData<Referral | null>(REFERRAL_KEY, (old) => (old ? { ...old, feedback_answered: true } : old));
  }, [client]);
}

// ---- 👎: a "Feedback to EML" task in the user's own space ----

/** The brain project the feedback tasks go into, in the user's own space. */
// Brain schema 28: a mission needs a KPI and a mode — this one grows with every report that reaches the makers.
export const FEEDBACK_PROJECT = { id: 'eml-feedback', name: 'EML feedback', goal: 'Tell the makers of EML what is missing.', kpi: { label: 'Reports sent', start: 0, value: 0, target: 1 }, mode: 'grows' };
export const FEEDBACK_TASK_TITLE = 'Feedback to EML';
export const FEEDBACK_PROMPT = 'Use the report-issue skill. I answered 👎 to "Do you like EML?" in the cockpit: start by asking me what is missing for me, then collect my feedback and send it to the makers of EML once I approved the draft.';

/**
 * Creates the "Feedback to EML" task in the user's own space and starts its session there, with the prompt that
 * opens the report-issue skill (POST /api/v1/tasks/<id>/start, as Advance task does). The project is made the
 * first time.
 */
export async function startFeedbackTask(space: string, viewer: string): Promise<StartOutcome> {
  try {
    await brainGet(`/mission/${FEEDBACK_PROJECT.id}`, undefined, space).catch(async (err: unknown) => {
      if (!(err instanceof ApiError) || err.status !== 404) throw err;
      await brainPost('/object/mission', { ...FEEDBACK_PROJECT, status: 'active' }, space);
    });
    const task = await brainPost<{ id: string }>('/engram/task', {
      title: followUpTitle(FEEDBACK_TASK_TITLE),
      display_title: FEEDBACK_TASK_TITLE,
      content: 'The user answered 👎 to "Do you like EML?" in the cockpit. Find out what is missing for them and send it to the makers of EML (report-issue skill, send_feedback).',
      scope: `mission.${FEEDBACK_PROJECT.id}`,
      assignee_ids: [viewer],
      origin: 'cockpit-like-prompt',
    }, space);
    return await startTaskSession({ id: task.id, spaceId: space }, { prompt: FEEDBACK_PROMPT, promptByUser: true, title: FEEDBACK_TASK_TITLE });
  } catch (err) {
    return { kind: 'refused', message: `The feedback task could not be made: ${(err as Error).message}` };
  }
}
