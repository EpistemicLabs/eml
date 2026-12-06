import type { Job } from '../domain/job.js'
import type { ProviderId } from '../domain/agent-provider.js'
import { delegationOf } from '../domain/delegation.js'
import { nameOfTask, narrowedProfile } from '../domain/schedule-tool.js'
import { scheduleOf } from '../domain/task-schedule.js'
import type { SpawnRequest } from '../domain/spawn-request.js'
import type { ToolProfile } from '../domain/tool-profile.js'
import type { RunnerTask } from './job-runner.js'
import type { AnswerChannel } from './wake-for-answer.js'
import { stepPrompt } from './task-runner.js'

/** A session of the task as far as it decides who may get an answer. */
export interface AnswerSession { sessionId: string; linked: boolean }

/**
 * The task's sessions that may get text from outside: all of them, but of a limited task only those started for its
 * record, since only they run with its limits.
 */
export function answerSessions(sessions: readonly AnswerSession[], record: Pick<Job, 'limited'> | undefined): string[] {
  return sessions.filter((session) => record?.limited !== true || session.linked).map((session) => session.sessionId)
}

/**
 * The session that takes an answer when none of the task's does. It may use no more than the one that wrote in the
 * thread or chat and no more than the task's record allows, and it prepares without acting unless the task was handed over
 * with another checkpoint: an answer from a colleague is no order to act.
 */
export function answerSession(input: {
  id: string
  at: string
  task: RunnerTask
  text: string
  channel: AnswerChannel
  projectId: string
  /** Null: the main space. */
  spaceId: string | null
  record: Pick<Job, 'id' | 'limited' | 'provider' | 'toolProfile'> | undefined
  sender: { provider?: ProviderId | null; toolProfile?: ToolProfile | null } | undefined
}): SpawnRequest {
  const { task, record, sender } = input
  const name = nameOfTask(task)
  const provider = record?.provider ?? sender?.provider ?? null
  const toolProfile = narrowedProfile(record?.toolProfile ?? null, sender?.toolProfile ?? null, undefined)
  if (toolProfile === 'invalid') throw new Error('the tool limits of the session an answer starts cannot be read')
  const startedBy = input.channel === 'whatsapp' ? 'Someone wrote in a WhatsApp chat of this task: the cockpit' : 'Someone answered in a Slack thread of this task: the cockpit'
  const prompt = stepPrompt({ id: task.id, title: name, content: task.content ?? '', startedBy }, delegationOf(task)?.checkpoint ?? 'before')
  return {
    id: input.id, createdAt: input.at, projectId: input.projectId, prompt: `${prompt}\n\n${input.text}`, title: name.slice(0, 60),
    promptBy: input.channel, fromSessionId: null, origin: 'job', taskId: task.id,
    ...(record?.limited === true ? { jobId: record.id } : {}),
    ...(provider ? { provider } : {}),
    ...(toolProfile ? { toolProfile } : {}),
    ...(input.spaceId ? { spaceId: input.spaceId } : {}),
  }
}

/** Which of the tasks are closed. One that is gone counts as closed: nothing can wake it any more. */
export async function closedTasks(taskIds: readonly string[], task: (id: string) => Promise<{ status?: string | null } | null>, isOpen: (task: { status?: string | null }) => boolean): Promise<string[]> {
  const closed: string[] = []
  for (const id of taskIds) {
    const found = await task(id)
    if (!found || !isOpen(found)) closed.push(id)
  }
  return closed
}

/** What an answer waits for: the user's OK, the end of the cockpit's pause after failures, or the schedule's own pause. */
export function heldForAnswer(task: RunnerTask, record: Job | undefined, recordHeld: (record: Job) => boolean): boolean {
  return (record !== undefined && recordHeld(record)) || scheduleOf(task)?.paused === true
}

/**
 * The task a session's threads are linked to: of a session in a space known to be local. A session of a space that is
 * gone belongs to no other one, and a shared space's threads are nobody's.
 */
export function linkTarget<Space extends { id: string; shared: boolean | null }>(
  entry: { taskId: string | null; spaceId?: string | null } | undefined, spaces: { main: Space; get(id: string): Space | null | undefined },
): { taskId: string; space: string } | null {
  if (!entry?.taskId) return null
  const space = entry.spaceId ? spaces.get(entry.spaceId) : spaces.main
  return space?.shared === false ? { taskId: entry.taskId, space: space.id } : null
}
