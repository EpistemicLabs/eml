/**
 * A task's agent and mode (brain schema 27, decision task-agent-and-mode-fields).
 *
 *   agent        the agent that works on the task, one of its owner's agents; shown in either mode
 *   mode         autonomous (the agent works on its own: the runner starts it, it stops at the checkpoint) ·
 *                with_you (it works with its owner in the chat); absent reads as with_you
 *   checkpoint   where an autonomous agent stops for its owner
 *   requested_at the runner's trigger: a request is open while no run on the task started at or after it
 *
 * Core settles them on every write: setting autonomous gives the task its checkpoint and a request (unless it runs on
 * its schedule), with_you clears the request. The task's schedule is its own field: who works on a task and when
 * someone looks again are separate, and a change of mode leaves its schedule alone.
 */

/**
 * The task's schedule (a task field of its own, domain/task-schedule.ts): repeating times and at most one wake-up,
 * which names who it is for. The keys in the order the brain stores them; at least one of crons
 * and at.
 */
export interface ScheduleFields {
  /** Repeating times, five-field cron each: 1 to 10, no duplicates. */
  crons?: string[]
  /** The one wake-up (ISO). */
  at?: string
  /** The wake-up's reason, what to do then; only with at. */
  why?: string
  /**
   * Who the wake-up is for, a handle; only with at. An agent's wake-up is a run of it on the task; a person's is a
   * reminder: a do-ask in their Inbox (application/job-runner.ts).
   */
  by?: string
  /** The session that set the wake-up; only with at. */
  by_session?: string
  /** The IANA zone the crons are read in. */
  time_zone?: string
  /** The whole schedule is paused. */
  paused?: boolean
  /**
   * The end of the repeating times (ISO): none of them fires after it. The wake-up is independent of it and fires at
   * its own time, before the end or after it (domain/task-schedule.ts dueOf).
   */
  ends_at?: string
}

export type TaskMode = 'autonomous' | 'with_you'

export interface ModeFields {
  agent?: string
  mode?: string
  checkpoint?: string
  requested_at?: string
}

export interface ModedTask {
  status: string
  properties?: (ModeFields & { schedule?: ScheduleFields | null }) | null
}

const OPEN = new Set(['planned', 'active'])

/** The task's mode: autonomous only when it says so. */
export const modeOf = (task: { properties?: { mode?: string } | null }): TaskMode =>
  (task.properties?.mode === 'autonomous' ? 'autonomous' : 'with_you')

/** The task's agent works on it on its own. */
export const isAutonomous = (task: { properties?: { mode?: string } | null }): boolean => modeOf(task) === 'autonomous'

/**
 * Where an autonomous agent stops for its owner: the brain's checkpoint field, called its autonomy level in every text
 * (decision task-checkpoint-named-autonomy-level): the higher the level, the more the agent does on its own.
 */
export type Approval = 'before' | 'after' | 'none'
export const AUTONOMY_LEVEL: Readonly<Record<Approval, number>> = { before: 1, after: 2, none: 3 }

/** "autonomy level 2 (checkpoint after)": how a text names a checkpoint; an unknown value as it is. */
export const autonomyName = (checkpoint: string): string => {
  const level = AUTONOMY_LEVEL[checkpoint as Approval]
  return level ? `autonomy level ${level} (checkpoint ${checkpoint})` : `checkpoint ${checkpoint}`
}

/**
 * How a session works on the task when its owner is not at hand (the runner, a run of its schedule, an answer from a
 * channel, a continued session): the one place this is decided. Autonomous: by the task's checkpoint (after when it
 * names none). With you: the owner works on it with the agent, so the agent plans first and asks before acting.
 */
export function approvalOf(task: { properties?: { mode?: string; checkpoint?: string } | null }): Approval {
  if (!isAutonomous(task)) return 'before'
  const checkpoint = task.properties?.checkpoint
  return checkpoint === 'before' || checkpoint === 'none' ? checkpoint : 'after'
}

/** The checkpoint that counts for the task's turns: the task's own while it is autonomous, none while it is with you. */
export const checkpointWhileAutonomous = (task: { properties?: { mode?: string; checkpoint?: string } | null }): string | undefined =>
  (isAutonomous(task) ? task.properties?.checkpoint : undefined)

/** The agent of the task (either mode), or undefined when it names none. */
export const taskAgentOf = (task: { properties?: { agent?: string } | null }): string | undefined =>
  (typeof task.properties?.agent === 'string' && task.properties.agent ? task.properties.agent : undefined)

/**
 * The runner has an open request to start the task: it is open and autonomous with an agent and a checkpoint, and no
 * run started at or after its request (`lastRunStartedAt`: when the newest run on it started, or null).
 */
export function requestOpen(task: ModedTask, lastRunStartedAt: string | null): boolean {
  if (!OPEN.has(task.status) || !isAutonomous(task)) return false
  const p = task.properties ?? {}
  if (!p.agent || !p.checkpoint || !p.requested_at) return false
  const requested = Date.parse(p.requested_at)
  const started = lastRunStartedAt ? Date.parse(lastRunStartedAt) : NaN
  return !Number.isFinite(started) || started < requested
}

/** The newest run's start per task, from GET /object/run?latest=… (newest first per task: the first one wins). */
export function lastStartsOf(objects: ReadonlyArray<Record<string, unknown>>): Map<string, string> {
  const starts = new Map<string, string>()
  for (const o of objects) {
    if (typeof o.task_id === 'string' && typeof o.started_at === 'string' && !starts.has(o.task_id)) starts.set(o.task_id, o.started_at)
  }
  return starts
}
