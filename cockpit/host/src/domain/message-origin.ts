/**
 * Who wrote a message in a session's chat. The caller that sends it says so; it is never read from the text, which
 * anyone could type. Domain layer: no I/O.
 *
 * `user`: the user's own words, wherever they wrote them (chat, Inbox, board), also where the page adds a line to them. Everything else shows as a system line:
 * brief (the first prompt, or a task's prompt for a session that goes on), session (another session), outside (a
 * service with a message token), slack (answers in a thread), whatsapp (messages in a chat), schedule (a run of the task's schedule), reminder (its
 * turn ended without saying how it stands, or it is about to stop), hand_back (the task's last step closed), restart (the
 * host cut off its turn), notice (anything else the cockpit tells it).
 */
export const COCKPIT_KINDS = ['brief', 'session', 'outside', 'slack', 'whatsapp', 'schedule', 'reminder', 'hand_back', 'restart', 'notice'] as const
export type CockpitKind = (typeof COCKPIT_KINDS)[number]
export type MessageOrigin = 'user' | CockpitKind

/** What a message the user did not write carries; `at` is epoch ms. */
export interface CockpitMark {
  kind: CockpitKind
  at: number
}

/** A kind from a stored row: one this version does not know is still not the user's. */
export const cockpitKindOf = (value: unknown): CockpitKind => (isCockpitKind(value) ? value : 'notice')

export const isCockpitKind = (value: unknown): value is CockpitKind => (COCKPIT_KINDS as readonly unknown[]).includes(value)
