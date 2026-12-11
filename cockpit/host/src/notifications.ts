/**
 * How the cockpit tells its user something when they are not looking: a job's
 * run that needs them, a run that failed, a job that paused itself, temporary files
 * that take too much space or wait for the user's OK to be deleted. Everything
 * that tells goes through a Notifier; web push to the phone becomes its
 * implementation. Inside the cockpit the review section shows the same through
 * the sessions' own state (Needs you, Check this), so there is no feed here.
 */

/** contact: messages from a number no task holds (a WhatsApp chat). */
export type NotificationKind = 'review' | 'question' | 'failed' | 'done' | 'missed' | 'paused' | 'storage' | 'contact'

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
  /**
   * What it is about when it names no session or job: two notices of one kind with different keys are told apart, by
   * the repeat check and by the push service, which keeps only the newest message of one tag for an offline device.
   */
  key?: string
}

export interface Notifier {
  notify(input: NotificationInput): void
}
