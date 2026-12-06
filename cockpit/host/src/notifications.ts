/**
 * How the cockpit tells its user something when they are not looking: a job's
 * run that needs them, a run that failed, a job that paused itself. Everything
 * that tells goes through a Notifier; web push to the phone becomes its
 * implementation. Inside the cockpit the review section shows the same through
 * the sessions' own state (Needs you, Check this), so there is no feed here.
 */

/** contact: messages from a number no task holds (a WhatsApp chat). */
export type NotificationKind = 'review' | 'question' | 'failed' | 'done' | 'missed' | 'paused' | 'contact'

export interface NotificationInput {
  kind: NotificationKind
  /** One line: the job's or session's name. */
  title: string
  /** What happened, as the user reads it. */
  body: string
  jobId: string | null
  /** The session that has the result, if any. */
  sessionId: string | null
  /** The brain space it belongs to; null = main. */
  spaceId: string | null
  /** The project's name, when the producer knows it. */
  project?: string
  /** What the notice is about when it is no session or job (a contact): a newer notice about it replaces this one. */
  tag?: string
}

export interface Notifier {
  notify(input: NotificationInput): void
}
