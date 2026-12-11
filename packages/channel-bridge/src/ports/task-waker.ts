/**
 * delivered  a session of the task has it
 * retry      not now; the same request may be sent again
 * closed     the task is closed, so nothing wakes it any more
 * refused    no task here by that id; retrying cannot help
 */
export type TaskWakeOutcome = 'delivered' | 'retry' | 'closed' | 'refused'

export interface TaskWakeRequest {
  taskId: string
  space: string
  /** The session to wake first; '' when no session wrote for the task (a person added the chat to it). */
  sessionId: string
  /** Where the answers came from: the cockpit words its system line by it. */
  channel: 'slack' | 'whatsapp'
  text: string
  /** The same key twice is the same wake. */
  idempotencyKey: string
}

/** The cockpit wakes a task's session, also a task that has no job. */
export interface TaskWaker {
  wakeTask(request: TaskWakeRequest): Promise<TaskWakeOutcome>
  /** Which of these tasks of the space are closed; null while that cannot be said. */
  closedTasks(space: string, taskIds: string[]): Promise<string[] | null>
}
