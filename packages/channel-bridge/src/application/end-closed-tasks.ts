import type { DispatchAnswersDeps } from './dispatch-answers'

/** Ends the links of tasks that were closed meanwhile, so their threads are watched no longer and their text goes in time. */
export async function endClosedTasks(deps: DispatchAnswersDeps): Promise<number> {
  const bySpace = new Map<string, Set<string>>()
  for (const link of await deps.threads.openLinks()) bySpace.set(link.space, (bySpace.get(link.space) ?? new Set()).add(link.taskId))
  let ended = 0
  for (const [space, taskIds] of bySpace) {
    for (const taskId of (await deps.tasks.closedTasks(space, [...taskIds])) ?? []) {
      await deps.threads.endTask(taskId, deps.clock.now())
      ended += 1
    }
  }
  return ended
}
