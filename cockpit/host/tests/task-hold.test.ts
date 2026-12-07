import { describe, expect, it } from 'vitest'
import { afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { taskHold } from '../src/application/session-tools.js'
import { createTaskCommands, TaskCommandStore, UNDO_WINDOW_MS, type TaskCommandsDeps } from '../src/application/task-commands.js'
import type { TaskHoldRequest } from '../src/domain/session-tools.js'
import { parkWaits, PARK_WAIT_ID, PARK_WAIT_WHY, undoParkWaits, unparkWaits, type Wait } from '../src/domain/task-waits.js'
import { turnOf } from '../src/domain/task-turn.js'
import { urgentWaitOf } from '../src/domain/task-waits.js'

const dir = mkdtempSync(join(tmpdir(), 'cockpit-task-hold-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const NOW = '2026-12-07T05:00:00.000Z'
const stale: Wait = { id: 'blocker-1', who: 'lara', kind: 'outside', why: 'team-brain-internal-test', since: '2026-11-24T11:03:13.792Z' }
const asked: Wait = { id: 's1', who: 'lara', kind: 'question', why: 'Which list?', since: '2026-12-01T00:00:00.000Z', session_id: 's1' }

describe('parking a whole task (domain)', () => {
  it('parks every wait on it, outside ones too, so the task reads as parked', () => {
    const change = parkWaits([stale, asked], { until: 'open', owner: 'lara', now: NOW })
    expect(change.waits.map((w) => w.snoozed_until)).toEqual(['open', 'open'])
    expect(change.changed.map((c) => c.id)).toEqual(['blocker-1', 's1'])
    const facts = { status: 'active', owner: 'lara', waitingOn: urgentWaitOf({ waits: change.waits }), parentActive: null }
    expect(turnOf(facts, { working: false, sessions: 0, nextRunAt: null }, 'lara', Date.parse(NOW))).toEqual({ turn: 'parked' })
  })

  it('gives a task without waits the owner\'s parked step to pick it up again', () => {
    const change = parkWaits([], { until: '2026-12-20T00:00:00.000Z', owner: 'lara', now: NOW })
    expect(change.waits).toEqual([{ id: PARK_WAIT_ID, who: 'lara', kind: 'do', why: PARK_WAIT_WHY, since: NOW, snoozed_until: '2026-12-20T00:00:00.000Z' }])
    expect(change.added).toEqual(change.waits[0])
  })

  it('bringing it back lifts every snooze and drops the step parking added; undo restores both ways', () => {
    const parked = parkWaits([stale], { until: 'open', owner: 'lara', now: NOW }).waits
    const back = unparkWaits(parked)
    expect(back.waits).toEqual([stale])
    expect(undoParkWaits(back.waits, back)).toEqual(parked)

    const added = parkWaits([], { until: 'open', owner: 'lara', now: NOW })
    const gone = unparkWaits(added.waits)
    expect(gone.waits).toEqual([])
    expect(gone.removed).toEqual(added.added)
    expect(undoParkWaits(added.waits, added)).toEqual([])
    expect(undoParkWaits(gone.waits, gone)).toEqual(added.waits)
  })
})

type Task = { id: string; status: string; properties: Record<string, unknown> }
function world(tasks: Task[]) {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const posts: Array<{ path: string; body: Record<string, unknown> }> = []
  const brain = {
    async get(path: string) {
      const t = byId.get(path.slice('/engram/'.length))
      if (!t) throw Object.assign(new Error('not found'), { status: 404 })
      return { ...t, title: t.id, scope: 'project.eml', relations: [] }
    },
    async post(path: string, body: Record<string, unknown>) {
      posts.push({ path, body })
      const t = byId.get(/^\/task\/([^/]+)\/track$/.exec(path)![1])!
      for (const [k, v] of Object.entries(body)) {
        if (k === 'text' || k === 'base_rev') continue
        if (v === null) delete t.properties[k]
        else t.properties[k] = v
      }
      return t
    },
  }
  const clock = { now: Date.parse(NOW) }
  const deps: TaskCommandsDeps = {
    store: new TaskCommandStore(join(dir, `${Math.random()}.json`)),
    viewer: 'lara',
    space: (id) => (id === 'main' ? ({ id: 'main', name: 'Main', shared: false, agent: null } as never) : undefined),
    brain: () => brain,
    agentsOf: async () => ['motti'],
    changed: () => {},
    now: () => clock.now,
    log: () => {},
  }
  return { commands: createTaskCommands(deps), byId, posts, clock }
}
const task = (id: string, props: Record<string, unknown> = {}, owner = 'lara'): Task => ({ id, status: 'active', properties: { assignee_ids: [owner], ...props } })
const waitsOn = (w: ReturnType<typeof world>, id: string) => w.byId.get(id)!.properties.waits as Wait[] | undefined

describe('park and remove wait (board commands)', () => {
  it('parks a task with no waits, says who did it, and undo takes the added step off', async () => {
    const w = world([task('t1')])
    const r = await w.commands.submit({ opId: 'op-1', kind: 'park', spaceId: 'main', taskId: 't1', until: 'open', by: 'motti' })
    expect(r).toMatchObject({ ok: true, command: { state: 'applied' } })
    expect(waitsOn(w, 't1')).toEqual([{ id: PARK_WAIT_ID, who: 'lara', kind: 'do', why: PARK_WAIT_WHY, since: NOW, snoozed_until: 'open' }])
    expect(w.posts[0].body.text).toBe('Parked by motti at lara\'s word until further notice.')
    expect(await w.commands.undo('op-1')).toEqual({ ok: true })
    expect(waitsOn(w, 't1')).toBeUndefined()
  })

  it('parks a task held by a stale outside wait, brings it back, and refuses what changes nothing', async () => {
    const w = world([task('t1', { waits: [stale] })])
    await w.commands.submit({ opId: 'op-1', kind: 'park', spaceId: 'main', taskId: 't1', until: '2026-12-20T00:00:00.000Z' })
    expect(waitsOn(w, 't1')).toEqual([{ ...stale, snoozed_until: '2026-12-20T00:00:00.000Z' }])
    expect(w.posts[0].body.text).toBe('Parked by lara until 2026-12-20T00:00:00.000Z.')
    expect(await w.commands.submit({ opId: 'op-2', kind: 'park', spaceId: 'main', taskId: 't1', until: '2026-12-20T00:00:00.000Z' })).toMatchObject({ ok: false, refusal: 'unknown_wait' })
    await w.commands.submit({ opId: 'op-3', kind: 'park', spaceId: 'main', taskId: 't1', until: 'now' })
    expect(waitsOn(w, 't1')).toEqual([stale])
    expect(await w.commands.submit({ opId: 'op-4', kind: 'park', spaceId: 'main', taskId: 't1', until: 'now' })).toMatchObject({ ok: false, refusal: 'unknown_wait', message: 'It is not parked.' })
    expect(await w.commands.submit({ opId: 'op-5', kind: 'park', spaceId: 'main', taskId: 't1', until: 'someday' })).toMatchObject({ ok: false, refusal: 'invalid' })
  })

  it('removes only an outside wait, at once, and only on the owner\'s task', async () => {
    const w = world([task('t1', { waits: [stale, asked] }), task('t2', { waits: [stale] }, 'kim')])
    expect(await w.commands.submit({ opId: 'op-q', kind: 'remove_wait', spaceId: 'main', taskId: 't1', waitId: 's1' })).toMatchObject({ ok: false, refusal: 'unknown_wait' })
    const r = await w.commands.submit({ opId: 'op-1', kind: 'remove_wait', spaceId: 'main', taskId: 't1', waitId: 'blocker-1', by: 'motti' })
    expect(r).toMatchObject({ ok: true, command: { state: 'applied', undoUntil: NOW } })
    expect(waitsOn(w, 't1')).toEqual([asked])
    expect(w.posts.at(-1)!.body.text).toBe('motti at lara\'s word removed the wait on lara: team-brain-internal-test.')
    expect(await w.commands.submit({ opId: 'op-2', kind: 'remove_wait', spaceId: 'main', taskId: 't2', waitId: 'blocker-1' })).toMatchObject({ ok: false, refusal: 'not_owner' })
    expect(await w.commands.submit({ opId: 'op-3', kind: 'park', spaceId: 'main', taskId: 't2', until: 'open' })).toMatchObject({ ok: false, refusal: 'not_owner' })
  })

  it('a park inside the undo window can be undone; after it, not', async () => {
    const w = world([task('t1', { waits: [stale] })])
    await w.commands.submit({ opId: 'op-1', kind: 'park', spaceId: 'main', taskId: 't1', until: 'open' })
    w.clock.now += UNDO_WINDOW_MS + 1
    expect(await w.commands.undo('op-1')).toEqual({ ok: false, refusal: 'undo_expired' })
  })
})

describe('the task_hold tool', () => {
  const run = async (input: Record<string, unknown>, refusal: string | null = null) => {
    const asked: TaskHoldRequest[] = []
    const answer = await taskHold({ hold: async (r) => { asked.push(r); return refusal } }, input)
    return { answer, asked }
  }

  it('maps park without until to no date, a date to an instant, unpark to now, and remove_wait to its wait', async () => {
    expect(await run({ action: 'park', task_id: 't1' })).toEqual({ asked: [{ kind: 'park', taskId: 't1', until: 'open' }], answer: { text: 'The task is parked with no date.', isError: false } })
    expect((await run({ action: 'park', task_id: 't1', until: '2026-12-20T00:00:00Z' })).asked).toEqual([{ kind: 'park', taskId: 't1', until: '2026-12-20T00:00:00.000Z' }])
    expect((await run({ action: 'unpark', task_id: 't1' })).answer.text).toBe('The task is back on the board.')
    expect((await run({ action: 'remove_wait', task_id: 't1', wait_id: 'blocker-1' })).asked).toEqual([{ kind: 'remove_wait', taskId: 't1', waitId: 'blocker-1' }])
  })

  it('refuses what is incomplete without asking the board, and passes a refusal on', async () => {
    expect((await run({ action: 'remove_wait', task_id: 't1' })).asked).toEqual([])
    expect((await run({ action: 'park', task_id: 't1', until: 'someday' })).answer.isError).toBe(true)
    expect((await run({ action: 'nap', task_id: 't1' })).answer.isError).toBe(true)
    expect((await run({ action: 'park', task_id: 't1' }, 'the task is closed')).answer).toEqual({ text: 'Not done: the task is closed.', isError: true })
  })
})
