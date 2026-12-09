import { ownerOf, runsHere, type OwnedTask } from './task-owner.js'
import { requestOpen, type ModeFields, type ScheduleFields } from './task-mode.js'
import { mostUrgent, taskParked, waitsOf } from './task-waits.js'
import { waitKind } from './task-turn.js'

/**
 * Whether the runner (application/task-runner.ts) starts an autonomous task now, and if not, why. The runner and the
 * task board both ask this one function, so the board never says "next in line" for a task the runner skips.
 *
 * The checks come in the order a person needs the reason: something that is not runner work at all first, then a
 * parked task, a wait on someone, a hold, its depends_on steps, then that the task runs on another member's cockpit (this
 * cockpit's cap says nothing about it), the cap, and last a task outside a project and the space. Every check has to pass for a
 * start, so the order only picks which reason is named.
 */

/** At most this many steps of one parent hold a slot at the same time. */
export const MAX_RUNNING = 5
/** At most this many standalone tasks (no parent, autonomous) hold a slot per space at the same time. */
export const MAX_STANDALONE = 8

/**
 * How long a task the runner just started holds its slot without a working session: its session may not be in its
 * first turn yet, and the runner must not start a sixth task in that gap.
 */
export const START_GRACE_MS = 60 * 1000

/** What a task's slot reads beside the task: whether a session works on it right now, and when its newest run started. */
export interface SlotFacts {
  /** One of this cockpit's sessions on it is in a turn, or another cockpit's run on it is working (domain/runs.ts). */
  working: boolean
  /** When the newest run on it started (epoch ms), or null. */
  startedAt: number | null
}

/**
 * Whether a task takes one of the runner's MAX_RUNNING slots. The runner and the task board both count with it, so
 * the board's "n of 5" is the runner's. A slot is an agent at work for this cockpit: an active task this cockpit runs
 * (domain/task-owner.ts runsHere) with a working session, or one whose run started within START_GRACE_MS. A task that
 * waits on an answer or a review, waits on its schedule's next run, or belongs to another member holds none.
 */
export function holdsSlot(task: OwnedTask & { status: string }, facts: SlotFacts, here: { shared: boolean | null; me: string; now: number }): boolean {
  if (task.status !== 'active' || !runsHere(here.shared, task, here.me)) return false
  return facts.working || (facts.startedAt !== null && here.now - facts.startedAt < START_GRACE_MS)
}

/** The newest of several start times (epoch ms or ISO strings), or null when none is known. */
export function newestStart(...starts: Array<number | string | null | undefined>): number | null {
  const ms = starts.map((at) => (typeof at === 'string' ? Date.parse(at) : at ?? NaN)).filter(Number.isFinite)
  return ms.length ? Math.max(...ms) : null
}

/** A task in the space's standalone cap group: no parent, and autonomous (steps count per parent). */
export const isStandaloneRunnerTask = (task: { parent_id?: string | null; properties?: { mode?: string } | null }): boolean =>
  !task.parent_id && task.properties?.mode === 'autonomous'

/** A task one of the runner's checks reads: the task and its depends_on steps as the brain has them. */
export interface GateTask extends OwnedTask {
  id: string
  status: string
  scope: string
  title?: string | null
  properties?: (OwnedTask['properties'] & ModeFields & {
    schedule?: ScheduleFields | null
    display_title?: string
    waiting_on?: { who?: string; kind?: string; why?: string } | Record<string, string>
    waits?: unknown
  }) | null
}

export interface GateInput {
  task: GateTask
  /**
   * The task's parent; undefined when it has none. Only its cap group: a started step runs whatever its parent's status
   * (decision runner-starts-steps-regardless-of-parent).
   */
  parentId?: string
  /** Its depends_on steps in order; null for one the brain could not give. */
  deps: Array<{ id: string; task: GateTask | null }>
  /** Tasks in its cap group (its parent's steps, or the space's standalone autonomous tasks) that hold a slot (holdsSlot). */
  running: number
  /** In a shared space (or one whose sharing is not confirmed yet), each member's cockpit starts only its member's tasks. */
  shared: boolean | null
  /** This cockpit's member. */
  me: string
  /** A session works on it already. */
  busy?: boolean
  /** Its switch to autonomous can still be undone, or the owner works on it with the agent (with you, in a desk). */
  held?: boolean
  /** Its schedule has a run coming up that will start it: a time ahead, one due now, or a run waiting to start (domain/task-schedule.ts runComingAt). */
  scheduled?: boolean
  /** When the newest run on the task started (any state), or null: a request is open while no run started after it. */
  lastRunStartedAt?: string | null
  /** The time the gate is read at (epoch ms): a task parked until then does not start. */
  now?: number
}

export type RunnerBlock =
  /** Not runner work: closed, not autonomous, or no open request (domain/task-mode.ts). */
  | { kind: 'not_runner_work' }
  /** Its owner parked it: nothing runs on it until it comes back, whatever it waits on. */
  | { kind: 'parked' }
  | { kind: 'waiting'; who: string }
  | { kind: 'scheduled' }
  | { kind: 'held' }
  | { kind: 'busy' }
  /** The first of its depends_on steps that is not resolved (status null: the brain could not give it); `more` others wait too. */
  | { kind: 'depends'; stepId: string; title: string | null; status: string | null; more: number }
  | { kind: 'cap'; running: number; max: number; standalone: boolean }
  /** It is in neither a project nor the space (scope global), so there is nowhere to start its session. */
  | { kind: 'no_project'; scope: string }
  /** In a shared space the owner's cockpit starts it, not this one. */
  | { kind: 'other_member'; owner: string | null }

const nameOf = (t: GateTask) => t.properties?.display_title ?? t.title ?? null

/** Null when the runner starts the task now; else the first reason it does not. */
export function runnerBlock(input: GateInput): RunnerBlock | null {
  const { task } = input
  const props = task.properties ?? {}
  if (!requestOpen(task, input.lastRunStartedAt ?? null)) return { kind: 'not_runner_work' }
  if (taskParked(props, input.now ?? Date.now())) return { kind: 'parked' }
  // A wait on someone outside does not hold an open request back: the agent is not waiting for an answer it needs to
  // start, and the request is someone's explicit word to start it (setting it autonomous, eml_track_task start, a task
  // created autonomous). Any other wait (a question, a go, a do, a review) still does: its answer comes first.
  const who = mostUrgent(waitsOf(props).filter((w) => waitKind(w) !== 'outside'))?.who
  if (who) return { kind: 'waiting', who }
  if (input.scheduled) return { kind: 'scheduled' }
  if (input.held) return { kind: 'held' }
  if (input.busy) return { kind: 'busy' }
  const open = input.deps.filter((d) => d.task?.status !== 'resolved')
  if (open.length > 0) {
    const first = open[0]
    return { kind: 'depends', stepId: first.id, title: first.task ? nameOf(first.task) : null, status: first.task?.status ?? null, more: open.length - 1 }
  }
  if (!runsHere(input.shared, task, input.me)) return { kind: 'other_member', owner: ownerOf(task) }
  const max = input.parentId === undefined ? MAX_STANDALONE : MAX_RUNNING
  if (input.running >= max) return { kind: 'cap', running: input.running, max, standalone: input.parentId === undefined }
  // A task of the space (scope global) runs in the space's own folder (decision space-level-tasks-allowed).
  if (!task.scope.startsWith('project.') && task.scope !== 'global') return { kind: 'no_project', scope: task.scope }
  return null
}
