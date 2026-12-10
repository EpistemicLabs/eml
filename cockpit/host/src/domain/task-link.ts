/**
 * How a new task relates to the task it came from, the one rule for a split off a session (domain/split.ts) and for
 * the New task window's create (application/task-commands.ts): spun off (its own task, linked to the one it came from
 * as its origin, derived_from), sub-task (under that task, which can't close before it) or unrelated (its own task, no
 * link; the journal says where it came up). Both journals say so.
 */

export type LinkRelation = 'spun' | 'sub' | 'unrelated'

export interface LinkPlan {
  /** A sub-task's parent: the task it came from. */
  parentId?: string
  /** Link the new task to the one it came from as its origin (derived_from). */
  originLink: boolean
  /** The new task's journal line, and the line for the task it came from. */
  journal: { created: string; source: string }
}

/**
 * `from`: the task the new one came from, with how its journal names it (a split adds the session it came up in).
 * `title`: the new task's name, for the line on the task it came from. `how`: a split off a session says "split off";
 * a task made in the New task window says what the owner made it as (a step, a follow-up).
 */
export function planLink(relation: LinkRelation, from: { taskId: string; label: string }, title: string, how: 'split' | 'create' = 'split'): LinkPlan {
  const made = how === 'create'
  if (relation === 'spun') return { originLink: true, journal: { created: made ? `Follow-up of ${from.label}.` : `Spun off from ${from.label}.`, source: `${title} was spun off here as its own task.` } }
  if (relation === 'sub') {
    return {
      parentId: from.taskId,
      originLink: false,
      journal: made
        ? { created: `A sub-task of ${from.label}.`, source: `${title} was added here as a sub-task; this task can't close before it.` }
        : { created: `Split off from ${from.label} as a sub-task.`, source: `${title} was split off here as a sub-task; this task can't close before it.` },
    }
  }
  return { originLink: false, journal: { created: `Came up in ${from.label}; not part of that task.`, source: `${title} came up here and moved to a task of its own.` } }
}
