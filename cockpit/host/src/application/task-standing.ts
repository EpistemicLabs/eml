import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace, BrainSpaces } from '../brain-space.js'
import type { ScheduleFields } from '../domain/task-mode.js'
import { JOB_LIMITS } from '../domain/job.js'
import { runComingAt, type ScheduleFacts } from '../domain/task-schedule.js'
import { waitsOf } from '../domain/task-waits.js'
import type { TaskStanding, TurnContext } from '../domain/turn-end.js'
import type { SessionLedger } from '../session-ledger.js'
import { comesBack, otherSessionOn, type JobFacts } from './next-step.js'

/**
 * Where a session's task stands as its turn ends without a call (domain/turn-end.ts TaskStanding): the chat reminds a
 * session someone has open only when its task is left with nobody's move (chat-bridge.ts onTurnEnding). One read of the
 * task: open or not, its waits on anyone, whether another session holds it (application/next-step.ts otherSessionOn),
 * whether something brings it back as the next-step check's job trigger counts it (application/next-step.ts comesBack),
 * and its open steps with their cover as the board last read them.
 *
 * No task, a project lead's session, or a task that cannot be read: null, and the chat leaves the stop alone.
 */
export interface TaskStandingDeps {
  ledger: Pick<SessionLedger, 'get' | 'list'>
  spaces: Pick<BrainSpaces, 'resolve'>
  brain(space: BrainSpace): Pick<EmlApi, 'get'> | null
  /** What this cockpit's record of the task says (domain/job.ts). */
  jobsOf(taskId: string): JobFacts[]
  /** The session is in a turn now: another session on the task that works on it holds it. */
  working(sessionId: string): boolean
  /** What this cockpit's record of the task says of its schedule: the cursor and the wake-up it fired (domain/job.ts). */
  scheduleFacts?(taskId: string): ScheduleFacts
  /** The task's open steps and whether each is covered, from the task board (TaskBoard.stepsOf); null for none. */
  stepsOf?(taskId: string): TurnContext['steps'] | null
  now?: () => Date
}

interface Task {
  id?: string
  status?: string
  properties?: { schedule?: ScheduleFields | null; waits?: unknown; waiting_on?: unknown }
}

export interface TaskStandings {
  /** Never throws. */
  of(sessionId: string): Promise<TaskStanding | null>
}

export function createTaskStanding(deps: TaskStandingDeps): TaskStandings {
  const now = () => deps.now?.() ?? new Date()
  return {
    async of(sessionId) {
      try {
        const entry = deps.ledger.get(sessionId)
        if (!entry?.taskId || entry.leadOf) return null
        const brain = deps.brain(deps.spaces.resolve(entry.spaceId))
        if (!brain) return null
        const task = await brain.get(`/engram/${encodeURIComponent(entry.taskId)}`) as Task
        if (!task?.id) return null
        const nextRunAt = runComingAt(task.properties?.schedule, deps.scheduleFacts?.(task.id) ?? {}, now().getTime(), JOB_LIMITS.lateLimitMs)
        const steps = deps.stepsOf?.(task.id) ?? null
        return {
          open: task.status === 'planned' || task.status === 'active',
          waits: waitsOf(task.properties).length,
          nextRun: comesBack({ nextRunAt, jobs: deps.jobsOf(task.id) }),
          otherSession: otherSessionOn(deps.ledger.list(), { sessionId, taskId: task.id }, deps.working),
          ...(steps ? { steps } : {}),
        }
      } catch {
        return null
      }
    },
  }
}
