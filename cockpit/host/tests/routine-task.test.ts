import { describe, it, expect } from 'vitest'
import { makeRoutineTask, routineTask, routineTitle } from '../src/application/routine-task.js'

function brainWith() {
  const posts: Array<{ path: string; body: Record<string, unknown> }> = []
  const tasks: Array<{ id: string; title: string }> = []
  const brain = {
    async get(path: string, query?: Record<string, unknown>) {
      if (path === '/list') return { engrams: tasks.filter((t) => t.title === query?.title) }
      throw new Error(`unexpected ${path}`)
    },
    async post(path: string, body: Record<string, unknown>) {
      posts.push({ path, body })
      const made = { id: `made-${tasks.length}`, title: body.title as string }
      tasks.push(made)
      return made
    },
  }
  return { brain, posts }
}

describe('the task of a routine', () => {
  it('a routine without a task gets one, named after it, and a retry finds it again instead of making a second', async () => {
    const w = brainWith()
    const routine = { id: 'job-1234567890', name: 'Daily brief', prompt: 'write the brief' }
    const task = routineTask(routine, 'bp-ops', 'member')!
    expect(task).toEqual({ title: routineTitle(routine), display_title: 'Daily brief', content: 'write the brief', scope: 'project.ops', status: 'active', assignee_ids: ['member'] })
    expect(task.title).toBe('routine-daily-brief-job-1234')
    // its text is the whole prompt: the brain sets no limit on a task's text
    expect(routineTask({ ...routine, prompt: 'x'.repeat(5000) }, 'bp-ops', 'member')!.content).toHaveLength(5000)
    // a task belongs to a project of the brain
    expect(routineTask(routine, null, 'member')).toBeNull()
    expect(routineTask(routine, 'some-folder', 'member')).toBeNull()

    expect(await makeRoutineTask(w.brain, task)).toEqual({ id: 'made-0', made: true })
    expect(w.posts).toEqual([{ path: '/engram/task', body: task }])
    // the answer never arrived: the retry finds the task by its title
    expect(await makeRoutineTask(w.brain, task)).toEqual({ id: 'made-0', made: false })
    expect(w.posts.filter((p) => p.path === '/engram/task')).toHaveLength(1)
  })
})
