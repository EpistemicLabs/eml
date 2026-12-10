import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-onboarding-test-'))
process.env.EML_COCKPIT_HOME = home

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10))
  expect(check()).toBe(true)
}

describe('startOnboarding', () => {
  let mods: typeof import('../src/onboarding.js') & typeof import('../src/project-registry.js') & typeof import('../src/spawn-queue.js')

  beforeAll(async () => {
    const onboarding = await import('../src/onboarding.js')
    const registry = await import('../src/project-registry.js')
    const queue = await import('../src/spawn-queue.js')
    mods = { ...onboarding, ...registry, ...queue }
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('makes the task and queues its session in the space folder only when Claude is ready, marks done on claim', async () => {
    writeFileSync(join(home, 'config'), JSON.stringify({ token: 't', onboarding: 'pending' }))
    const projects = new mods.ProjectRegistry(join(home, 'projects.json'), join(home, 'workspaces'))
    const spawns = new mods.SpawnQueue()
    let ready = false
    let tasks = 0
    // The brain is not there on the first try: the next round makes the task.
    let brainUp = false
    const ensureTask = async () => { if (!brainUp) { brainUp = true; throw new Error('brain starting') } tasks++; return 'task-1' }
    const stop = mods.startOnboarding({ projects, spawns, spaceName: 'Main', isClaudeReady: async () => ready, ensureTask, pollMs: 5 })

    // Not signed in yet: no task, no session, no folder.
    await new Promise((r) => setTimeout(r, 30))
    expect(spawns.list()).toHaveLength(0)
    expect(tasks).toBe(0)
    expect(projects.list()).toHaveLength(0)

    ready = true
    await until(() => spawns.list().length === 1)
    expect(tasks).toBe(1)
    const space = projects.get(mods.SPACE_PROJECT_ID)
    expect(space).toMatchObject({ kind: 'folder', displayName: 'Main' })
    expect(existsSync(space!.path!)).toBe(true)
    const [request] = spawns.list()
    expect(request).toMatchObject({ projectId: mods.SPACE_PROJECT_ID, prompt: '/getting-started', taskId: 'task-1', origin: 'task', fromSessionId: null, placement: 'replace-empty-desk' })

    spawns.claim(request.id)
    await until(() => JSON.parse(readFileSync(join(home, 'config'), 'utf8')).onboarding === 'done')
    expect(JSON.parse(readFileSync(join(home, 'config'), 'utf8')).token).toBe('t')
    stop()
  })
})

describe('ensureOnboardingTask', () => {
  it('finds the open task made before, else makes a task of the space owned by the user with their agent', async () => {
    const { ensureOnboardingTask } = await import('../src/onboarding.js')
    const posted: Array<{ path: string; body: Record<string, unknown> }> = []
    let open: Array<{ id: string; title: string; scope: string }> = [{ id: 'other', title: 'getting-started', scope: 'mission.x' }]
    const brain = {
      get: async (_path: string, query?: Record<string, unknown>) => ({ engrams: query?.status === 'active' ? open : [] }),
      post: async (path: string, body: Record<string, unknown>) => { posted.push({ path, body }); return { id: 'new-task' } },
    }
    expect(await ensureOnboardingTask(brain as never, 'alex', 'juno')).toBe('new-task')
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ path: '/engram/task', body: { title: 'getting-started', scope: 'global', status: 'active', assignee_ids: ['alex'], agent: 'juno' } })

    open = [{ id: 'made-before', title: 'getting-started', scope: 'global' }]
    expect(await ensureOnboardingTask(brain as never, 'alex', 'juno')).toBe('made-before')
    expect(posted).toHaveLength(1)
  })
})
