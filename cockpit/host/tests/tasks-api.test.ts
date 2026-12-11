import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { handleTasksApi, type TasksApiDeps } from '../src/tasks-api.js'
import type { CommandInput } from '../src/application/task-commands.js'

const submitted: CommandInput[] = []
let refreshed = 0
const deps = {
  now: () => Date.parse('2026-11-19T10:00:00Z'),
  board: {
    get: async () => ({ at: 'now', counts: { needsYou: 1, inbox: 0 } }),
    refresh: async () => { refreshed++; return {} },
    closed: async (spaceId: string, project: string, limit: number) => {
      if (spaceId === 'main') return { ok: true, page: { tasks: [{ id: 'old', spaceId, project, limit }], more: true } }
      if (spaceId === 'offline') return { ok: false, refusal: 'brain_unavailable' }
      if (spaceId === 'unbound') return { ok: false, refusal: 'no_brain' }
      return { ok: false, refusal: 'unknown_space' }
    },
  },
  commands: {
    submit: async (input: CommandInput) => {
      submitted.push(input)
      if (input.kind === 'create') {
        if (input.create!.projectId === 'p-folder') return { ok: false, refusal: 'no_project', message: 'That project has no project in the brain to hold the task: pick another.' }
        return { ok: true, command: { ...input, state: 'applied', undoUntil: '2026-11-19T10:00:08.000Z', createdAt: '', created: { taskId: 't-made', ...(input.create!.mode === 'with_me' ? { sessionId: 's-me' } : {}) } } }
      }
      if (input.taskId === 'closed') return { ok: false, refusal: 'task_closed' }
      if (input.taskId === 'daily' && input.kind === 'close') return { ok: false, refusal: 'scheduled' }
      if (input.taskId === 'plain' && input.kind === 'end_schedule') return { ok: false, refusal: 'not_scheduled' }
      if (input.taskId === 'plain' && (input.kind === 'remove_wake' || input.kind === 'reschedule_wake')) return { ok: false, refusal: 'not_scheduled', message: 'It has no wake-up.' }
      if ((input.kind === 'done' || input.kind === 'got_it') && input.waitId === 'w-gone') return { ok: false, refusal: 'unknown_wait' }
      if (input.kind === 'got_it') return { ok: true, command: { ...input, state: 'applied', undoUntil: '2026-11-19T10:00:00.000Z', createdAt: '2026-11-19T10:00:00.000Z' } }
      if (input.kind === 'done' && input.waitId === 'w-woke') return { ok: true, command: { ...input, state: 'applied', undoUntil: '2026-11-19T10:00:00.000Z', createdAt: '2026-11-19T10:00:00.000Z', continued: { sessionId: 's-ask', how: 'delivered' } } }
      // Done and the wake-up's controls act at once: applied, with no undo window
      if (input.kind === 'done' || input.kind === 'remove_wake' || input.kind === 'reschedule_wake') return { ok: true, command: { ...input, state: 'applied', undoUntil: '2026-11-19T10:00:00.000Z', createdAt: '2026-11-19T10:00:00.000Z' } }
      if (input.taskId === 'theirs') return { ok: false, refusal: 'not_owner', message: 'Only its owner (dominik) can reopen this task.' }
      if (input.taskId === 'placeholder') return { ok: false, refusal: 'not_ready' }
      if (input.taskId === 'bare') return { ok: false, refusal: 'needs_goal', message: 'An autonomous task needs a goal: what has to be true for it to be done.' }
      if (input.kind === 'run_now' && RUN_NOW_REFUSALS.includes(input.taskId as never)) return { ok: false, refusal: input.taskId }
      return { ok: true, command: { ...input, state: input.switchTo?.mode === 'with_you' ? 'applied' : 'pending', undoUntil: '2026-11-19T10:00:08.000Z', createdAt: '', ...(input.taskId === 'asked' ? { carriedQuestion: 'Which list?' } : {}), ...(input.taskId === 'solo' ? { tookOver: 's1' } : {}) } }
    },
    bound: async (spaceId: string, taskId: string) => (spaceId === 'main' ? [{ id: `d-${taskId}`, type: 'decision', title: 'fresh-session-per-day' }] : null),
    undo: async (opId: string) => (opId === 'late' ? { ok: false, refusal: 'undo_expired' } : { ok: true }),
  },
  split: {
    submit: async (input: Record<string, unknown>) => {
      splits.push(input)
      if (input.relation === 'sub') return { ok: false, refusal: 'sub_needs_task' }
      if (input.switchTo && input.title === 'No goal') return { ok: false, refusal: 'needs_goal' }
      // A split onto a task the lease refuses: the title names the refusal, the brief its message.
      if (String(input.title).startsWith('task_')) return { ok: false, refusal: input.title, message: input.brief, ...(input.title === 'task_held' ? { retry: input.projectId === 'busy' } : {}) }
      if (input.existingTaskId === 't-held') return { ok: true, command: { opId: input.opId, state: 'applied', undoUntil: '2026-11-22T10:05:00.000Z', split: { createdTaskId: null, existingTaskId: 't-held', spawnedSessionId: 's-task', routed: true } } }
      return { ok: true, command: { opId: input.opId, state: 'applied', undoUntil: '2026-11-22T10:05:00.000Z', split: { createdTaskId: 't-new', spawnedSessionId: 's-new' } } }
    },
    owns: (opId: string) => opId.startsWith('split-'),
    undo: async () => { splitUndone++; return { ok: true, command: {} } },
  },
  startOnTask: async (input: Record<string, unknown>) => {
    starts.push(input)
    return input.taskId === 'closed' ? { ok: false, refusal: 'task_closed' } : { ok: true, sessionId: 's-started' }
  },
  sort: {
    apply: async (input: { opId: string; sessionId: string; rows: unknown[] }) => {
      sorts.push(input)
      return input.sessionId === 'notask' ? { ok: false, refusal: 'no_task' } : { ok: true, command: { opId: input.opId, sort: { linked: 1, created: 2, closed: 0 } } }
    },
  },
  brief: {
    context: async (sessionId: string, title?: string) => (sessionId === 'nope' ? null : { projects: [{ id: 'p-ui', name: 'UI' }], hasTask: true, title: title ?? null }),
    write: async (sessionId: string, upTo?: string) => {
      if (sessionId === 'nope') return { ok: false, reason: 'unknown_session' }
      if (sessionId === 'broken') return { ok: false, reason: 'failed', message: 'not signed in', context: { projects: [], hasTask: false } }
      return { ok: true, draft: { title: 'Media viewer', relation: 'spun', projectId: 'p-ui', brief: `Goal: files (${upTo ?? 'end'}).` }, context: { projects: [{ id: 'p-ui', name: 'UI' }], hasTask: true } }
    },
  },
} as unknown as TasksApiDeps
/** Run now on a task of that name is refused with it. */
const RUN_NOW_REFUSALS = ['run_open', 'task_working', 'needs_approval', 'no_project', 'not_scheduled'] as const
const splits: Array<Record<string, unknown>> = []
const sorts: Array<Record<string, unknown>> = []
const starts: Array<Record<string, unknown>> = []
let splitUndone = 0

