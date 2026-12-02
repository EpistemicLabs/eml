import type { EmlApi } from '@engramprotocol/mcp-server'
import { brainIdFromProjectId } from '../project-registry.js'

/**
 * The task a schedule without one gets. makeRoutineTask is the one way such a schedule gets its task: the migration
 * of the jobs of before brain schema 24 uses it (application/job-migration.ts), and the schedule tool for a schedule
 * made without a task (application/jobs.ts).
 */

/** What a routine's task is made from: a name people read, what a run does, and an id that tells two of one name apart. */
export interface Routine { id: string; name: string; prompt: string }

/** The task a schedule without one gets: its title names it, so a run that is retried finds the task it made before. */
export const routineTitle = (routine: Pick<Routine, 'id' | 'name'>) =>
  `routine-${routine.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)}-${routine.id.slice(0, 8)}`

/**
 * The task of a routine as the brain gets it; null when `projectId` is no project of the brain (a task belongs to one).
 * Its text is the whole prompt: the brain sets no limit on a task's text (packages/core/src/fields.ts limits a task's
 * fields, such as display_title, never the content), so nothing of a long prompt of a version 1 job is cut. The
 * schedule tool limits its own prompt before it comes here (application/jobs.ts).
 */
export function routineTask(routine: Routine, projectId: string | null, owner: string): { title: string; display_title: string; content: string; scope: string; status: 'active'; assignee_ids: string[] } | null {
  const brainProject = projectId ? brainIdFromProjectId(projectId) : null
  if (!brainProject) return null
  return {
    title: routineTitle(routine),
    display_title: routine.name.slice(0, 80),
    content: routine.prompt,
    scope: `project.${brainProject}`,
    status: 'active',
    assignee_ids: [owner],
  }
}

/** Make the routine's task, or find the one an earlier try made (by its title); `made` says which. */
export async function makeRoutineTask(brain: Pick<EmlApi, 'get' | 'post'>, task: NonNullable<ReturnType<typeof routineTask>>): Promise<{ id: string; made: boolean }> {
  const before = await brain.get('/list', { type: 'task', title: task.title, limit: 1 }) as { engrams?: Array<{ id: string }> }
  if (before.engrams?.[0]) return { id: before.engrams[0].id, made: false }
  const made = await brain.post('/engram/task', task) as { id: string }
  return { id: made.id, made: true }
}
