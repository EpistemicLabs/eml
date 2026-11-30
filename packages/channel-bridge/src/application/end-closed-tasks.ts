import type { DispatchAnswersDeps } from './dispatch-answers'

/** The most tasks the cockpit answers for in one request. */
export const TASKS_PER_REQUEST = 500

/** Ends the links of tasks that were closed meanwhile, so their threads are watched no longer and their text goes in time. */
export async function endClosedTasks(deps: DispatchAnswersDeps): Promise<number> {
  const bySpace = new Map<string, Set<string>>()
  for (const link of await deps.threads.openLinks()) bySpace.set(link.space, (bySpace.get(link.space) ?? new Set()).add(link.taskId))
  let ended = 0
  for (const [space, taskIds] of bySpace) {
    const ids = [...taskIds]
    for (let from = 0; from < ids.length; from += TASKS_PER_REQUEST) {
      for (const taskId of (await deps.tasks.closedTasks(space, ids.slice(from, from + TASKS_PER_REQUEST))) ?? []) {
        await deps.threads.endTask(taskId, deps.clock.now())
        ended += 1
      }
    }
  }
  return ended
}