let server: http.Server
let base: string
beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const json = (r: http.ServerResponse, status: number, payload: unknown) => { r.writeHead(status, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(payload)) }
    const readJson = async (r: http.IncomingMessage) => { const chunks: Buffer[] = []; for await (const c of r) chunks.push(c as Buffer); return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {} }
    const url = new URL(req.url!, 'http://x')
    if (!(await handleTasksApi(req, res, deps, url.pathname, req.method!, json, readJson))) json(res, 404, { error: 'none' })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

const post = async (path: string, body: unknown) => {
  const r = await fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body) })
  return { status: r.status, body: await r.json() }
}

describe('task board routes', () => {
  it('serves the board', async () => {
    const r = await fetch(`${base}/api/v1/tasks/board`)
    expect(await r.json()).toEqual({ at: 'now', counts: { needsYou: 1, inbox: 0 } })
  })

  it('serves a project\'s closed tasks, up to the limit the page asks for', async () => {
    const get = async (query: string) => { const r = await fetch(`${base}/api/v1/tasks/closed?${query}`); return { status: r.status, body: await r.json() } }
    expect(await get('spaceId=main&project=acme&limit=40')).toEqual({ status: 200, body: { tasks: [{ id: 'old', spaceId: 'main', project: 'acme', limit: 40 }], more: true } })
    expect((await get('spaceId=nowhere&project=acme&limit=20')).status).toBe(404)
    expect((await get('spaceId=main&project=acme')).status).toBe(400)
    expect(await get('spaceId=unbound&project=acme&limit=20')).toMatchObject({ status: 503, body: { error: { code: 'no_brain', retry: true } } })
    expect(await get('spaceId=offline&project=acme&limit=20')).toMatchObject({ status: 502, body: { error: { code: 'brain_unavailable', retry: true } } })
    expect((await get('spaceId=main&limit=20')).status).toBe(400)
    expect((await get('spaceId=main&project=acme&limit=0')).status).toBe(400)
  })

  it('sets a task autonomous and answers with the undo deadline and a carried question', async () => {
    const r = await post('/api/v1/tasks/asked/mode', { opId: 'op-1', spaceId: 'main', mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { at: '2026-11-20T09:00', timeZone: 'Asia/Singapore' } })
    expect(r).toEqual({ status: 202, body: { opId: 'op-1', state: 'pending', undoUntil: '2026-11-19T10:00:08.000Z', carriedQuestion: 'Which list?' } })
    // one time is read in its zone and handed on as an instant
    expect(submitted.at(-1)).toEqual({ opId: 'op-1', spaceId: 'main', kind: 'mode', taskId: 'asked', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { at: '2026-11-20T01:00:00.000Z', timeZone: 'Asia/Singapore' } } })
    // no agent named: the host takes the task's, else the space's
    await post('/api/v1/tasks/asked/mode', { opId: 'op-1b', spaceId: 'main', mode: 'with_you' })
    expect(submitted.at(-1)).toEqual({ opId: 'op-1b', spaceId: 'main', kind: 'mode', taskId: 'asked', switchTo: { mode: 'with_you', agent: '' } })
    expect(refreshed).toBeGreaterThan(0)
  })

  it('carries Start fresh, answers with you with the session it took over, and names why a switch cannot happen', async () => {
    await post('/api/v1/tasks/t1/mode', { opId: 'op-fresh', spaceId: 'main', mode: 'autonomous', agent: 'atlas', checkpoint: 'after', fresh: true })
    expect(submitted.at(-1)!.switchTo).toMatchObject({ mode: 'autonomous', fresh: true })
    // only true counts
    await post('/api/v1/tasks/t1/mode', { opId: 'op-keep', spaceId: 'main', mode: 'autonomous', agent: 'atlas', checkpoint: 'after', fresh: 'yes' })
    expect(submitted.at(-1)!.switchTo).not.toHaveProperty('fresh')
    expect(await post('/api/v1/tasks/solo/mode', { opId: 'op-take', spaceId: 'main', mode: 'with_you', agent: 'atlas' }))
      .toEqual({ status: 202, body: { opId: 'op-take', state: 'applied', undoUntil: '2026-11-19T10:00:08.000Z', sessionId: 's1' } })
    expect((await post('/api/v1/tasks/placeholder/mode', { opId: 'op-ph', spaceId: 'main', mode: 'autonomous', agent: 'atlas', checkpoint: 'after' })).body.error)
      .toMatchObject({ code: 'not_ready' })
    expect((await post('/api/v1/tasks/bare/mode', { opId: 'op-bare', spaceId: 'main', mode: 'autonomous' })).body.error)
      .toMatchObject({ code: 'needs_goal', message: 'An autonomous task needs a goal: what has to be true for it to be done.' })
    // a schedule starts an autonomous task only
    expect((await post('/api/v1/tasks/t1/mode', { opId: 'op-ws', spaceId: 'main', mode: 'with_you', schedule: { cron: '0 9 * * 1', timeZone: 'UTC' } })).body.error.code).toBe('invalid')
  })

  it('carries a switch\'s schedule: one time or a repeat rule; the session choice and until the goal of before are gone; says what is wrong with one', async () => {
    await post('/api/v1/tasks/asked/mode', { opId: 'op-goal', spaceId: 'main', mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { at: '2026-11-20T09:00', timeZone: 'UTC', session: 'resume', untilGoal: true } })
    expect(submitted.at(-1)!.switchTo!.schedule).toEqual({ at: '2026-11-20T09:00:00.000Z', timeZone: 'UTC' })
    await post('/api/v1/tasks/asked/mode', { opId: 'op-routine', spaceId: 'main', mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { cron: '0 9 * * 1-5', timeZone: 'UTC', session: 'new' } })
    expect(submitted.at(-1)!.switchTo!.schedule).toEqual({ cron: '0 9 * * 1-5', timeZone: 'UTC' })
    expect(await post('/api/v1/tasks/asked/mode', { opId: 'op-bad', spaceId: 'main', mode: 'autonomous', agent: 'atlas', schedule: { at: '2026-11-19T09:00', timeZone: 'UTC' } }))
      .toMatchObject({ status: 400, body: { error: { code: 'invalid', message: expect.stringMatching(/^schedule: at: .* has passed$/) } } })
    expect((await post('/api/v1/tasks/asked/mode', { opId: 'op-bad1', spaceId: 'main', mode: 'autonomous', agent: 'atlas', schedule: { cron: '* * * * *', timeZone: 'UTC' } })).body.error.message)
      .toBe('schedule: that cron fires every 1 min; at most every 5 min')
  })

  it('takes End schedule and close under a kebab-case route like its siblings, and refuses Close on a task whose repeating times are on with a code to branch on', async () => {
    expect(await post('/api/v1/tasks/daily/end-schedule', { opId: 'op-es', spaceId: 'main' }))
      .toEqual({ status: 202, body: { opId: 'op-es', state: 'pending', undoUntil: '2026-11-19T10:00:08.000Z' } })
    expect(submitted.at(-1)).toEqual({ opId: 'op-es', spaceId: 'main', kind: 'end_schedule', taskId: 'daily' })
    expect(await post('/api/v1/tasks/daily/close', { opId: 'op-c', spaceId: 'main' }))
      .toEqual({ status: 409, body: { error: { code: 'scheduled', message: 'Its repeating times are still on: use End schedule and close.', retry: false } } })
    expect(await post('/api/v1/tasks/plain/end-schedule', { opId: 'op-p', spaceId: 'main' }))
      .toEqual({ status: 409, body: { error: { code: 'not_scheduled', message: 'It has no schedule to end: close it instead.', retry: false } } })
  })

  it('takes Got it on a review or a question with the wait\'s id; an ask that is not open is a conflict, and the id is required', async () => {
    expect(await post('/api/v1/tasks/contract/got-it', { opId: 'op-got', spaceId: 'main', waitId: 'w-review' }))
      .toEqual({ status: 202, body: { opId: 'op-got', state: 'applied', undoUntil: '2026-11-19T10:00:00.000Z' } })
    expect(submitted.at(-1)).toEqual({ opId: 'op-got', spaceId: 'main', kind: 'got_it', taskId: 'contract', waitId: 'w-review' })
    expect((await post('/api/v1/tasks/contract/got-it', { opId: 'op-got-gone', spaceId: 'main', waitId: 'w-gone' })).status).toBe(409)
    const before = submitted.length
    expect(await post('/api/v1/tasks/contract/got-it', { opId: 'op-got-none', spaceId: 'main' }))
      .toEqual({ status: 400, body: { error: { code: 'invalid', message: 'waitId is required: the ask you saw', retry: false } } })
    expect(submitted).toHaveLength(before)
  })

  it('takes Done on a do wait with the wait\'s id; a step that is not open is a conflict, and the id is required', async () => {
    expect(await post('/api/v1/tasks/contract/done', { opId: 'op-done', spaceId: 'main', waitId: 'w-do' }))
      .toEqual({ status: 202, body: { opId: 'op-done', state: 'applied', undoUntil: '2026-11-19T10:00:00.000Z' } })
    expect(submitted.at(-1)).toEqual({ opId: 'op-done', spaceId: 'main', kind: 'done', taskId: 'contract', waitId: 'w-do' })
    // where the agent's wake went comes with the answer when someone was woken, and is absent when nobody was
    expect(await post('/api/v1/tasks/contract/done', { opId: 'op-woke', spaceId: 'main', waitId: 'w-woke' }))
      .toEqual({ status: 202, body: { opId: 'op-woke', state: 'applied', undoUntil: '2026-11-19T10:00:00.000Z', continued: { sessionId: 's-ask', how: 'delivered' } } })
    expect(await post('/api/v1/tasks/contract/done', { opId: 'op-gone', spaceId: 'main', waitId: 'w-gone' }))
      .toEqual({ status: 409, body: { error: { code: 'unknown_wait', message: 'The task does not wait on that any more.', retry: false } } })
    const before = submitted.length
    expect(await post('/api/v1/tasks/contract/done', { opId: 'op-none', spaceId: 'main' }))
      .toEqual({ status: 400, body: { error: { code: 'invalid', message: 'waitId is required: the step that is done', retry: false } } })
    expect(submitted).toHaveLength(before)
  })

  it('takes Remove and Move of the wake-up under kebab-case routes; Move needs a time; a task without a wake-up is a conflict', async () => {
    expect(await post('/api/v1/tasks/contract/remove-wake', { opId: 'op-rw', spaceId: 'main' }))
      .toEqual({ status: 202, body: { opId: 'op-rw', state: 'applied', undoUntil: '2026-11-19T10:00:00.000Z' } })
    expect(submitted.at(-1)).toEqual({ opId: 'op-rw', spaceId: 'main', kind: 'remove_wake', taskId: 'contract' })
    expect((await post('/api/v1/tasks/contract/reschedule-wake', { opId: 'op-mw', spaceId: 'main', at: '2026-11-22T10:00:00.000Z' })).status).toBe(202)
    expect(submitted.at(-1)).toEqual({ opId: 'op-mw', spaceId: 'main', kind: 'reschedule_wake', taskId: 'contract', at: '2026-11-22T10:00:00.000Z' })
    const before = submitted.length
    for (const at of [undefined, 'someday']) {
      expect(await post('/api/v1/tasks/contract/reschedule-wake', { opId: 'op-bad', spaceId: 'main', ...(at ? { at } : {}) }))
        .toEqual({ status: 400, body: { error: { code: 'invalid', message: 'at is required: the new time of the wake-up', retry: false } } })
    }
    expect(submitted).toHaveLength(before)
    expect(await post('/api/v1/tasks/plain/remove-wake', { opId: 'op-pw', spaceId: 'main' }))
      .toEqual({ status: 409, body: { error: { code: 'not_scheduled', message: 'It has no wake-up.', retry: false } } })
    expect((await post('/api/v1/tasks/plain/reschedule-wake', { opId: 'op-pm', spaceId: 'main', at: '2026-11-22T10:00:00.000Z' })).status).toBe(409)
  })

  it('takes Run now, and answers each of its refusals with its status', async () => {
    expect((await post('/api/v1/tasks/daily/run-now', { opId: 'op-rn', spaceId: 'main' })).status).toBe(202)
    expect(submitted.at(-1)).toEqual({ opId: 'op-rn', spaceId: 'main', kind: 'run_now', taskId: 'daily' })
    const refused = async (code: string) => { const r = await post(`/api/v1/tasks/${code}/run-now`, { spaceId: 'main' }); return [r.status, r.body.error.code, r.body.error.retry] }
    // its last run ends and a working session stops: trying again later can help
    expect(await refused('run_open')).toEqual([409, 'run_open', true])
    expect(await refused('task_working')).toEqual([409, 'task_working', true])
    // the user's OK comes first: trying again does not bring it
    expect(await refused('needs_approval')).toEqual([409, 'needs_approval', false])
    expect(await refused('not_scheduled')).toEqual([409, 'not_scheduled', false])
    // no session could start for it: not a conflict that passes, the task has to be moved into a project
    expect(await post('/api/v1/tasks/no_project/run-now', { spaceId: 'main' }))
      .toEqual({ status: 422, body: { error: { code: 'no_project', message: 'The task has no project to run in: move it into a project first.', retry: false } } })
  })

  it('takes review, snooze and close; refuses with a code to branch on', async () => {
    expect((await post('/api/v1/tasks/t1/review', { opId: 'op-2', spaceId: 'main' })).status).toBe(202)
    expect((await post('/api/v1/tasks/t1/snooze', { opId: 'op-3', spaceId: 'main', key: 'task:t1@s', until: '2026-11-20T01:00:00Z' })).status).toBe(202)
    expect((await post('/api/v1/tasks/t1/snooze', { opId: 'op-3b', spaceId: 'main', key: 'task:t1@', until: 'open', waitId: 's1' })).status).toBe(202)
    expect(submitted.at(-1)).toMatchObject({ kind: 'snooze', taskId: 't1', waitId: 's1' })
    expect((await post('/api/v1/tasks/t1/close', { opId: 'op-4', spaceId: 'main' })).status).toBe(202)
    expect(submitted.slice(-4).map((s) => [s.kind, s.taskId])).toEqual([['review', 't1'], ['snooze', 't1'], ['snooze', 't1'], ['close', 't1']])

    expect(await post('/api/v1/tasks/closed/review', { opId: 'op-5', spaceId: 'main' }))
      .toEqual({ status: 409, body: { error: { code: 'task_closed', message: 'The task is closed.', retry: false } } })
    expect((await post('/api/v1/tasks/t1/mode', { spaceId: 'main', mode: 'later', agent: 'atlas' })).body.error.code).toBe('invalid')
    expect((await post('/api/v1/tasks/t1/snooze', { spaceId: 'main' })).body.error.code).toBe('invalid')
  })

  it('takes a reopen with an optional reason; another owner\'s task is refused with 403', async () => {
    expect((await post('/api/v1/tasks/t9/reopen', { opId: 'op-r', spaceId: 'main', reason: '  found a bug  ' })).status).toBe(202)
    expect(submitted.at(-1)).toEqual({ opId: 'op-r', spaceId: 'main', kind: 'reopen', taskId: 't9', reason: 'found a bug' })
    expect((await post('/api/v1/tasks/t9/reopen', { opId: 'op-r2', spaceId: 'main' })).status).toBe(202)
    expect(submitted.at(-1)).toEqual({ opId: 'op-r2', spaceId: 'main', kind: 'reopen', taskId: 't9' })
    expect(await post('/api/v1/tasks/theirs/reopen', { opId: 'op-r3', spaceId: 'main' }))
      .toEqual({ status: 403, body: { error: { code: 'not_owner', message: 'Only its owner (dominik) can reopen this task.', retry: false } } })
  })

  it('takes a reopen with a message from the task\'s chat, and a follow-up with its brief', async () => {
    expect((await post('/api/v1/tasks/t9/reopen', { opId: 'op-m', spaceId: 'main', message: 'One more fix' })).status).toBe(202)
    expect(submitted.at(-1)).toEqual({ opId: 'op-m', spaceId: 'main', kind: 'reopen', taskId: 't9', message: 'One more fix' })
    expect((await post('/api/v1/tasks/t9/follow-up', { opId: 'op-f', spaceId: 'main', message: 'Now the phone layout' })).status).toBe(202)
    expect(submitted.at(-1)).toEqual({ opId: 'op-f', spaceId: 'main', kind: 'follow_up', taskId: 't9', message: 'Now the phone layout' })
    expect((await post('/api/v1/tasks/t9/follow-up', { opId: 'op-f2', spaceId: 'main' })).status).toBe(202)
    expect(submitted.at(-1)).toEqual({ opId: 'op-f2', spaceId: 'main', kind: 'follow_up', taskId: 't9' })
  })

  it('undoes, or says it is too late', async () => {
    expect(await post('/api/v1/commands/op-1/undo', {})).toEqual({ status: 200, body: { state: 'undone' } })
    expect((await post('/api/v1/commands/late/undo', {})).body.error.code).toBe('undo_expired')
  })

  it('splits a topic off a session and undoes it through the one undo route', async () => {
    const r = await post('/api/v1/sessions/s1/split', { opId: 'split-1', title: 'Media viewer', brief: 'Goal: files.', relation: 'spun', when: 'now', projectId: 'p-ui' })
    expect(r).toEqual({ status: 202, body: { opId: 'split-1', state: 'applied', undoUntil: '2026-11-22T10:05:00.000Z', taskId: 't-new', sessionId: 's-new' } })
    expect(splits.at(-1)).toEqual({ opId: 'split-1', sessionId: 's1', title: 'Media viewer', brief: 'Goal: files.', relation: 'spun', when: 'now', projectId: 'p-ui' })
    expect((await post('/api/v1/commands/split-1/undo', {})).body).toEqual({ state: 'undone' })
    expect(splitUndone).toBe(1)
  })

  it('passes Done when, priority and due date of a split on, and refuses ones it cannot read', async () => {
    await post('/api/v1/sessions/s1/split', { opId: 'split-g', title: 'Media viewer', brief: 'Goal: files.', relation: 'spun', when: 'park', projectId: 'p-ui', goal: 'PDFs open', priority: 'high', dueDate: '2026-12-24' })
    expect(splits.at(-1)).toMatchObject({ goal: 'PDFs open', priority: 'high', dueDate: '2026-12-24' })
    const bad = (extra: Record<string, unknown>) => post('/api/v1/sessions/s1/split', { opId: 'split-b', title: 'T', brief: 'b', relation: 'spun', when: 'park', projectId: 'p-ui', ...extra })
    expect(await bad({ priority: 'asap' })).toMatchObject({ status: 400, body: { error: { code: 'invalid' } } })
    expect(await bad({ dueDate: 'Friday' })).toMatchObject({ status: 400, body: { error: { code: 'invalid' } } })
  })

  it('answers a split that went to the session the existing task already had with that session, routed', async () => {
    const r = await post('/api/v1/sessions/s1/split', { opId: 'split-r', title: 'Media viewer', brief: 'Goal: files.', relation: 'spun', when: 'now', projectId: 'p-ui', existingTaskId: 't-held' })
    expect(r).toEqual({ status: 202, body: { opId: 'split-r', state: 'applied', undoUntil: '2026-11-22T10:05:00.000Z', sessionId: 's-task', routed: true } })
  })

  it('refuses a split the task\'s lease refuses with its own message, saying whether a retry helps', async () => {
    const refuse = (title: string, projectId = 'p-ui') => post('/api/v1/sessions/s1/split', { opId: `split-${title}-${projectId}`, title, brief: `why ${title}`, relation: 'spun', when: 'now', projectId, existingTaskId: 't-open' })
    expect(await refuse('task_starting')).toEqual({ status: 409, body: { error: { code: 'task_starting', message: 'why task_starting', retry: true } } })
    expect(await refuse('task_held_by_you')).toEqual({ status: 409, body: { error: { code: 'task_held_by_you', message: 'why task_held_by_you', retry: false } } })
    expect(await refuse('task_held', 'busy')).toEqual({ status: 409, body: { error: { code: 'task_held', message: 'why task_held', retry: true } } })
    expect(await refuse('task_held')).toEqual({ status: 409, body: { error: { code: 'task_held', message: 'why task_held', retry: false } } })
  })

  it('refuses a split with a missing field or a sub-task without a task', async () => {
    expect((await post('/api/v1/sessions/s1/split', { opId: 'x', title: 'T', relation: 'sideways', when: 'now', projectId: 'p' })).status).toBe(400)
    const sub = await post('/api/v1/sessions/s1/split', { opId: 'y', title: 'T', brief: 'b', relation: 'sub', when: 'now', projectId: 'p' })
    expect(sub).toMatchObject({ status: 409, body: { error: { code: 'sub_needs_task' } } })
  })

  it('drafts a split brief up to a picked message, and says why when it cannot', async () => {
    expect(await post('/api/v1/sessions/s1/split-brief', { upTo: 'u2' })).toEqual({ status: 200, body: { title: 'Media viewer', relation: 'spun', projectId: 'p-ui', brief: 'Goal: files (u2).', context: { projects: [{ id: 'p-ui', name: 'UI' }], hasTask: true } } })
    expect((await post('/api/v1/sessions/nope/split-brief', {})).status).toBe(404)
    expect(await post('/api/v1/sessions/s1/split-brief', { contextOnly: true, title: 'Media viewer' })).toEqual({ status: 200, body: { context: { projects: [{ id: 'p-ui', name: 'UI' }], hasTask: true, title: 'Media viewer' } } })
    expect(await post('/api/v1/sessions/broken/split-brief', {})).toMatchObject({ status: 502, body: { error: { code: 'brief_failed', retry: true }, context: { hasTask: false } } })
  })

  it('applies a sort of a drifted session, and refuses rows it cannot read', async () => {
    const r = await post('/api/v1/sessions/s1/sort', { opId: 'sort-1', rows: [{ topic: 'Media viewer', pick: 'spun', brief: 'Goal.' }, { topic: 'Board', pick: 'sub', taskId: 't-b' }] })
    expect(r).toEqual({ status: 200, body: { opId: 'sort-1', linked: 1, created: 2, closed: 0 } })
    expect(sorts.at(-1)).toEqual({ opId: 'sort-1', sessionId: 's1', rows: [{ topic: 'Media viewer', pick: 'spun', brief: 'Goal.' }, { topic: 'Board', pick: 'sub', taskId: 't-b' }] })
    expect((await post('/api/v1/sessions/s1/sort', { rows: [{ topic: 'X', pick: 'park' }] })).status).toBe(400)
    expect((await post('/api/v1/sessions/notask/sort', { opId: 'sort-2', rows: [] })).status).toBe(409)
    expect((await post('/api/v1/sessions/s1/sort', { rows: [] })).status).toBe(400)
  })

  it('starts a session of the user\'s own on a task, opened by the page where it says', async () => {
    const r = await post('/api/v1/tasks/t1/start', { spaceId: 'main', deskId: 'desk-2', prompt: 'Run the task', projectId: 'bp-ui' })
    expect(r).toEqual({ status: 202, body: { sessionId: 's-started' } })
    expect(starts.at(-1)).toEqual({ spaceId: 'main', taskId: 't1', deskId: 'desk-2', prompt: 'Run the task', projectId: 'bp-ui' })
    await post('/api/v1/tasks/t1/start', { spaceId: 'main', prompt: 'Run the task. Only the host.', promptByUser: true })
    expect(starts.at(-1)).toMatchObject({ promptBy: 'user' })
    expect((await post('/api/v1/tasks/closed/start', { spaceId: 'main' })).status).toBe(409)
    expect((await post('/api/v1/tasks/t1/start', {})).status).toBe(400)
  })

  it('routes the panel\'s buttons, and refuses what it cannot read', async () => {
    const post = (verb: string, body: Record<string, unknown>) => fetch(`${base}/api/v1/tasks/t1/${verb}`, { method: 'POST', body: JSON.stringify({ opId: `p-${verb}`, spaceId: 'main', ...body }) })
    const sent = async (verb: string, body: Record<string, unknown>) => { expect((await post(verb, body)).status).toBe(202); return submitted.at(-1) }
    expect(await sent('approve', { waitId: 'w1', keep: ['d1'], asked: ['d1', 'd2'] })).toMatchObject({ waitId: 'w1', kind: 'review', keepCheck: true, keep: ['d1'], asked: ['d1', 'd2'] })
    expect(await sent('review', {})).not.toHaveProperty('keepCheck')
    expect(await sent('close', { keep: [], asked: [], endSchedule: true })).toMatchObject({ kind: 'close', keep: [], endSchedule: true })
    expect(await sent('end-schedule', { keep: [], asked: [] })).toMatchObject({ kind: 'end_schedule', keep: [] })
    expect(await sent('tell', { how: 'decide', waitId: 'w1' })).toMatchObject({ kind: 'tell', tell: 'decide', waitId: 'w1' })
    expect(await sent('tell', { how: 'message', message: 'Hi' })).toMatchObject({ tell: 'message', message: 'Hi' })
    expect(await sent('take', {})).toMatchObject({ kind: 'take', taskId: 't1' })
    expect(await sent('add-step', { title: 'Sign' })).toMatchObject({ kind: 'add_step', title: 'Sign' })
    expect(await sent('mode', { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', goal: 'Listed', name: 'OMR' })).toMatchObject({ switchTo: { goal: 'Listed', name: 'OMR' } })
    expect((await post('tell', { how: 'shout' })).status).toBe(400)
    expect(await sent('set-wake', { at: '2026-11-21T01:00:00Z' })).toMatchObject({ kind: 'set_wake' })
    expect((await post('approve', { keep: ['d1'] })).status).toBe(400)
    expect((await post('mode', { mode: 'autonomous', agent: 'atlas', name: 'x'.repeat(81) })).status).toBe(400)
    expect((await post('mode', { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', goal: 'x'.repeat(501) })).status).toBe(400)
    expect((await post('approve', { keep: 'all' })).status).toBe(400)
  })

  it('lists what closing a task would close with it', async () => {
    const r = await fetch(`${base}/api/v1/tasks/t1/bound?spaceId=main`)
    expect(await r.json()).toEqual({ items: [{ id: 'd-t1', type: 'decision', title: 'fresh-session-per-day' }] })
    expect((await fetch(`${base}/api/v1/tasks/t1/bound?spaceId=other`)).status).toBe(503)
    expect((await fetch(`${base}/api/v1/tasks/t1/bound`)).status).toBe(400)
  })

  describe('the New task window', () => {
    it('makes a task: the command gets the body as read, and the answer names the task and a with_me session', async () => {
      const r = await post('/api/v1/tasks', {
        opId: 'nt-1', spaceId: 'main', text: '  Check the export  ', projectId: 'p-ui', mode: 'with_me', name: 'Export', goal: 'It has VAT.',
        agentMode: { mode: 'with_you', desk: 'd-1' }, priority: 'high', dueDate: '2026-12-20', partOf: { taskId: 't-root', relation: 'sub' },
        derivedFrom: 'e-1', dependsOn: ['t-a'], provider: 'claude', model: 'claude-opus-5-5', deskId: 'd-1', sameSession: false,
      })
      expect(r).toEqual({ status: 202, body: { opId: 'nt-1', state: 'applied', undoUntil: '2026-11-19T10:00:08.000Z', taskId: 't-made', sessionId: 's-me' } })
      expect(submitted.at(-1)).toEqual({
        opId: 'nt-1', spaceId: 'main', kind: 'create',
        create: {
          text: 'Check the export', projectId: 'p-ui', mode: 'with_me', name: 'Export', goal: 'It has VAT.',
          switchTo: { mode: 'with_you', agent: '', desk: 'd-1' },
          priority: 'high', dueDate: '2026-12-20', partOf: { taskId: 't-root', relation: 'sub' }, derivedFrom: 'e-1', dependsOn: ['t-a'],
          provider: 'claude', model: 'claude-opus-5-5', deskId: 'd-1', sameSession: false,
        },
      })
      const only = await post('/api/v1/tasks', { opId: 'nt-2', spaceId: 'main', text: 'Later', projectId: 'p-ui', mode: 'only' })
      expect(only.body).toMatchObject({ taskId: 't-made' })
      expect(only.body).not.toHaveProperty('sessionId')
    })

    it('reads an alone task\'s agentMode and its schedule as the mode route does', async () => {
      await post('/api/v1/tasks', { opId: 'nt-3', spaceId: 'main', text: 'Weekly', projectId: 'p-ui', mode: 'alone', goal: 'g', agentMode: { mode: 'autonomous', agent: 'atlas', schedule: { cron: '0 9 * * 1', timeZone: 'UTC' } } })
      expect(submitted.at(-1)!.create!.switchTo).toMatchObject({ mode: 'autonomous', agent: 'atlas', schedule: { cron: '0 9 * * 1', timeZone: 'UTC' } })
    })

    it('says what is wrong with a body before anything is submitted, and passes a refusal on', async () => {
      const count = submitted.length
      const bad = async (body: Record<string, unknown>) => (await post('/api/v1/tasks', { opId: 'nt-bad', spaceId: 'main', text: 'x', projectId: 'p-ui', mode: 'only', ...body }))
      for (const body of [{ text: ' ' }, { projectId: undefined }, { mode: 'later' }, { priority: 'asap' }, { dueDate: 'Friday' }, { partOf: { taskId: 't1', relation: 'unrelated' } },
        { dependsOn: 't-a' }, { provider: 'gpt' }, { model: 'a b' }, { sameSession: 'yes' }, { agentMode: { mode: 'soon' } }, { agentMode: 'autonomous' }, { agentMode: { mode: 'autonomous', schedule: { at: 'never', timeZone: 'UTC' } } }]) {
        const r = await bad(body)
        expect(r.status, JSON.stringify(body)).toBe(400)
        expect(r.body.error.code).toBe('invalid')
      }
      expect(submitted.length).toBe(count)
      expect(await bad({ projectId: 'p-folder' })).toMatchObject({ status: 422, body: { error: { code: 'no_project' } } })
    })

    it('starts a session on a task with the agent and model picked, and refuses one it does not know', async () => {
      await post('/api/v1/tasks/t1/start', { spaceId: 'main', provider: 'codex', model: 'gpt-5.5' })
      expect(starts.at(-1)).toMatchObject({ taskId: 't1', provider: 'codex', model: 'gpt-5.5' })
      await post('/api/v1/tasks/t1/start', { spaceId: 'main' })
      expect(starts.at(-1)).not.toHaveProperty('provider')
      expect((await post('/api/v1/tasks/t1/start', { spaceId: 'main', provider: 'gpt' })).status).toBe(400)
    })

    it('a split carries its agentMode, and a switch\'s refusal comes back as the mode route says it', async () => {
      await post('/api/v1/sessions/s1/split', { opId: 'split-h', title: 'Media viewer', brief: 'Goal: files.', relation: 'spun', when: 'now', projectId: 'p-ui', agentMode: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', goal: 'Files open.' } })
      expect(splits.at(-1)!.switchTo).toMatchObject({ mode: 'autonomous', agent: 'atlas', checkpoint: 'after', goal: 'Files open.' })
      const refused = await post('/api/v1/sessions/s1/split', { opId: 'split-ng', title: 'No goal', brief: 'b', relation: 'spun', when: 'now', projectId: 'p-ui', agentMode: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
      expect(refused).toMatchObject({ status: 400, body: { error: { code: 'needs_goal', message: 'An autonomous task needs a goal: what has to be true for it to be done.' } } })
      expect((await post('/api/v1/sessions/s1/split', { opId: 'split-bad', title: 'T', brief: 'b', relation: 'spun', when: 'now', projectId: 'p-ui', agentMode: { mode: 'later' } })).body.error.code).toBe('invalid')
    })
  })
})
