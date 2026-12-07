// The empty pane's lists, kept apart from the screen so they can be tested: what "Continue a session" holds.
import type { AllSession } from '@/components/sidebar/allSessions';

const activityOf = (s: Pick<AllSession, 'lastActivity' | 'createdAt'>) => s.lastActivity ?? s.createdAt ?? '';

/** The newest sessions of the space, for "Continue a session". */
export function recentSessions(sessions: AllSession[], spaceId: string, count: number): AllSession[] {
  return sessions.filter((s) => s.spaceId === spaceId && !s.archivedAt).sort((a, b) => activityOf(b).localeCompare(activityOf(a))).slice(0, count);
}

/** A session that asks the viewer something. */
export const asksYou = (session: AllSession) => session.attention?.kind === 'question' || session.attention?.kind === 'failed';
