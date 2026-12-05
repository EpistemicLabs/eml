// The row above Settings: "Invite a friend · N left", or "Do you like EML?" in its
// place once the page has seen three resolved tasks, until it is answered (the account's feedback_answered) or put
// away with × (kept in this browser's cockpit settings: back once after 30 days, then never). Nothing without an
// account login.
import { useState } from 'react';

import { readSettings, writeSettings } from '@/components/settings/utils/settingsStorage';
import { tellOnDesk, tellStartProblem } from '@/components/command-palette/openTask';
import {
  dismissed, FEEDBACK_TASK_TITLE, likePromptDue, resolvedTasks, sendLike, startFeedbackTask, useAnswered, useReferral, type Referral,
} from '@/lib/referral';
import { useTaskBoard } from '@/lib/task-board';
import { useSpaces } from '@/stores/useSpaceStore';

export interface InviteRow {
  /** Null: no row at all (not signed in, or the referral could not be read). */
  referral: Referral | null;
  /** "Do you like EML?" stands in the row's place. */
  prompt: boolean;
  busy: boolean;
  /** 👍: a like, then the invite dialog. */
  like(): void;
  /** 👎: a dislike, then a "Feedback to EML" task whose session asks what is missing. */
  dislike(): void;
  /** ×: not now. */
  dismiss(): void;
}

export function useInviteRow(openInvite: () => void): InviteRow {
  const referral = useReferral().data ?? null;
  const board = useTaskBoard().data;
  const own = useSpaces().find((s) => s.main);
  const answered = useAnswered();
  const [dismissal, setDismissal] = useState(() => readSettings().likePrompt ?? null);
  const [busy, setBusy] = useState(false);

  const prompt = Boolean(referral && board) && likePromptDue({
    resolved: board ? resolvedTasks(board) : 0, answered: referral?.feedback_answered ?? true, dismissal, now: Date.now(),
  });

  const answer = async (kind: 'like' | 'dislike'): Promise<boolean> => {
    setBusy(true);
    const sent = await sendLike(kind);
    setBusy(false);
    if (!sent.ok) { tellOnDesk(`Your answer was not sent: ${sent.message}`); return false; }
    answered();
    return true;
  };

  return {
    referral,
    prompt,
    busy,
    like: () => { void answer('like').then((ok) => { if (ok) openInvite(); }); },
    dislike: () => {
      void answer('dislike').then(async (ok) => {
        if (!ok) return;
        if (!own || !board) { tellOnDesk('Thanks. The feedback task could not be made: the cockpit has not loaded your space yet.'); return; }
        tellStartProblem(await startFeedbackTask(own.id, board.viewer), FEEDBACK_TASK_TITLE);
      });
    },
    dismiss: () => {
      const next = dismissed(dismissal, Date.now());
      writeSettings({ likePrompt: next });
      setDismissal(next);
    },
  };
}
