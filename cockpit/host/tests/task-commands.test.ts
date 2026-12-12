import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APPROVED_CHECK_STAYS, createTaskCommands, firstLine, MESSAGE_MAX, SCHEDULE_ON, TaskCommandStore, TOGETHER_GRACE_MS, UNDO_WINDOW_MS, type StartOptions, type TaskCommandsDeps } from '../src/application/task-commands.js'

const dir = mkdtempSync(join(tmpdir(), 'cockpit-task-commands-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

type Task = { id: string; status: string; scope?: string; title?: string; properties: Record<string, unknown>; relations?: Array<{ source_id: string; target_id: string; relation: string }> }

const baseWorld = world
/** `agent`: the one this home binds in the space, whose agents are [atlas, motti] in brain order. */
/**
 * The tests' words for a task an agent works on alone (a delegate, a delegation) as the brain holds it since schema 27:
 * its agent, mode autonomous, its checkpoint and its request.
 */
function schema27(t: Task): Task {
  const { delegate, delegation, ...p } = t.properties as Record<string, unknown> & { delegate?: string; delegation?: { agent?: string; checkpoint?: string; requested_at?: string } }
  const agent = delegation?.agent ?? delegate
  if (!agent) return t
  const checkpoint = delegation?.checkpoint ?? (p.checkpoint as string | undefined)
  t.properties = { ...p, agent, mode: 'autonomous', ...(checkpoint ? { checkpoint } : {}), ...(delegation?.requested_at ? { requested_at: delegation.requested_at } : {}) }
  return t
}

function world(tasks: Task[], opts: { bound?: string[]; candidates?: Array<{ id: string; type: string; title: string | null; status: string }>; agent?: string } = {}) {
  const byId = new Map(tasks.map((t) => [t.id, schema27(t)]))
  const posts: Array<{ path: string; body: Record<string, unknown> }> = []
  const brain = {
    async get(path: string, query?: Record<string, unknown>) {
      if (path === '/list') return { engrams: query?.task_id ? (opts.bound ?? []).map((id) => ({ id })) : [] }
      const t = byId.get(path.slice('/engram/'.length))
      if (!t) throw new Error('not found')
      return { ...t, title: t.title ?? t.id, scope: t.scope ?? 'mission.eml', relations: t.relations ?? [] }
    },
    async post(path: string, body: Record<string, unknown>) {
      posts.push({ path, body })
      if (path === '/relate') return { ok: true }
      if (path === '/engram/task') {
        const { title, status, scope, ...props } = body
        const made: Task = { id: `new-${byId.size}`, status: status as string, scope: scope as string, title: title as string, properties: props }
        byId.set(made.id, made)
        return made
      }
      const t = byId.get(/^\/task\/([^/]+)\/track$/.exec(path)![1])!
      const was = t.properties.mode
      for (const [k, v] of Object.entries(body)) {
        if (k === 'text' || k === 'outcome' || k === 'start') continue
        if (k === 'status') t.status = v as string
        else if (v === null) delete t.properties[k]
        else t.properties[k] = v
      }
      // As core settles them (packages/core task-state.ts): autonomous gets its checkpoint and a request, with_you loses it.
      if (body.mode === 'autonomous' && was !== 'autonomous') {
        t.properties.checkpoint ??= 'after'
        if (!('requested_at' in body) && !body.schedule) t.properties.requested_at = new Date(clock.now).toISOString()
      }
      if (body.mode === 'with_you') delete t.properties.requested_at
      if (body.start === true) t.properties.requested_at = new Date(clock.now).toISOString()
      return body.status === 'active' && opts.candidates ? { ...t, reopen_candidates: opts.candidates } : t
    },
  }
  const clock = { now: Date.parse('2026-11-19T10:00:00Z') }
  const changed: string[] = []
  const space = { id: 'main', name: 'Main', shared: false, agent: opts.agent ?? null }
  const store = new TaskCommandStore(join(dir, `${Math.random()}.json`))
  const deps: TaskCommandsDeps = {
    store,
    viewer: 'lara',
    space: (id) => (id === 'main' ? (space as never) : undefined),
    brain: () => brain,
    agentsOf: async () => ['atlas', 'motti'],
    changed: (spaceId) => changed.push(spaceId),
    now: () => clock.now,
    log: () => {},
  }
  const commands = createTaskCommands(deps)
  const later = (ms: number) => { clock.now += ms }
  return { commands, posts, byId, clock, later, changed, store, deps }
}

// A task ready to hand over has a name and a goal.
const owned = (id: string, props: Record<string, unknown> = {}, status = 'planned'): Task => ({ id, status, properties: { assignee_ids: ['lara'], goal: 'Done', ...props } })

describe('hand over', () => {
  it('waits out the undo window, then writes the mode and checkpoint (core adds the request) and the journal once', async () => {
    const w = world([owned('t1')])
    const r = await w.commands.submit({ opId: 'op-1', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
    expect(r).toMatchObject({ ok: true, command: { state: 'pending', undoUntil: new Date(w.clock.now + UNDO_WINDOW_MS).toISOString() } })
    await w.commands.tick()
    expect(w.posts).toEqual([])
    expect(w.commands.held('t1')).toBe(true)

    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    await w.commands.tick()
    // requested when it is applied: the runner's trigger; the status is left alone
    expect(w.posts).toEqual([{ path: '/task/t1/track', body: { agent: 'atlas', mode: 'autonomous', checkpoint: 'after', text: 'Autonomous: atlas works on it on its own, checkpoint after; the owner stays.' } }])
    expect(w.byId.get('t1')!.properties.requested_at).toBe(new Date(w.clock.now).toISOString())
    expect(w.commands.held('t1')).toBe(false)
    expect(w.changed).toContain('main')
  })

  it('Start fresh is the latest switch to autonomous\'s choice: its agent starts in a new session, and the journal says so', async () => {
    const w = world([owned('t1')])
    await w.commands.submit({ opId: 'op-f', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', fresh: true } })
    expect(w.commands.startFresh('t1')).toBe(true)
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts[0].body.text).toBe('Autonomous: atlas works on it on its own, checkpoint after; the owner stays. It starts in a new session (Start fresh).')
    w.later(1000)
    await w.commands.submit({ opId: 'op-c', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
    expect(w.commands.startFresh('t1')).toBe(false)
  })

  it('does the work once for the same operation id', async () => {
    const w = world([owned('t1')])
    const input = { opId: 'op-twice', kind: 'mode' as const, spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous' as const, agent: 'atlas', checkpoint: 'after' } }
    const first = await w.commands.submit(input)
    const second = await w.commands.submit(input)
    expect(second).toEqual(first)
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toHaveLength(1)
  })

  it('undo inside the window leaves no trace; after it, undo is refused', async () => {
    const w = world([owned('t1'), owned('t2')])
    await w.commands.submit({ opId: 'op-u', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
    expect(await w.commands.undo('op-u')).toEqual({ ok: true })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([])

    await w.commands.submit({ opId: 'op-late', kind: 'mode', spaceId: 'main', taskId: 't2', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(await w.commands.undo('op-late')).toEqual({ ok: false, refusal: 'undo_expired' })
    expect(await w.commands.undo('nope')).toEqual({ ok: false, refusal: 'unknown_command' })
  })

  it('carries an open question into the journal and the brief, then clears the wait', async () => {
    const w = world([owned('t1', { agent: 'atlas', mode: 'autonomous', waiting_on: { who: 'lara', kind: 'question', why: 'Count it?' } }, 'active')])
    const r = await w.commands.submit({ opId: 'op-q', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
    expect(r).toMatchObject({ ok: true, command: { carriedQuestion: 'Count it?' } })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts[0].body).toMatchObject({ waits: null })
    expect(w.posts[0].body).not.toHaveProperty('status')
    expect(w.posts[0].body.text).toContain('The open question goes along: "Count it?"')
    expect(w.commands.briefOf('t1')).toContain('Count it?')
    expect(w.commands.questionOf('t1')).toBe('Count it?')
  })

  it('autonomous at a time writes the task\'s schedule and its mode in one write when the window is over: no job, no request', async () => {
    const w = world([owned('t1'), owned('t2', { agent: 'motti', mode: 'autonomous', checkpoint: 'none', schedule: { crons: ['0 8 * * *'], time_zone: 'UTC' } }, 'active')])
    await w.commands.submit({ opId: 'op-s', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { at: '2026-11-20T01:00:00.000Z', timeZone: 'Asia/Singapore' } } })
    await w.commands.submit({ opId: 'op-c', kind: 'mode', spaceId: 'main', taskId: 't2', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { cron: '0 18 * * *', timeZone: 'UTC' } } })
    expect(w.posts).toEqual([])
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([
      // one time: the task's wake-up, for the delegate (a run of it); no request for the runner. The schedule is the
      // task's own field, never part of the delegation (brain schema 25).
      { path: '/task/t1/track', body: { agent: 'atlas', mode: 'autonomous', checkpoint: 'after', schedule: { at: '2026-11-20T01:00:00.000Z', by: 'atlas', time_zone: 'Asia/Singapore' }, text: expect.stringMatching(/^Autonomous, scheduled: atlas works on it on its own from Fri 20 Nov( 2026)? 09:00 \(Asia\/Singapore\), checkpoint after; the owner stays\.$/) } },
      // a repeat rule joins the repeating times the task has
      { path: '/task/t2/track', body: { agent: 'atlas', checkpoint: 'after', schedule: { crons: ['0 8 * * *', '0 18 * * *'], time_zone: 'UTC' }, text: 'Autonomous, scheduled: atlas works on it on its own every day at 18:00 (UTC), checkpoint after; the owner stays.' } },
    ])
    expect(w.store.get('op-s')).toMatchObject({ state: 'applied' })
    expect(w.store.get('op-s')!.effects).toBeUndefined()
    expect(w.byId.get('t1')!.properties.requested_at).toBeUndefined()
  })

  it('a scheduled hand-over is an explicit act on this machine: the cockpit keeps a record for the task; a hand-over now makes none', async () => {
    const w = world([owned('t1'), owned('t2')])
    const kept: string[] = []
    // the record is kept once the schedule is on the task, never before
    w.deps.keepRecord = (spaceId, taskId) => { kept.push(`${spaceId}:${taskId}`); scheduledAtKeep.push(w.byId.get(taskId)!.properties.schedule ?? null) }
    const scheduledAtKeep: unknown[] = []
    const commands = createTaskCommands(w.deps)
    await commands.submit({ opId: 'op-s', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { at: '2026-11-20T01:00:00.000Z', timeZone: 'Asia/Singapore' } } })
    await commands.submit({ opId: 'op-n', kind: 'mode', spaceId: 'main', taskId: 't2', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
    expect(kept).toEqual([])
    w.later(UNDO_WINDOW_MS + 1)
    await commands.tick()
    expect(kept).toEqual(['main:t1'])
    expect(scheduledAtKeep).toEqual([{ at: '2026-11-20T01:00:00.000Z', by: 'atlas', time_zone: 'Asia/Singapore' }])
  })

  it('refuses a repeating time given in another zone than the task\'s repeating times, and says theirs', async () => {
    const w = world([owned('t2', { agent: 'motti', mode: 'autonomous', checkpoint: 'none', schedule: { crons: ['0 8 * * *'], time_zone: 'UTC' } }, 'active')])
    const r = await w.commands.submit({ opId: 'op-z', kind: 'mode', spaceId: 'main', taskId: 't2', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', schedule: { cron: '0 18 * * *', timeZone: 'Asia/Singapore' } } })
    expect(r).toEqual({ ok: false, refusal: 'schedule_zone', message: 'Times of this task are in UTC, and this one was given in Asia/Singapore: give it in UTC.' })
    expect(w.store.get('op-z')).toBeUndefined()
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([])
  })

  it('autonomous now on a task with a schedule writes only agent and checkpoint: the schedule is the task\'s and stays', async () => {
    const schedule = { crons: ['0 8 * * *'], time_zone: 'UTC' }
    const w = world([owned('t1', { agent: 'motti', mode: 'autonomous', checkpoint: 'none', schedule }, 'active')])
    await w.commands.submit({ opId: 'op-n', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    // it runs on its repeating times: they start it, so no start request
    expect(w.posts[0].body).toEqual({ agent: 'atlas', checkpoint: 'after', text: expect.any(String) })
    expect(w.posts[0].body).not.toHaveProperty('schedule')
    expect(w.byId.get('t1')!.properties.schedule).toEqual(schedule)
  })

  it('with you on a task with a schedule switches the mode and leaves the schedule; undo puts both back as they were', async () => {
    const schedule = { crons: ['0 8 * * *'], time_zone: 'UTC' }
    const w = world([owned('t1', { agent: 'atlas', mode: 'autonomous', checkpoint: 'after', schedule }, 'active')])
    await w.commands.submit({ opId: 'op-t', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'with_you', agent: 'atlas', checkpoint: 'after', desk: 'Main' } })
    expect(w.posts[0].body).toMatchObject({ mode: 'with_you' })
    expect(w.posts[0].body).not.toHaveProperty('schedule')
    expect(w.byId.get('t1')!.properties.schedule).toEqual(schedule)
    expect(await w.commands.undo('op-t')).toEqual({ ok: true })
    expect(w.posts[1].body).toMatchObject({ agent: 'atlas', mode: 'autonomous', checkpoint: 'after', schedule })
  })

  it('with you in a desk happens at once, with the brief for the session the page opens; undo puts the task back', async () => {
    const w = world([owned('t1', { waiting_on: { who: 'lara', kind: 'question', why: 'Which list?' } })])
    const r = await w.commands.submit({ opId: 'op-t', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'with_you', agent: 'atlas', checkpoint: 'after', desk: 'Customers' } })
    expect(r).toMatchObject({ ok: true, command: { state: 'applied', brief: expect.stringContaining('Which list?') } })
    expect(w.posts[0].body).toMatchObject({ agent: 'atlas', status: 'active', waits: null })
    expect(w.posts[0].body).not.toHaveProperty('mode')
    expect(w.posts[0].body.text).toMatch(/^With its owner: working on it with atlas in desk Customers\./)
    expect(await w.commands.undo('op-t')).toEqual({ ok: true })
    expect(w.posts[1].body).toEqual({ mode: 'with_you', checkpoint: null, schedule: null, waits: [{ id: 'waiting_on', who: 'lara', kind: 'question', why: 'Which list?' }], status: 'planned', text: 'Mode switch undone; the task is back as it was.' })
  })

  it('refuses what cannot be switched, with a reason', async () => {
    const w = world([owned('t1'), owned('done', {}, 'resolved'), owned('bare', { goal: undefined })])
    const go = (taskId: string, agent = 'atlas') => w.commands.submit({ opId: `op-${taskId}-${agent}`, kind: 'mode', spaceId: 'main', taskId, switchTo: { mode: 'autonomous', agent, checkpoint: 'after' } })
    expect(await go('missing')).toEqual({ ok: false, refusal: 'unknown_task' })
    expect(await go('done')).toEqual({ ok: false, refusal: 'task_closed' })
    expect(await go('t1', 'scout')).toEqual({ ok: false, refusal: 'agent_not_in_space' })
    expect(await go('bare')).toEqual({ ok: false, refusal: 'needs_goal', message: 'An autonomous task needs a goal: what has to be true for it to be done.' })
    expect(await w.commands.submit({ opId: 'y', kind: 'mode', spaceId: 'other', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } }))
      .toEqual({ ok: false, refusal: 'unknown_space' })
  })

  it('a pending command survives a restart and is applied by the next host', async () => {
    const w = world([owned('t1')])
    await w.commands.submit({ opId: 'op-r', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
    const reopened = createTaskCommands({ ...w.deps, store: new TaskCommandStore((w.store as unknown as { file: string }).file) })
    w.later(UNDO_WINDOW_MS + 1)
    await reopened.tick()
    expect(w.posts).toHaveLength(1)
  })
})

describe('close as done, snooze, close', () => {
  it('Close as done closes the task after the window; a task with bound decisions or notes is closed in chat', async () => {
    const w = world([owned('t1', { agent: 'atlas', mode: 'autonomous', waiting_on: { who: 'lara', kind: 'review' } }, 'active')])
    await w.commands.submit({ opId: 'op-ok', kind: 'review', spaceId: 'main', taskId: 't1' })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts[0].body).toEqual({ status: 'resolved', outcome: 'Reviewed and closed by the owner', waits: null, text: 'Closed as done: the owner reviewed the result and closed the task.' })

    const bound = world([owned('t2', {}, 'active')], { bound: ['d1'] })
    expect(await bound.commands.submit({ opId: 'op-b', kind: 'review', spaceId: 'main', taskId: 't2' })).toMatchObject({ ok: false, refusal: 'bound_items' })
  })

  it('parking puts snoozed_until on the task\'s wait in the brain at once, and undo takes it off (v0.23)', async () => {
    const waits = [
      { id: 's1', who: 'lara', kind: 'question', why: 'Which list?', since: '2026-11-19T09:00:00.000Z', session_id: 's1' },
      { id: 'kim', who: 'kim', kind: 'outside', why: 'reply', since: '2026-11-19T09:00:00.000Z' },
    ]
    const w = world([owned('t1', { waits }, 'active')])
    const r = await w.commands.submit({ opId: 'op-z', kind: 'snooze', spaceId: 'main', taskId: 't1', snooze: { key: 'task:t1@2026-11-19T09:00:00.000Z', until: '2026-11-20T01:00:00Z' } })
    expect(r).toMatchObject({ ok: true, command: { state: 'applied', taskId: 't1' } })
    // only the viewer's wait is parked; nothing goes into this cockpit's own store
    expect(w.byId.get('t1')!.properties.waits).toEqual([{ ...waits[0], snoozed_until: '2026-11-20T01:00:00Z' }, waits[1]])
    expect(w.posts[0].body.text).toBe('Parked by the owner until 2026-11-20T01:00:00Z.')
    expect(w.commands.snoozes()).toEqual([])
    expect(await w.commands.undo('op-z')).toEqual({ ok: true })
    expect(w.byId.get('t1')!.properties.waits).toEqual(waits)

    // Bring back now: until "now" takes the snooze off the wait, with its journal line
    await w.commands.submit({ opId: 'op-z2', kind: 'snooze', spaceId: 'main', taskId: 't1', snooze: { key: 'task:t1@2026-11-19T09:00:00.000Z', until: '2026-11-21T01:00:00Z' } })
    await w.commands.submit({ opId: 'op-back', kind: 'snooze', spaceId: 'main', taskId: 't1', snooze: { key: 'task:t1@2026-11-19T09:00:00.000Z', until: 'now' } })
    expect(w.byId.get('t1')!.properties.waits).toEqual(waits)
    expect(w.posts.at(-1)!.body.text).toBe('Unparked by the owner.')

    // open-ended, and refusals
    await w.commands.submit({ opId: 'op-open', kind: 'snooze', spaceId: 'main', taskId: 't1', snooze: { key: 'task:t1@', until: 'open' } })
    expect((w.byId.get('t1')!.properties.waits as Array<Record<string, string>>)[0].snoozed_until).toBe('open')
    expect(await w.commands.submit({ opId: 'op-bad', kind: 'snooze', spaceId: 'main', taskId: 't1', snooze: { key: 'task:t1@', until: 'someday' } })).toEqual({ ok: false, refusal: 'invalid' })
    expect(await w.commands.submit({ opId: 'op-none', kind: 'snooze', spaceId: 'main', taskId: 't1', snooze: { key: 'task:t1@2001-01-01', until: 'open' } })).toEqual({ ok: false, refusal: 'unknown_task' })
  })

  describe('parking names one wait by its id', () => {
    const asked = (id: string, patch: Record<string, unknown> = {}) => ({ id, who: 'lara', kind: 'question', why: `${id}?`, session_id: id, ...patch })
    const DATED = '2026-11-19T09:00:00.000Z'
    const parking = (waits: unknown[]) => {
      const w = world([owned('t1', { waits }, 'active')])
      const park = (opId: string, since: string, until: string, waitId?: string) =>
        w.commands.submit({ opId, kind: 'snooze', spaceId: 'main', taskId: 't1', snooze: { key: `task:t1@${since}`, until }, ...(waitId ? { waitId } : {}) })
      const until = () => (w.byId.get('t1')!.properties.waits as Array<{ id: string; snoozed_until?: string }>).map((x) => [x.id, x.snoozed_until])
      return { w, park, until }
    }

    it('parks, brings back and undoes only the wait it names, also without a since', async () => {
      const { w, park, until } = parking([asked('a'), asked('b'), asked('c', { since: DATED })])
      await park('op-1', '', 'open', 'a')
      expect(until()).toEqual([['a', 'open'], ['b', undefined], ['c', undefined]])
      await park('op-2', '', 'open', 'b')
      expect(await w.commands.undo('op-2')).toEqual({ ok: true })
      expect(until()).toEqual([['a', 'open'], ['b', undefined], ['c', undefined]])
      await park('op-3', '', 'now', 'a')
      expect(until()).toEqual([['a', undefined], ['b', undefined], ['c', undefined]])
    })

    it('undo takes back the park of a wait whose since is no date, which the write leaves out', async () => {
      const { w, park, until } = parking([asked('a', { since: 'soon' })])
      await park('op-1', 'soon', 'open', 'a')
      expect(until()).toEqual([['a', 'open']])
      expect(await w.commands.undo('op-1')).toEqual({ ok: true })
      expect(until()).toEqual([['a', undefined]])
    })

    it('undo puts back what was parked before: after Bring back now, and after parking the whole task', async () => {
      const { w, park, until } = parking([asked('a', { since: DATED, snoozed_until: 'open' }), asked('b', { since: DATED })])
      await park('op-back', DATED, 'now', 'a')
      expect(await w.commands.undo('op-back')).toEqual({ ok: true })
      expect(until()).toEqual([['a', 'open'], ['b', undefined]])
      await park('op-all', '', '2026-11-21T01:00:00Z')
      expect(until()).toEqual([['a', '2026-11-21T01:00:00Z'], ['b', '2026-11-21T01:00:00Z']])
      expect(await w.commands.undo('op-all')).toEqual({ ok: true })
      expect(until()).toEqual([['a', 'open'], ['b', undefined]])
    })

    it('leaves the session\'s next wait alone: park and undo are refused once the wait was replaced', async () => {
      const { w, park, until } = parking([asked('a', { since: DATED, snoozed_until: 'open' })])
      await park('op-back', DATED, 'now', 'a')
      w.byId.get('t1')!.properties.waits = [asked('a', { since: '2026-11-19T09:59:00.000Z' })]
      const written = w.posts.length
      expect(await w.commands.undo('op-back')).toEqual({ ok: false, refusal: 'unknown_wait' })
      expect(await park('op-stale', DATED, 'open', 'a')).toEqual({ ok: false, refusal: 'unknown_wait' })
      expect(until()).toEqual([['a', undefined]])
      expect(w.posts).toHaveLength(written)
    })

    it('undo finds the wait whose since the brain wrote in another form of the same moment', async () => {
      const { w, park, until } = parking([asked('a', { since: '2026-11-19T10:00:00+01:00' }), asked('b', { since: '2026-11-19 09:00:00' }), asked('c', { since: '2026-11-19' })])
      const stored = { a: DATED, b: DATED, c: '2026-11-19T00:00:00.000Z' } as Record<string, string>
      for (const [id, since] of [['a', '2026-11-19T10:00:00+01:00'], ['b', '2026-11-19 09:00:00'], ['c', '2026-11-19']]) {
        await park(`op-${id}`, since, 'open', id)
        w.byId.get('t1')!.properties.waits = (w.byId.get('t1')!.properties.waits as Array<{ id: string }>).map((x) => ({ ...x, since: stored[x.id] }))
        expect(await w.commands.undo(`op-${id}`)).toEqual({ ok: true })
      }
      expect(until()).toEqual([['a', undefined], ['b', undefined], ['c', undefined]])
      expect(w.posts.at(-1)!.body.text).toBe('Parking undone by the owner.')
    })

    it('records the waits as the write that went through read them, when another write came in between', async () => {
      const { w, park, until } = parking([asked('a', { since: DATED })])
      const { brain } = w.deps
      let raced = false
      w.deps.brain = () => ({ ...brain({} as never)!, post: async (path: string, body: Record<string, unknown>) => {
        if (!raced) {
          raced = true
          w.byId.get('t1')!.properties.waits = [asked('a', { since: DATED, snoozed_until: 'open' })]
          throw Object.assign(new Error('conflict'), { status: 409 })
        }
        return brain({} as never)!.post(path, body)
      } }) as never
      await park('op-1', DATED, '2026-11-21T01:00:00Z', 'a')
      expect(await w.commands.undo('op-1')).toEqual({ ok: true })
      expect(until()).toEqual([['a', 'open']])
    })

    it('a write that failed can be tried again, and keeps this cockpit\'s own snooze; a task that is gone cannot', async () => {
      const { w, park } = parking([asked('a', { since: DATED })])
      const own = [{ key: `task:t1@${DATED}`, until: '2026-11-21T01:00:00Z' }]
      w.store.setSnoozes(own)
      const { brain } = w.deps
      const failing = (part: 'get' | 'post', status: number) => () => ({ ...brain({} as never)!, [part]: async () => { throw Object.assign(new Error('down'), { status }) } }) as never
      for (const part of ['get', 'post'] as const) {
        w.deps.brain = failing(part, 0)
        expect(await park(`op-${part}`, DATED, 'now', 'a')).toMatchObject({ ok: false, refusal: 'no_brain' })
      }
      w.deps.brain = failing('get', 404)
      expect(await park('op-gone', DATED, 'now', 'a')).toMatchObject({ ok: false, refusal: 'unknown_task' })
      expect(w.commands.snoozes()).toEqual(own)
      w.deps.brain = brain
      await park('op-ok', DATED, 'open', 'a')
      w.deps.brain = failing('get', 404)
      expect(await w.commands.undo('op-ok')).toEqual({ ok: false, refusal: 'unknown_wait' })
      expect(w.store.get('op-ok')!.state).toBe('applied')
    })

    it('Bring back and Undo take this cockpit\'s own snooze off once the wait is written; parking leaves it', async () => {
      const { w, park } = parking([asked('a', { since: DATED })])
      const own = [{ key: `task:t1@${DATED}`, until: '2026-11-21T01:00:00Z' }]
      w.store.setSnoozes(own)
      await park('op-1', DATED, 'open', 'a')
      expect(w.commands.snoozes()).toEqual(own)
      await w.commands.undo('op-1')
      expect(w.commands.snoozes()).toEqual([])
      w.store.setSnoozes(own)
      await park('op-2', DATED, 'now', 'a')
      expect(w.commands.snoozes()).toEqual([])
    })

    it('undo without a brain is refused; a command stored without what it changed unparks by its key', async () => {
      const { w, park, until } = parking([asked('a', { since: DATED })])
      await park('op-1', DATED, 'open', 'a')
      const { brain } = w.deps
      w.deps.brain = () => null
      expect(await w.commands.undo('op-1')).toEqual({ ok: false, refusal: 'no_brain' })
      w.deps.brain = brain
      const { parked: _parked, ...older } = w.store.get('op-1')!
      w.store.put(older as never, w.clock.now)
      expect(await w.commands.undo('op-1')).toEqual({ ok: true })
      expect(until()).toEqual([['a', undefined]])
    })

    it('undo that cannot be written is refused and can be tried again', async () => {
      const { w, park, until } = parking([asked('a', { since: DATED })])
      await park('op-1', DATED, 'open', 'a')
      const { brain } = w.deps
      w.deps.brain = () => ({ ...brain({} as never)!, post: async () => { throw new Error('down') } }) as never
      expect(await w.commands.undo('op-1')).toEqual({ ok: false, refusal: 'no_brain' })
      w.deps.brain = brain
      expect(await w.commands.undo('op-1')).toEqual({ ok: true })
      expect(until()).toEqual([['a', undefined]])
    })
  })

  it('close drops a task not needed after the window; undo inside it leaves the task as it was', async () => {
    const w = world([owned('t1', { agent: 'atlas', mode: 'autonomous' }, 'active'), owned('t2')])
    await w.commands.submit({ opId: 'op-c1', kind: 'close', spaceId: 'main', taskId: 't1' })
    await w.commands.submit({ opId: 'op-c2', kind: 'close', spaceId: 'main', taskId: 't2' })
    // Nothing starts on a task its owner is closing, for as long as they can undo it.
    expect(['t1', 't2', 'p1'].map((id) => w.commands.ending(id))).toEqual([true, true, false])
    expect(await w.commands.undo('op-c2')).toEqual({ ok: true })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts.map((p) => p.path)).toEqual(['/task/t1/track'])
    expect(w.posts[0].body).toEqual({ status: 'invalidated', outcome: 'Closed by the owner on the task board', waits: null, text: 'Closed on the task board by the owner: not needed.' })
    expect(w.byId.get('t2')!.status).toBe('planned')
  })

  it('refuses to close a closed task, one with open steps, or one with bound decisions or notes', async () => {
    const steps = { relations: [{ source_id: 's1', target_id: 'p1', relation: 'part_of' }, { source_id: 's2', target_id: 'p1', relation: 'part_of' }] }
    const w = world([{ ...owned('p1', {}, 'active'), ...steps }, owned('s1', {}, 'resolved'), owned('s2'), owned('done', {}, 'resolved')])
    expect(await w.commands.submit({ opId: 'op-1', kind: 'close', spaceId: 'main', taskId: 'done' })).toMatchObject({ ok: false, refusal: 'task_closed' })
    expect(await w.commands.submit({ opId: 'op-2', kind: 'close', spaceId: 'main', taskId: 'p1' })).toMatchObject({ ok: false, refusal: 'open_steps' })
    w.byId.get('s2')!.status = 'invalidated'
    expect(await w.commands.submit({ opId: 'op-3', kind: 'close', spaceId: 'main', taskId: 'p1' })).toMatchObject({ ok: true })

    const bound = world([owned('t3', {}, 'active')], { bound: ['n1'] })
    expect(await bound.commands.submit({ opId: 'op-4', kind: 'close', spaceId: 'main', taskId: 't3' })).toMatchObject({ ok: false, refusal: 'bound_items' })
  })
})

describe('Close as done on a task with open steps', () => {
  it('is refused at the click, not after the undo window, as Close is', async () => {
    const steps = { relations: [{ source_id: 's1', target_id: 'p1', relation: 'part_of' }] }
    const review = { id: 'r1', who: 'lara', kind: 'review', why: 'Review: done', since: '2026-11-19T08:00:00.000Z' }
    const w = world([{ ...owned('p1', { agent: 'atlas', mode: 'autonomous', waits: [review] }, 'active'), ...steps }, owned('s1', {}, 'active')])
    expect(await w.commands.submit({ opId: 'op-r', kind: 'review', spaceId: 'main', taskId: 'p1' })).toMatchObject({ ok: false, refusal: 'open_steps' })
    expect(w.store.get('op-r')).toBeUndefined()
    w.byId.get('s1')!.status = 'resolved'
    expect(await w.commands.submit({ opId: 'op-r2', kind: 'review', spaceId: 'main', taskId: 'p1' })).toMatchObject({ ok: true, command: { state: 'pending' } })
  })
})

describe('Got it', () => {
  const review = { id: 's1', who: 'lara', kind: 'review', why: 'Review: brief written.', since: '2026-11-19T08:00:00.000Z', session_id: 's1' }
  const question = { id: 's2', who: 'lara', kind: 'question', why: 'Which list?', since: '2026-11-19T08:30:00.000Z', session_id: 's2' }
  const outside = { id: 'kim', who: 'kim', kind: 'outside', why: 'reply', since: '2026-11-19T07:00:00.000Z' }

  it('takes off the review at once, without closing the task or waking anyone, and says so in the journal', async () => {
    const w = world([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [review, question, outside] }, 'active')])
    const r = await w.commands.submit({ opId: 'op-g', kind: 'got_it', spaceId: 'main', taskId: 't1', waitId: 's1' })
    expect(r).toMatchObject({ ok: true, command: { kind: 'got_it', state: 'applied' } })
    expect(w.byId.get('t1')!.status).toBe('active')
    expect(w.byId.get('t1')!.properties.waits).toEqual([question, outside])
    expect(w.posts.at(-1)!.body.text).toBe('lara got it: Review: brief written.')
    // The same opId again does nothing more.
    await w.commands.submit({ opId: 'op-g', kind: 'got_it', spaceId: 'main', taskId: 't1', waitId: 's1' })
    expect(w.posts.filter((p) => p.path === '/task/t1/track')).toHaveLength(1)
  })

  it('takes off a question and a do too; refuses an outside wait, an unknown one and a closed task', async () => {
    const w = world([owned('t1', { waits: [question, outside, { id: 'd', who: 'lara', kind: 'do', why: 'Sign' }] }, 'active'), owned('done', { waits: [review] }, 'resolved')])
    expect(await w.commands.submit({ opId: 'op-q', kind: 'got_it', spaceId: 'main', taskId: 't1', waitId: 's2' })).toMatchObject({ ok: true })
    expect(await w.commands.submit({ opId: 'op-d', kind: 'got_it', spaceId: 'main', taskId: 't1', waitId: 'd' })).toMatchObject({ ok: true })
    expect(w.byId.get('t1')!.properties.waits).toEqual([outside])
    expect(await w.commands.submit({ opId: 'op-o', kind: 'got_it', spaceId: 'main', taskId: 't1', waitId: 'kim' })).toMatchObject({ ok: false, refusal: 'unknown_wait' })
    expect(await w.commands.submit({ opId: 'op-c', kind: 'got_it', spaceId: 'main', taskId: 'done', waitId: 's1' })).toMatchObject({ ok: false, refusal: 'task_closed' })
    expect(await w.commands.submit({ opId: 'op-i', kind: 'got_it', spaceId: 'main', taskId: 't1' })).toMatchObject({ ok: false, refusal: 'invalid' })
  })
})

describe('reopen', () => {
  it('a reopen drops a start request, so nothing starts without a new switch to autonomous (v0.23)', async () => {
    const delegation = { agent: 'atlas', checkpoint: 'after', requested_at: '2026-11-19T09:00:00.000Z' }
    const w = world([owned('t1', { agent: 'atlas', mode: 'autonomous', checkpoint: 'after', delegation }, 'resolved')])
    await w.commands.submit({ opId: 'op-rq', kind: 'reopen', spaceId: 'main', taskId: 't1' })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts[0].body).toEqual({ status: 'active', waits: null, requested_at: null, text: 'Reopened on the task board by the owner.' })
    expect(w.byId.get('t1')!.properties).toMatchObject({ agent: 'atlas', mode: 'autonomous', checkpoint: 'after' })
  })

  it('reopens a closed task as active after the window: wait cleared, agent, mode and checkpoint kept, nothing started', async () => {
    const w = world([owned('t1', { agent: 'atlas', mode: 'autonomous', checkpoint: 'after', waiting_on: { who: 'lara', kind: 'review' } }, 'resolved')])
    const r = await w.commands.submit({ opId: 'op-r', kind: 'reopen', spaceId: 'main', taskId: 't1', reason: 'Lara found a bug' })
    expect(r).toMatchObject({ ok: true, command: { state: 'pending', kind: 'reopen' } })
    await w.commands.tick()
    expect(w.posts).toEqual([])
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([{ path: '/task/t1/track', body: { status: 'active', waits: null, text: 'Reopened on the task board by the owner. Why: Lara found a bug' } }])
    expect(w.byId.get('t1')).toMatchObject({ status: 'active', properties: { agent: 'atlas', mode: 'autonomous', checkpoint: 'after' } })
    // waits: null clears the wait; core clears waiting_on with it (packages/core task-state.ts)
  })

  it('undo inside the window leaves the task closed; the same opId twice reopens once', async () => {
    const w = world([owned('t1', {}, 'invalidated'), owned('t2', {}, 'resolved')])
    await w.commands.submit({ opId: 'op-u', kind: 'reopen', spaceId: 'main', taskId: 't1' })
    expect(await w.commands.undo('op-u')).toEqual({ ok: true })
    await w.commands.submit({ opId: 'op-2', kind: 'reopen', spaceId: 'main', taskId: 't2' })
    await w.commands.submit({ opId: 'op-2', kind: 'reopen', spaceId: 'main', taskId: 't2' })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts.map((p) => p.path)).toEqual(['/task/t2/track'])
    expect(w.byId.get('t1')!.status).toBe('invalidated')
  })

  it('refuses an open task, an unknown one, another owner\'s, a replaced one and one under a closed parent', async () => {
    const w = world([
      owned('open', {}, 'active'),
      { id: 'theirs', status: 'resolved', properties: { assignee_ids: ['dominik'] } },
      { ...owned('old', {}, 'resolved'), relations: [{ source_id: 'new', target_id: 'old', relation: 'supersedes' }] },
      { ...owned('new', { display_title: 'The new plan' }, 'active') },
      owned('gone', {}, 'superseded'),
      { ...owned('step', {}, 'resolved'), relations: [{ source_id: 'step', target_id: 'parent', relation: 'part_of' }] },
      owned('parent', { display_title: 'Big parent' }, 'resolved'),
    ])
    const reopen = (taskId: string) => w.commands.submit({ opId: `op-${taskId}`, kind: 'reopen', spaceId: 'main', taskId })
    expect(await reopen('open')).toMatchObject({ ok: false, refusal: 'task_open' })
    expect(await reopen('nope')).toMatchObject({ ok: false, refusal: 'unknown_task' })
    expect(await reopen('theirs')).toMatchObject({ ok: false, refusal: 'not_owner', message: expect.stringContaining('dominik') })
    expect(await reopen('old')).toMatchObject({ ok: false, refusal: 'superseded', message: expect.stringContaining('The new plan') })
    expect(await reopen('gone')).toMatchObject({ ok: false, refusal: 'superseded' })
    expect(await reopen('step')).toMatchObject({ ok: false, refusal: 'parent_closed', message: expect.stringContaining('Big parent') })
    // Once the replacement is dropped and the parent is open again, both may come back.
    w.byId.get('new')!.status = 'invalidated'
    w.byId.get('parent')!.status = 'active'
    expect(await reopen('old')).toMatchObject({ ok: true })
    expect(await reopen('step')).toMatchObject({ ok: true })
    expect(w.posts).toEqual([])
  })

  it('leaves closed steps closed and lists what closed with the task for the chat', async () => {
    const steps = { relations: [{ source_id: 's1', target_id: 'p1', relation: 'part_of' }, { source_id: 's2', target_id: 'p1', relation: 'part_of' }] }
    const w = world([{ ...owned('p1', {}, 'resolved'), ...steps }, owned('s1', {}, 'resolved'), owned('s2', {}, 'invalidated')],
      { candidates: [{ id: 'd1', type: 'decision', title: 'use-postgres', status: 'resolved' }] })
    await w.commands.submit({ opId: 'op-p', kind: 'reopen', spaceId: 'main', taskId: 'p1' })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts[0].body.text).toBe('Reopened on the task board by the owner. 2 closed sub-tasks stay closed.')
    expect(w.posts[1].body.text).toContain('decision use-postgres (d1)')
    expect(w.byId.get('s1')!.status).toBe('resolved')
    expect(w.commands.reopenedWith('p1')).toEqual([{ id: 'd1', type: 'decision', title: 'use-postgres' }])
  })

  it('fails instead of reopening when the task changed in the window', async () => {
    const w = world([owned('t1', {}, 'resolved')])
    await w.commands.submit({ opId: 'op-f', kind: 'reopen', spaceId: 'main', taskId: 't1' })
    w.byId.get('t1')!.status = 'active'
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([])
    expect(w.store.get('op-f')).toMatchObject({ state: 'failed', error: 'task_open' })
  })
})

describe('with you in a session ends (B2)', () => {
  /** A world whose sessions on the task are listed by `sessions` (createdAt, archived). */
  const together = (props: Record<string, unknown> = {}, status = 'planned') => {
    const w = world([owned('t1', props, status)])
    const sessions: Array<{ createdAt: string; archived: boolean }> = []
    const commands = createTaskCommands({
      ...w.deps,
      sessionsSince: (_taskId, since) => {
        const on = sessions.filter((s) => Date.parse(s.createdAt) >= Date.parse(since))
        return { total: on.length, open: on.filter((s) => !s.archived).length }
      },
    })
    const open = () => { sessions.push({ createdAt: new Date(w.clock.now + 1000).toISOString(), archived: false }); return sessions.at(-1)! }
    return { ...w, commands, sessions, open }
  }
  const workOnItNow = { mode: 'with_you' as const, agent: 'atlas', checkpoint: 'after', desk: 'Main' }

  it('holds the runner off while the session is open, then records the end once it is put away (the task stays with you)', async () => {
    const w = together()
    await w.commands.submit({ opId: 'op-tg', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: workOnItNow })
    expect(w.byId.get('t1')!.properties.mode).not.toBe('autonomous')
    expect(w.commands.together('t1')).toBe(true)
    // Before the page opened the pane, and while it is open: nothing is released.
    await w.commands.tick()
    const pane = w.open()
    w.later(60_000)
    await w.commands.tick()
    expect(w.posts).toHaveLength(1)
    expect(w.commands.together('t1')).toBe(true)

    pane.archived = true
    await w.commands.tick()
    // The task stays with its owner: nothing is written on its end.
    expect(w.posts).toHaveLength(1)
    expect(w.commands.together('t1')).toBe(false)
    await w.commands.tick()
    expect(w.posts).toHaveLength(1)
  })

  it('with you revokes a runner request still queued for the task, before the write', async () => {
    const base = together()
    const superseded: Array<[string, number]> = []
    const commands = createTaskCommands({ ...base.deps, supersedeRunner: (taskId) => superseded.push([taskId, base.posts.length]) })
    await commands.submit({ opId: 'op-now', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: workOnItNow })
    expect(superseded).toEqual([['t1', 0]])
    // Autonomous leaves a queued request alone: it is what the runner is to start.
    await commands.submit({ opId: 'op-del', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
    expect(superseded).toHaveLength(1)
  })

  it('a mode switch undone after a request was queued says so', async () => {
    const w = together()
    const since = new Date(w.clock.now).toISOString()
    await w.commands.submit({ opId: 'op-u', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
    expect(w.commands.undoneSince('t1', since)).toBe(false)
    await w.commands.undo('op-u')
    expect(w.commands.undoneSince('t1', since)).toBe(true)
    expect(w.commands.undoneSince('t1', new Date(w.clock.now + 1).toISOString())).toBe(false)
  })

  it('with you opens the task\'s own session: no desk needed, the mode goes to with_you, and it lasts while that session is open', async () => {
    const delegation = { agent: 'atlas', checkpoint: 'after', requested_at: '2026-11-19T09:00:00.000Z' }
    const base = together({ delegate: 'atlas', delegation }, 'active')
    let open = true
    const commands = createTaskCommands({ ...base.deps, ownSession: (id) => (id === 't1' ? 'desk-1' : null), sessionOpen: (id) => id === 'desk-1' && open })
    const r = await commands.submit({ opId: 'op-take', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'with_you', agent: 'atlas' } })
    expect(r).toMatchObject({ ok: true, command: { state: 'applied', tookOver: 'desk-1' } })
    expect(base.posts[0].body).toMatchObject({ mode: 'with_you' })
    expect(base.posts[0].body.text).toBe('With its owner: taken over in its session. atlas no longer works on it on its own; a turn it is in finishes first.')
    expect(base.byId.get('t1')!.properties.requested_at).toBeUndefined()
    expect(commands.together('t1')).toBe(true)
    // no session opened since, but the one it took over is open: it outlasts the grace time
    base.later(TOGETHER_GRACE_MS + 1000)
    await commands.tick()
    expect(commands.together('t1')).toBe(true)
    open = false
    await commands.tick()
    expect(commands.together('t1')).toBe(false)
  })

  it('with you on a task without an own session and without a desk only switches the mode: nothing starts', async () => {
    const w = together({ delegate: 'atlas', checkpoint: 'after' }, 'active')
    const commands = createTaskCommands({ ...w.deps, ownSession: () => null })
    const r = await commands.submit({ opId: 'op-nodesk', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'with_you', agent: 'atlas' } })
    expect(r).toMatchObject({ ok: true, command: { state: 'applied' } })
    expect(r.ok && r.command.tookOver).toBeUndefined()
    expect(w.posts[0].body).toEqual({ mode: 'with_you', text: 'With its owner. atlas no longer works on it on its own; a turn it is in finishes first.' })
  })

  it('releases it when no session ever opened, after the grace time', async () => {
    const w = together()
    await w.commands.submit({ opId: 'op-tg2', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: workOnItNow })
    w.later(TOGETHER_GRACE_MS - 1000)
    await w.commands.tick()
    expect(w.commands.together('t1')).toBe(true)
    w.later(2000)
    await w.commands.tick()
    expect(w.commands.together('t1')).toBe(false)
    expect(w.byId.get('t1')!.properties.mode).not.toBe('autonomous')
  })

  it('a later switch to autonomous replaces it: the runner may start the agent', async () => {
    const w = together()
    await w.commands.submit({ opId: 'op-tg3', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: workOnItNow })
    const pane = w.open()
    w.later(60_000)
    await w.commands.submit({ opId: 'op-now', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after' } })
    expect(w.commands.together('t1')).toBe(false)
    w.later(UNDO_WINDOW_MS + 1)
    pane.archived = true
    await w.commands.tick()
    expect(w.byId.get('t1')!.properties).toMatchObject({ agent: 'atlas', mode: 'autonomous', checkpoint: 'after' })
    expect(w.posts.some((p) => p.body.mode === 'with_you')).toBe(false)
    expect(w.commands.autonomousAt('t1')).toBe(new Date(Date.parse('2026-11-19T10:00:00Z') + 60_000).toISOString())
  })

  it('leaves a task whose agent changed meanwhile, or that was undone, as it is', async () => {
    const w = together()
    await w.commands.submit({ opId: 'op-tg4', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: workOnItNow })
    w.byId.get('t1')!.properties.agent = 'motti'
    w.open().archived = true
    await w.commands.tick()
    expect(w.byId.get('t1')!.properties.agent).toBe('motti')
    expect(w.commands.together('t1')).toBe(false)

    const u = together()
    await u.commands.submit({ opId: 'op-tg5', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: workOnItNow })
    expect(await u.commands.undo('op-tg5')).toEqual({ ok: true })
    expect(u.commands.together('t1')).toBe(false)
  })

  it('keeps an open with-you session past the week other commands are kept', async () => {
    const w = together()
    await w.commands.submit({ opId: 'op-tg6', kind: 'mode', spaceId: 'main', taskId: 't1', switchTo: workOnItNow })
    w.open()
    w.later(8 * 24 * 60 * 60 * 1000)
    await w.commands.submit({ opId: 'op-snooze', kind: 'snooze', spaceId: 'main', snooze: { key: 'x', until: new Date(w.clock.now + 60_000).toISOString() } })
    expect(w.commands.together('t1')).toBe(true)
  })
})

describe('send in a closed task\'s chat', () => {
  const chatWorld = (tasks: Task[], opts: { newest?: string | null; delivers?: boolean; starts?: string | null } = {}) => {
    const w = world(tasks)
    const delivered: Array<{ sessionId: string; text: string }> = []
    const started: Array<{ taskId: string; prompt: string }> = []
    const commands = createTaskCommands({
      ...w.deps,
      newestSessionOn: () => opts.newest === undefined ? 's-newest' : opts.newest,
      deliver: async (sessionId, text) => { delivered.push({ sessionId, text }); return opts.delivers ?? true },
      startOnTask: async (_space, taskId, prompt) => { started.push({ taskId, prompt }); return opts.starts === undefined ? 's-started' : opts.starts },
    })
    return { ...w, commands, delivered, started }
  }

  it('reopens after the undo window, then gives the message to the newest session', async () => {
    const w = chatWorld([owned('t1', { agent: 'atlas', mode: 'autonomous', checkpoint: 'before' }, 'resolved')])
    const r = await w.commands.submit({ opId: 'op-s', kind: 'reopen', spaceId: 'main', taskId: 't1', message: 'One more thing:\nthe badge is off' })
    expect(r).toMatchObject({ ok: true, command: { state: 'pending' } })
    await w.commands.tick()
    expect(w.delivered).toEqual([])
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.byId.get('t1')!.status).toBe('active')
    expect(w.posts[0].body.text).toBe('Reopened by writing in its chat: "One more thing:".')
    expect(w.delivered).toEqual([{ sessionId: 's-newest', text: 'One more thing:\nthe badge is off' }])
    expect(w.started).toEqual([])
    expect(w.store.get('op-s')).toMatchObject({ state: 'applied', continued: { sessionId: 's-newest', how: 'delivered' } })
  })

  it('undo inside the window: the task stays closed and no session gets the message', async () => {
    const w = chatWorld([owned('t1', {}, 'resolved')])
    await w.commands.submit({ opId: 'op-u', kind: 'reopen', spaceId: 'main', taskId: 't1', message: 'hello' })
    expect(await w.commands.undo('op-u')).toEqual({ ok: true })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.byId.get('t1')!.status).toBe('resolved')
    expect(w.delivered).toEqual([])
  })

  it('starts a session with the message when the task has none, or the newest can\'t take it', async () => {
    const none = chatWorld([owned('t1', {}, 'resolved')], { newest: null })
    await none.commands.submit({ opId: 'op-n', kind: 'reopen', spaceId: 'main', taskId: 't1', message: 'go on' })
    none.later(UNDO_WINDOW_MS + 1)
    await none.commands.tick()
    expect(none.started).toEqual([{ taskId: 't1', prompt: 'go on' }])
    expect(none.store.get('op-n')).toMatchObject({ continued: { sessionId: 's-started', how: 'started' } })

    const refused = chatWorld([owned('t1', {}, 'resolved')], { delivers: false, starts: null })
    await refused.commands.submit({ opId: 'op-f', kind: 'reopen', spaceId: 'main', taskId: 't1', message: 'go on' })
    refused.later(UNDO_WINDOW_MS + 1)
    await refused.commands.tick()
    expect(refused.byId.get('t1')!.status).toBe('active')
    expect(refused.store.get('op-f')).toMatchObject({ state: 'applied', continued: { how: 'failed' } })
  })

  it('after a crash between the reopen and the delivery, the retry still gives the message once', async () => {
    const w = chatWorld([owned('t1', {}, 'active')])
    // As the store holds it when the host died right after the reopen was recorded.
    w.store.put({ opId: 'op-c', kind: 'reopen', spaceId: 'main', taskId: 't1', message: 'go on', createdAt: '', undoUntil: new Date(w.clock.now - 1).toISOString(), state: 'pending', reopened: { items: [], closedSteps: 0 } }, w.clock.now)
    await w.commands.tick()
    expect(w.posts).toEqual([])
    expect(w.delivered).toEqual([{ sessionId: 's-newest', text: 'go on' }])
    expect(w.store.get('op-c')).toMatchObject({ state: 'applied', continued: { how: 'delivered' } })
  })

  it('refuses an empty or oversized message with what to change, and keeps the reopen rules', async () => {
    const w = chatWorld([owned('t1', {}, 'resolved'), { id: 'theirs', status: 'resolved', properties: { assignee_ids: ['dominik'] } }])
    expect(await w.commands.submit({ opId: 'a', kind: 'reopen', spaceId: 'main', taskId: 't1', message: '  ' })).toMatchObject({ ok: false, refusal: 'invalid', message: expect.stringContaining(`at most ${MESSAGE_MAX}`) })
    expect(await w.commands.submit({ opId: 'b', kind: 'reopen', spaceId: 'main', taskId: 't1', message: 'x'.repeat(MESSAGE_MAX + 1) })).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(await w.commands.submit({ opId: 'c', kind: 'reopen', spaceId: 'main', taskId: 'theirs', message: 'hi' })).toMatchObject({ ok: false, refusal: 'not_owner' })
  })

  it('firstLine is the flat first line, cut at 120 characters', () => {
    expect(firstLine('  a   b\nsecond')).toBe('a b')
    expect(firstLine('y'.repeat(200))).toHaveLength(120)
  })
})

describe('as follow-up', () => {
  it('makes a planned task in the same project with owner, agent and checkpoint, linked to the one it follows', async () => {
    const w = world([{ ...owned('t1', { agent: 'atlas', mode: 'autonomous', checkpoint: 'before', display_title: 'Build the fold' }, 'resolved'), scope: 'mission.ui', title: 'build-fold' }])
    const r = await w.commands.submit({ opId: 'op-f', kind: 'follow_up', spaceId: 'main', taskId: 't1', message: 'Now the phone layout' })
    expect(r).toMatchObject({ ok: true, command: { state: 'pending', kind: 'follow_up' } })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    const created = w.posts.find((p) => p.path === '/engram/task')!.body
    expect(created).toEqual({
      title: 'follow-up-build-fold', display_title: 'Follow-up: Build the fold', content: 'Now the phone layout', scope: 'mission.ui', status: 'planned',
      assignee_ids: ['lara'], agent: 'atlas', checkpoint: 'before',
    })
    const id = w.store.get('op-f')!.followUp!.taskId
    expect(w.posts.find((p) => p.path === '/relate')!.body).toMatchObject({ source_id: id, target_id: 't1', relation: 'derived_from' })
    expect(w.posts.filter((p) => p.path.endsWith('/track')).map((p) => p.path)).toEqual([`/task/${id}/track`, '/task/t1/track'])
    expect(w.byId.get('t1')!.status).toBe('resolved')
    expect(w.store.get('op-f')).toMatchObject({ state: 'applied', followUp: { taskId: id, linked: true, journaled: true } })
  })

  it('refuses without a message, an unknown task, or someone else\'s task; undo makes nothing', async () => {
    const w = world([owned('t1', {}, 'resolved'), { id: 'theirs', status: 'resolved', properties: { assignee_ids: ['dominik'] } }])
    expect(await w.commands.submit({ opId: 'a', kind: 'follow_up', spaceId: 'main', taskId: 't1' })).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(await w.commands.submit({ opId: 'b', kind: 'follow_up', spaceId: 'main', taskId: 'nope', message: 'x' })).toMatchObject({ ok: false, refusal: 'unknown_task' })
    expect(await w.commands.submit({ opId: 'c', kind: 'follow_up', spaceId: 'main', taskId: 'theirs', message: 'x' })).toMatchObject({ ok: false, refusal: 'not_owner' })
    await w.commands.submit({ opId: 'd', kind: 'follow_up', spaceId: 'main', taskId: 't1', message: 'x' })
    await w.commands.undo('d')
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([])
  })
})

describe('writing in a closed task\'s session', () => {
  it('reopens a closed task, leaves an open one, and journals why one that can\'t reopen stays closed', async () => {
    const w = world([
      owned('done', {}, 'resolved'),
      owned('open', {}, 'active'),
      { id: 'theirs', status: 'resolved', properties: { assignee_ids: ['dominik'] } },
    ])
    expect(await w.commands.reopenByWriting('main', 'done')).toBe('reopened')
    expect(w.byId.get('done')!.status).toBe('active')
    expect(w.posts[0]).toEqual({ path: '/task/done/track', body: { status: 'active', waits: null, text: 'Reopened by writing in its chat.' } })
    expect(await w.commands.reopenByWriting('main', 'open')).toBe('open')
    expect(await w.commands.reopenByWriting('main', 'theirs')).toBe('refused')
    expect(w.byId.get('theirs')!.status).toBe('resolved')
    expect(w.posts.at(-1)!.body.text).toContain('stays closed')
    expect(await w.commands.reopenByWriting('elsewhere', 'done')).toBe('refused')
  })
})

// A task that has a schedule is not closed: accepting its review approves one run, Close is refused,
// End schedule clears it and closes the task, and a run that comes due on a closed task reopens it.
describe('a task whose schedule is still on', () => {
  type TestJob = { id: string; name: string }
  const REPEATS = { crons: ['0 8 * * *'], time_zone: 'UTC' }
  /** The world with repeating times on each task named in `scheduledTasks`: the task holds them, in its own schedule field. */
  const scheduledWorld = (tasks: Task[], scheduledTasks: Record<string, TestJob[]> = {}, opts: Parameters<typeof world>[1] = {}) => {
    const w = world(tasks, opts)
    const ended: string[] = []
    const set = (taskId: string, on: boolean) => {
      const t = w.byId.get(taskId)
      if (!t) return
      if (on) t.properties.schedule ??= REPEATS
      else delete t.properties.schedule
    }
    for (const id of Object.keys(scheduledTasks)) set(id, true)
    w.deps.endRecord = (_spaceId, taskId) => { ended.push(taskId) }
    return { ...w, ended, schedule: (taskId: string) => set(taskId, true), unschedule: (taskId: string) => set(taskId, false) }
  }
  const job = (id = 'j1', name = 'Daily brief'): TestJob[] => [{ id, name }]
  const review = { id: 's1', who: 'lara', kind: 'review', why: 'Review: brief written', since: '2026-11-19T08:00:00.000Z', session_id: 's1' }
  const question = { id: 's2', who: 'lara', kind: 'question', why: 'Which list?', since: '2026-11-19T08:30:00.000Z', session_id: 's2' }
  const outside = { id: 'kim', who: 'kim', kind: 'review', why: 'Kim reads the draft', since: '2026-11-19T07:00:00.000Z' }
  const mirrored = { crons: ['0 8 * * *'], time_zone: 'UTC' }

  it('accepting the review approves that one run: the owner\'s review is answered, other waits stay, the task stays open', async () => {
    const w = scheduledWorld([owned('daily', { agent: 'atlas', mode: 'autonomous', waits: [review, question, outside] }, 'active')], { daily: job() }, { bound: ['d1'] })
    // What would stop a close (bound decisions) does not stop a review that closes nothing.
    expect(await w.commands.submit({ opId: 'op-r', kind: 'review', spaceId: 'main', taskId: 'daily' }))
      .toMatchObject({ ok: true, command: { runOnly: true, approves: [{ id: 's1', since: review.since }] } })
    await w.commands.tick()
    expect(w.posts).toEqual([])
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    await w.commands.tick()
    expect(w.posts).toEqual([{ path: '/task/daily/track', body: { waits: [question, outside], text: 'Run reviewed by the owner: looks good.', kind: 'reviewed' } }])
    expect(w.byId.get('daily')!.status).toBe('active')
    expect(w.store.get('op-r')!.state).toBe('applied')
  })

  it('accepting the review of a scheduled task without a review to answer writes nothing; undo leaves no trace', async () => {
    const w = scheduledWorld([owned('daily', { waits: [question] }, 'active'), owned('weekly', { waits: [review] }, 'active')], { daily: job(), weekly: job('j2') })
    await w.commands.submit({ opId: 'op-1', kind: 'review', spaceId: 'main', taskId: 'daily' })
    await w.commands.submit({ opId: 'op-2', kind: 'review', spaceId: 'main', taskId: 'weekly' })
    expect(await w.commands.undo('op-2')).toEqual({ ok: true })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([])
    expect(w.store.get('op-1')!.state).toBe('applied')
    expect(w.byId.get('weekly')!.properties.waits).toEqual([review])
  })

  it('approving a run applied twice (a crash before it was recorded) writes once, and never takes off a later run\'s review', async () => {
    const w = scheduledWorld([owned('daily', { waits: [review, question] }, 'active')], { daily: job() })
    await w.commands.submit({ opId: 'op-r', kind: 'review', spaceId: 'main', taskId: 'daily' })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toHaveLength(1)
    // The host stopped after the write and before the command was recorded as applied; meanwhile the next run of
    // the same session handed its result over for review.
    const next = { ...review, why: 'Review: next brief written', since: '2026-11-20T08:00:00.000Z' }
    w.byId.get('daily')!.properties.waits = [question, next]
    w.store.put({ ...w.store.get('op-r')!, state: 'pending' }, w.clock.now)
    const restarted = createTaskCommands({ ...w.deps, store: new TaskCommandStore(w.store.file) })
    await restarted.tick()
    expect(w.posts).toHaveLength(1)
    expect(w.byId.get('daily')!.properties.waits).toEqual([question, next])

    // A review that came in inside the undo window is not what the owner approved either.
    const late = scheduledWorld([owned('weekly', { waits: [review] }, 'active')], { weekly: job() })
    await late.commands.submit({ opId: 'op-l', kind: 'review', spaceId: 'main', taskId: 'weekly' })
    late.byId.get('weekly')!.properties.waits = [review, { ...next, id: 's9', session_id: 's9' }]
    late.later(UNDO_WINDOW_MS + 1)
    await late.commands.tick()
    expect(late.posts.map((p) => p.body.waits)).toEqual([[{ ...next, id: 's9', session_id: 's9' }]])
  })

  it('accepting the review answers what the Inbox shows as a review: a wait from before kinds existed whose why says so', async () => {
    const w = scheduledWorld([owned('daily', { waiting_on: { who: 'lara', why: 'Review: brief written' } }, 'active')], { daily: job() })
    await w.commands.submit({ opId: 'op-r', kind: 'review', spaceId: 'main', taskId: 'daily' })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([{ path: '/task/daily/track', body: { waits: null, text: 'Run reviewed by the owner: looks good.', kind: 'reviewed' } }])
  })

  it('whether it closes is decided when it is applied: a schedule on at either end of the undo window keeps the task open', async () => {
    // On when chosen, its schedule ended by the time it applies: still one run's review.
    const ended = scheduledWorld([owned('t1', { waits: [review] }, 'active')], { t1: job() })
    await ended.commands.submit({ opId: 'op-1', kind: 'review', spaceId: 'main', taskId: 't1' })
    ended.unschedule('t1')
    ended.later(UNDO_WINDOW_MS + 1)
    await ended.commands.tick()
    expect(ended.byId.get('t1')!.status).toBe('active')
    expect(ended.posts[0].body).toEqual({ waits: null, text: 'Run reviewed by the owner: looks good.', kind: 'reviewed' })

    // Not on when chosen, a schedule set inside the window: not closed either.
    const added = scheduledWorld([owned('t2', { waits: [review] }, 'active')])
    await added.commands.submit({ opId: 'op-2', kind: 'review', spaceId: 'main', taskId: 't2' })
    added.schedule('t2')
    added.later(UNDO_WINDOW_MS + 1)
    await added.commands.tick()
    expect(added.byId.get('t2')!.status).toBe('active')
    expect(added.posts[0].body).toEqual({ waits: null, text: 'Run reviewed by the owner: looks good.', kind: 'reviewed' })

    // No schedule at all: Close as done closes it.
    const plain = scheduledWorld([owned('t3', { waits: [review] }, 'active')])
    await plain.commands.submit({ opId: 'op-3', kind: 'review', spaceId: 'main', taskId: 't3' })
    plain.later(UNDO_WINDOW_MS + 1)
    await plain.commands.tick()
    expect(plain.posts[0].body).toEqual({ status: 'resolved', outcome: 'Reviewed and closed by the owner', waits: null, text: 'Closed as done: the owner reviewed the result and closed the task.' })
  })

  it('refuses Close while its schedule is on, and does not close one that got a schedule inside the undo window', async () => {
    const w = scheduledWorld([owned('daily', {}, 'active'), owned('once', {}, 'active')], { daily: job() })
    expect(SCHEDULE_ON).toBe('Its repeating times are still on: use End schedule and close.')
    expect(await w.commands.submit({ opId: 'op-1', kind: 'close', spaceId: 'main', taskId: 'daily' })).toEqual({ ok: false, refusal: 'scheduled', message: SCHEDULE_ON })
    expect(await w.commands.submit({ opId: 'op-2', kind: 'close', spaceId: 'main', taskId: 'once' })).toMatchObject({ ok: true })
    w.schedule('once')
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([])
    expect(w.byId.get('once')!.status).toBe('active')
    expect(w.store.get('op-2')).toMatchObject({ state: 'failed', error: SCHEDULE_ON })
  })

  it('a task with repeating times is a routine; once they left the task, the task closes like any other', async () => {
    const w = scheduledWorld([owned('once', { waits: [review] }, 'active'), owned('twice', {}, 'active')], { once: job('j1', 'Check reply'), twice: job('j2', 'Check again') })
    expect(await w.commands.submit({ opId: 'op-1', kind: 'close', spaceId: 'main', taskId: 'once' })).toMatchObject({ ok: false, refusal: 'scheduled' })
    w.unschedule('once')
    w.unschedule('twice')
    expect(await w.commands.submit({ opId: 'op-2', kind: 'review', spaceId: 'main', taskId: 'once' })).toMatchObject({ ok: true, command: { kind: 'review' } })
    expect(w.store.get('op-2')!.runOnly).toBeUndefined()
    expect(await w.commands.submit({ opId: 'op-3', kind: 'close', spaceId: 'main', taskId: 'twice' })).toMatchObject({ ok: true })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.byId.get('once')!.status).toBe('resolved')
    expect(w.byId.get('twice')!.status).toBe('invalidated')
  })

  it('End schedule clears the task\'s schedule and closes it as done in one write after the window, then ends what this cockpit kept for it', async () => {
    const delegation = { agent: 'atlas', checkpoint: 'after', requested_at: '2026-11-18T09:00:00.000Z' }
    const schedule = { crons: ['0 8 * * *', '0 18 * * *'], at: '2026-11-20T02:00:00.000Z', why: 'Check the reply', time_zone: 'UTC' }
    const w = scheduledWorld([owned('daily', { delegation, schedule, waits: [review] }, 'active'), owned('other', {}, 'active')], { other: job('j9') })
    expect(await w.commands.submit({ opId: 'op-e', kind: 'end_schedule', spaceId: 'main', taskId: 'daily' }))
      .toMatchObject({ ok: true, command: { state: 'pending', undoUntil: new Date(w.clock.now + UNDO_WINDOW_MS).toISOString() } })
    await w.commands.tick()
    expect(w.ended).toEqual([])
    expect(w.posts).toEqual([])

    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    await w.commands.tick()
    // The schedule is cleared on its own; agent, mode, checkpoint and request are not written: they stay.
    expect(w.posts).toEqual([{ path: '/task/daily/track', body: {
      status: 'resolved', outcome: 'Schedule ended and task closed by the owner', waits: null, schedule: null,
      text: 'The owner ended its schedule (0 8 * * *; 0 18 * * * (UTC), wake-up 2026-11-20T02:00:00.000Z) and closed the task.',
    } }])
    expect(w.ended).toEqual(['daily'])
    expect(w.byId.get('daily')!.status).toBe('resolved')
    expect(w.byId.get('daily')!.properties.schedule).toBeUndefined()
    expect(w.byId.get('daily')!.properties).toMatchObject({ agent: 'atlas', mode: 'autonomous', checkpoint: 'after', requested_at: delegation.requested_at })
    expect(w.byId.get('other')!.properties.schedule).toEqual(REPEATS)
    expect(w.store.get('op-e')).toMatchObject({ state: 'applied' })
    expect(await w.commands.undo('op-e')).toEqual({ ok: false, refusal: 'undo_expired' })
  })

  it('End schedule undone inside the window ends nothing and leaves the task open; the same opId twice does it once', async () => {
    const w = scheduledWorld([owned('daily', {}, 'active')], { daily: job() })
    await w.commands.submit({ opId: 'op-u', kind: 'end_schedule', spaceId: 'main', taskId: 'daily' })
    expect(await w.commands.undo('op-u')).toEqual({ ok: true })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.ended).toEqual([])
    expect(w.posts).toEqual([])

    await w.commands.submit({ opId: 'op-e', kind: 'end_schedule', spaceId: 'main', taskId: 'daily' })
    await w.commands.submit({ opId: 'op-e', kind: 'end_schedule', spaceId: 'main', taskId: 'daily' })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.ended).toEqual(['daily'])
    expect(w.posts.map((p) => p.body.text)).toEqual(['The owner ended its schedule (0 8 * * * (UTC)) and closed the task.'])
  })

  it('End schedule cut off by a crash after the task closed still ends what this cockpit kept, and writes nothing twice', async () => {
    const w = scheduledWorld([owned('daily', {}, 'active')], { daily: job() })
    await w.commands.submit({ opId: 'op-e', kind: 'end_schedule', spaceId: 'main', taskId: 'daily' })
    w.later(UNDO_WINDOW_MS + 1)
    // The host stopped after the task was closed, before the command was recorded as applied.
    w.byId.get('daily')!.status = 'resolved'
    w.unschedule('daily')
    const restarted = createTaskCommands({ ...w.deps, store: new TaskCommandStore(w.store.file) })
    await restarted.tick()
    expect(w.posts).toEqual([])
    expect(w.ended).toEqual(['daily'])
    expect(w.store.get('op-e')).toBeDefined()
  })

  it('End schedule takes a task whose schedule is paused: no run is coming up, but it could be resumed', async () => {
    const w = scheduledWorld([owned('paused', { agent: 'atlas', mode: 'autonomous', schedule: { ...REPEATS, paused: true } }, 'active')])
    // It has a schedule, so it is not closed any other way.
    expect(await w.commands.submit({ opId: 'op-c', kind: 'close', spaceId: 'main', taskId: 'paused' })).toMatchObject({ ok: false, refusal: 'scheduled' })
    expect(await w.commands.submit({ opId: 'op-p', kind: 'end_schedule', spaceId: 'main', taskId: 'paused' })).toMatchObject({ ok: true })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.ended).toEqual(['paused'])
    expect(w.byId.get('paused')!.status).toBe('resolved')
    expect(w.byId.get('paused')!.properties.schedule).toBeUndefined()
    expect(w.byId.get('paused')!.properties).toMatchObject({ agent: 'atlas', mode: 'autonomous' })
  })

  it('refuses End schedule for a task without a schedule, a closed one, another owner\'s, and what stops a close', async () => {
    const steps = { relations: [{ source_id: 'step', target_id: 'parent', relation: 'part_of' }] }
    const w = scheduledWorld([
      owned('plain', {}, 'active'), owned('done', {}, 'resolved'),
      { id: 'theirs', status: 'active', properties: { assignee_ids: ['dominik'] } },
      { ...owned('parent', {}, 'active'), ...steps }, owned('step'),
    ], { theirs: job('j1'), parent: job('j2'), done: job('j3') })
    const end = (taskId: string) => w.commands.submit({ opId: `op-${taskId}`, kind: 'end_schedule', spaceId: 'main', taskId })
    expect(await end('plain')).toEqual({ ok: false, refusal: 'not_scheduled', message: 'It has no schedule to end: close it instead.' })
    expect(await end('done')).toEqual({ ok: false, refusal: 'task_closed' })
    expect(await end('theirs')).toEqual({ ok: false, refusal: 'not_owner', message: 'Only its owner (dominik) can end its schedule.' })
    expect(await end('parent')).toMatchObject({ ok: false, refusal: 'open_steps' })
    expect(await end('gone')).toEqual({ ok: false, refusal: 'unknown_task' })

    const bound = scheduledWorld([owned('daily', {}, 'active')], { daily: job() }, { bound: ['d1'] })
    expect(await bound.commands.submit({ opId: 'op-b', kind: 'end_schedule', spaceId: 'main', taskId: 'daily' })).toMatchObject({ ok: false, refusal: 'bound_items' })
    expect(w.ended).toEqual([])
  })

  it('the task is the truth: a schedule on the owner\'s own task holds it whatever this cockpit knows of it', async () => {
    const has = { delegation: { agent: 'atlas' }, schedule: mirrored }
    const w = scheduledWorld([owned('review', { ...has, waits: [review] }, 'active'), owned('close', has, 'active'), owned('end', has, 'active')])
    expect(await w.commands.submit({ opId: 'op-r', kind: 'review', spaceId: 'main', taskId: 'review' })).toMatchObject({ ok: true, command: { runOnly: true } })
    expect(await w.commands.submit({ opId: 'op-c', kind: 'close', spaceId: 'main', taskId: 'close' })).toEqual({ ok: false, refusal: 'scheduled', message: SCHEDULE_ON })
    expect(await w.commands.submit({ opId: 'op-e', kind: 'end_schedule', spaceId: 'main', taskId: 'end' })).toMatchObject({ ok: true })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.byId.get('review')!.status).toBe('active')
    expect(w.byId.get('end')!.status).toBe('resolved')
  })

  it('a schedule on another member\'s task holds it here too: Close is refused, and End schedule is its owner\'s', async () => {
    const theirs: Task = { id: 'theirs', status: 'active', properties: { assignee_ids: ['dominik'], delegation: { agent: 'atlas' }, schedule: mirrored } }
    const w = scheduledWorld([theirs])
    expect(await w.commands.submit({ opId: 'op-c', kind: 'close', spaceId: 'main', taskId: 'theirs' })).toEqual({ ok: false, refusal: 'scheduled', message: SCHEDULE_ON })
    expect(await w.commands.submit({ opId: 'op-e', kind: 'end_schedule', spaceId: 'main', taskId: 'theirs' })).toMatchObject({ ok: false, refusal: 'not_owner' })
  })

  it('a reopened task keeps its schedule, its agent and mode: it loses only a start request that never ran', async () => {
    const delegation = { agent: 'atlas', checkpoint: 'after', requested_at: '2026-11-18T09:00:00.000Z' }
    const w = scheduledWorld([owned('board', { delegation, schedule: mirrored }, 'resolved'), owned('run', { delegation, schedule: mirrored }, 'resolved'), owned('written', { agent: 'atlas', mode: 'autonomous', schedule: mirrored }, 'resolved')])
    await w.commands.submit({ opId: 'op-1', kind: 'reopen', spaceId: 'main', taskId: 'board' })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    // The schedule is the task's own field: a reopen clears the request and leaves the schedule.
    expect(w.posts[0].body).toEqual({ status: 'active', waits: null, requested_at: null, text: 'Reopened on the task board by the owner.' })
    expect(w.byId.get('board')!.properties).toMatchObject({ agent: 'atlas', mode: 'autonomous', checkpoint: 'after' })
    expect(w.byId.get('board')!.properties.requested_at).toBeUndefined()
    expect(w.byId.get('board')!.properties.schedule).toEqual(mirrored)
    // Open again with its schedule, it is not closed: End schedule and close is the way.
    expect(await w.commands.submit({ opId: 'op-2', kind: 'close', spaceId: 'main', taskId: 'board' })).toMatchObject({ ok: false, refusal: 'scheduled' })

    // Writing in its chat reopens it by the same rules; a task without a request has none to clear.
    const before = w.posts.length
    expect(await w.commands.reopenByWriting('main', 'written')).toBe('reopened')
    expect(w.posts[before].body).not.toHaveProperty('requested_at')
    expect(w.byId.get('written')!.properties).toMatchObject({ agent: 'atlas', mode: 'autonomous' })
    expect(w.byId.get('written')!.properties.schedule).toEqual(mirrored)
  })

  it('writing in the chat of a closed task reopens it, with what a reopen takes off: a start request', async () => {
    const delegation = { agent: 'atlas', checkpoint: 'after', requested_at: '2026-11-18T09:00:00.000Z' }
    const w = world([owned('closed', { delegation, waits: [review] }, 'resolved'), owned('dropped', {}, 'invalidated'), owned('open', {}, 'active')])
    expect(await w.commands.reopenByWriting('main', 'closed')).toBe('reopened')
    expect(w.posts).toEqual([{ path: '/task/closed/track', body: {
      status: 'active', waits: null, requested_at: null,
      text: 'Reopened by writing in its chat.',
    } }])
    expect(w.changed).toContain('main')
    expect(await w.commands.reopenByWriting('main', 'dropped')).toBe('reopened')
    expect(w.byId.get('dropped')!.status).toBe('active')
    // Open already (the next message): nothing is written.
    const before = w.posts.length
    expect(await w.commands.reopenByWriting('main', 'open')).toBe('open')
    expect(await w.commands.reopenByWriting('main', 'closed')).toBe('open')
    expect(w.posts).toHaveLength(before)
  })

  it('leaves a task another one replaced, one that is gone, one under a closed parent and another owner\'s closed', async () => {
    const w = world([
      owned('replaced', {}, 'superseded'),
      { ...owned('old', {}, 'resolved'), relations: [{ source_id: 'new', target_id: 'old', relation: 'supersedes' }] }, owned('new', { display_title: 'The new plan' }, 'active'),
      { ...owned('step', {}, 'resolved'), relations: [{ source_id: 'step', target_id: 'parent', relation: 'part_of' }] }, owned('parent', { display_title: 'Parent' }, 'resolved'),
      { id: 'theirs', status: 'resolved', properties: { assignee_ids: ['dominik'] } },
      owned('closed', {}, 'resolved'),
    ])
    for (const id of ['replaced', 'old', 'step', 'theirs', 'gone']) expect(await w.commands.reopenByWriting('main', id), id).toBe('refused')
    expect(await w.commands.reopenByWriting('elsewhere', 'old')).toBe('refused')
    // None of them was reopened: each that exists got only the line saying why it stays closed.
    expect(w.posts.every((post) => !('status' in post.body))).toBe(true)
    for (const id of ['replaced', 'old', 'step', 'theirs']) expect(w.byId.get(id)!.status, id).not.toBe('active')
    expect(await w.commands.reopenByWriting('main', 'closed')).toBe('reopened')
  })

  it('a task that stays closed when its chat gets a message has the reason in words in its journal', async () => {
    const w = world([{ ...owned('old', {}, 'resolved'), relations: [{ source_id: 'new', target_id: 'old', relation: 'supersedes' }] }, owned('new', { display_title: 'The new plan' }, 'active')])
    expect(await w.commands.reopenByWriting('main', 'old')).toBe('refused')
    expect(w.posts).toEqual([{ path: '/task/old/track', body: { text: 'Its chat got a message, but the task stays closed: "The new plan" replaced this task: go on there.' } }])
  })

  it('a brain that fails while reopening is logged, not thrown', async () => {
    const logs: string[] = []
    const w = world([owned('closed', {}, 'resolved')])
    w.deps.log = (line) => logs.push(line)
    const brain = w.deps.brain({} as never)!
    w.deps.brain = () => ({ get: brain.get, post: async () => { throw new Error('brain is down') } })
    expect(await w.commands.reopenByWriting('main', 'closed')).toBe('refused')
    expect(logs.at(-1)).toBe('[commands] task closed reopen by writing failed: brain is down')
  })
})

describe('the schedule\'s controls on the task: pause, resume, run now, remove one repeating time', () => {
  const DAILY = { crons: ['0 8 * * 1-5', '0 18 * * 1-5'], time_zone: 'Europe/Berlin' }
  const scheduled = (id: string, schedule: Record<string, unknown> = DAILY, props: Record<string, unknown> = {}, status = 'active') =>
    owned(id, { agent: 'atlas', mode: 'autonomous', checkpoint: 'after', schedule, ...props }, status)
  const scheduleOf = (w: ReturnType<typeof world>, id: string) => w.byId.get(id)!.properties.schedule as Record<string, unknown> | undefined
  /** A world whose engine records what the commands tell it. */
  const withEngine = (tasks: Task[], engine: { runNow?: 'started' | 'run_open' | 'task_working' | 'needs_approval' | 'no_project' | 'unknown_space'; listens?: string[]; held?: string[] } = {}) => {
    const w = world(tasks)
    const told: string[] = []
    w.deps.schedule = {
      runNow: async (spaceId, task) => { told.push(`run:${spaceId}:${task.id}`); return engine.runNow ?? 'started' },
      listens: (taskId) => (engine.listens ?? []).includes(taskId),
      heldAfterFailures: (taskId) => (engine.held ?? []).includes(taskId),
      paused: (taskId) => told.push(`paused:${taskId}`),
      resumed: (taskId) => told.push(`resumed:${taskId}`),
      cronsEnded: (taskId) => told.push(`crons-ended:${taskId}`),
    }
    return { ...w, commands: createTaskCommands(w.deps), told }
  }

  it('pauses the whole schedule at once, with no undo window, and tells the engine; agent and mode are not written', async () => {
    const w = withEngine([scheduled('daily')])
    const r = await w.commands.submit({ opId: 'op-p', kind: 'pause_schedule', spaceId: 'main', taskId: 'daily' })
    expect(r).toMatchObject({ ok: true, command: { state: 'applied', undoUntil: new Date(w.clock.now).toISOString() } })
    expect(w.posts).toEqual([{ path: '/task/daily/track', body: { schedule: { ...DAILY, paused: true }, text: 'The owner paused its schedule.' } }])
    expect(w.byId.get('daily')!.properties).toMatchObject({ agent: 'atlas', mode: 'autonomous', checkpoint: 'after' })
    expect(w.told).toEqual(['paused:daily'])
    expect(w.byId.get('daily')!.status).toBe('active')
    // it happened: nothing to undo, and the same opId again does nothing more
    expect(await w.commands.undo('op-p')).toEqual({ ok: false, refusal: 'undo_expired' })
    await w.commands.submit({ opId: 'op-p', kind: 'pause_schedule', spaceId: 'main', taskId: 'daily' })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toHaveLength(1)
    expect(w.commands.pending()).toEqual([])
  })

  it('resumes it: the pause goes off the task and the engine goes on from now', async () => {
    const w = withEngine([scheduled('daily', { ...DAILY, paused: true })])
    expect(await w.commands.submit({ opId: 'op-r', kind: 'resume_schedule', spaceId: 'main', taskId: 'daily' })).toMatchObject({ ok: true, command: { state: 'applied' } })
    expect(scheduleOf(w, 'daily')).toEqual(DAILY)
    expect(w.posts[0].body.text).toBe('The owner resumed its schedule: it goes on from now.')
    expect(w.told).toEqual(['resumed:daily'])
  })

  it('resume lifts a pause the cockpit set after failures on a task that only a channel wakes', async () => {
    const w = withEngine([owned('mail', {}, 'active'), owned('plain', {}, 'active')], { held: ['mail'] })
    expect(await w.commands.submit({ opId: 'op-1', kind: 'resume_schedule', spaceId: 'main', taskId: 'mail' })).toMatchObject({ ok: true })
    expect(w.told).toEqual(['resumed:mail'])
    expect(await w.commands.submit({ opId: 'op-2', kind: 'resume_schedule', spaceId: 'main', taskId: 'plain' })).toMatchObject({ ok: false, refusal: 'not_scheduled' })
  })

  it('Run now in a space the engine does not know is refused as an unknown space, not as a run that is still going', async () => {
    const w = withEngine([scheduled('daily')], { runNow: 'unknown_space' })
    expect(await w.commands.submit({ opId: 'op-1', kind: 'run_now', spaceId: 'main', taskId: 'daily' })).toEqual({ ok: false, refusal: 'unknown_space' })
  })

  it('removes one repeating time and leaves the others, the wake-up and the pause alone', async () => {
    const w = withEngine([scheduled('daily', { ...DAILY, at: '2026-11-20T08:00:00.000Z', why: 'Check.', paused: true })])
    expect(await w.commands.submit({ opId: 'op-x', kind: 'remove_time', spaceId: 'main', taskId: 'daily', cron: ' 0 18 * * 1-5 ' })).toMatchObject({ ok: true, command: { state: 'applied' } })
    expect(scheduleOf(w, 'daily')).toEqual({ crons: ['0 8 * * 1-5'], at: '2026-11-20T08:00:00.000Z', why: 'Check.', time_zone: 'Europe/Berlin', paused: true })
    expect(w.posts[0].body.text).toBe('The owner removed the repeating time "0 18 * * 1-5".')
    expect(w.told).toEqual([])
  })

  it('removing the only time ends the schedule and leaves the task open; with a wake-up left the schedule stays', async () => {
    const w = withEngine([scheduled('one', { crons: ['0 8 * * *'], time_zone: 'UTC' }), scheduled('wake', { crons: ['0 8 * * *'], at: '2026-11-20T08:00:00.000Z' })])
    await w.commands.submit({ opId: 'op-1', kind: 'remove_time', spaceId: 'main', taskId: 'one', cron: '0 8 * * *' })
    expect(scheduleOf(w, 'one')).toBeUndefined()
    expect(w.posts[0].body).toMatchObject({ schedule: null })
    expect(w.byId.get('one')!.properties).toMatchObject({ agent: 'atlas', mode: 'autonomous', checkpoint: 'after' })
    expect(w.byId.get('one')!.status).toBe('active')
    expect(w.posts[0].body.text).toBe('The owner removed the repeating time "0 8 * * *". It was its only time: the task has no schedule any more and stays open.')
    await w.commands.submit({ opId: 'op-2', kind: 'remove_time', spaceId: 'main', taskId: 'wake', cron: '0 8 * * *' })
    expect(scheduleOf(w, 'wake')).toEqual({ at: '2026-11-20T08:00:00.000Z' })
    expect(w.posts[1].body.text).toBe('The owner removed the repeating time "0 8 * * *".')
    // the last repeating time went both times: an end after so many runs goes with it
    expect(w.told).toEqual(['crons-ended:one', 'crons-ended:wake'])
  })

  it('refuses to remove a time the schedule does not have, or none', async () => {
    const w = withEngine([scheduled('daily')])
    expect(await w.commands.submit({ opId: 'op-1', kind: 'remove_time', spaceId: 'main', taskId: 'daily', cron: '0 9 * * *' })).toMatchObject({ ok: false, refusal: 'unknown_time', message: 'Its schedule has no repeating time "0 9 * * *".' })
    expect(await w.commands.submit({ opId: 'op-2', kind: 'remove_time', spaceId: 'main', taskId: 'daily' })).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(w.posts).toEqual([])
  })

  it('runs it now through the engine, also when only a channel wakes the task', async () => {
    const w = withEngine([scheduled('daily'), owned('mail', {}, 'active')], { listens: ['mail'] })
    expect(await w.commands.submit({ opId: 'op-1', kind: 'run_now', spaceId: 'main', taskId: 'daily' })).toMatchObject({ ok: true, command: { state: 'applied' } })
    expect(await w.commands.submit({ opId: 'op-2', kind: 'run_now', spaceId: 'main', taskId: 'mail' })).toMatchObject({ ok: true })
    expect(w.told).toEqual(['run:main:daily', 'run:main:mail'])
    // run now writes nothing to the task
    expect(w.posts).toEqual([])
    // the same click again starts no second run
    await w.commands.submit({ opId: 'op-1', kind: 'run_now', spaceId: 'main', taskId: 'daily' })
    expect(w.told).toHaveLength(2)
  })

  it('says why a run cannot start now, and keeps no command of it: the next click tries again', async () => {
    for (const refusal of ['run_open', 'task_working', 'needs_approval', 'no_project'] as const) {
      const w = withEngine([scheduled('daily')], { runNow: refusal })
      expect(await w.commands.submit({ opId: 'op-1', kind: 'run_now', spaceId: 'main', taskId: 'daily' })).toMatchObject({ ok: false, refusal })
      expect(w.store.get('op-1')).toBeUndefined()
    }
    // A run that cannot start is refused, not answered as started: the task has no project to run in.
    const w = withEngine([scheduled('daily')], { runNow: 'no_project' })
    expect(await w.commands.submit({ opId: 'op-1', kind: 'run_now', spaceId: 'main', taskId: 'daily' }))
      .toEqual({ ok: false, refusal: 'no_project', message: 'The task has no project to run in: move it into a project first.' })
  })

  it('refuses each on a task without a schedule, a closed one, an unknown one, and another owner\'s', async () => {
    const w = withEngine([owned('plain', {}, 'active'), scheduled('closed', DAILY, {}, 'resolved'), scheduled('theirs', DAILY, { assignee_ids: ['other'] })])
    for (const kind of ['pause_schedule', 'resume_schedule', 'run_now', 'remove_time'] as const) {
      const submit = (taskId: string) => w.commands.submit({ opId: `${kind}-${taskId}`, kind, spaceId: 'main', taskId, cron: '0 8 * * 1-5' })
      expect(await submit('plain')).toMatchObject({ ok: false, refusal: kind === 'remove_time' ? 'unknown_time' : 'not_scheduled' })
      expect(await submit('closed')).toMatchObject({ ok: false, refusal: 'task_closed' })
      expect(await submit('nope')).toMatchObject({ ok: false, refusal: 'unknown_task' })
      expect(await submit('theirs')).toMatchObject({ ok: false, refusal: 'not_owner', message: 'Only its owner (other) can change its schedule.' })
      expect(await w.commands.submit({ opId: `${kind}-none`, kind, spaceId: 'main' })).toMatchObject({ ok: false, refusal: 'invalid' })
    }
    expect(w.posts).toEqual([])
    expect(w.told).toEqual([])
  })

  it('refuses run now without an engine, and answers a brain that fails as worth another try', async () => {
    const bare = world([scheduled('daily')])
    expect(await bare.commands.submit({ opId: 'op-1', kind: 'run_now', spaceId: 'main', taskId: 'daily' })).toMatchObject({ ok: false, refusal: 'not_scheduled' })
    // pause and resume still write the task without one
    expect(await bare.commands.submit({ opId: 'op-2', kind: 'pause_schedule', spaceId: 'main', taskId: 'daily' })).toMatchObject({ ok: true })
    const failing = world([scheduled('daily')])
    const brain = failing.deps.brain({} as never)!
    failing.deps.brain = () => ({ get: brain.get, post: async () => { throw new Error('brain is down') } })
    const commands = createTaskCommands(failing.deps)
    expect(await commands.submit({ opId: 'op-3', kind: 'pause_schedule', spaceId: 'main', taskId: 'daily' })).toMatchObject({ ok: false, refusal: 'no_brain', message: expect.stringContaining('brain is down') })
    expect(failing.store.get('op-3')).toBeUndefined()
  })
})

// A wake-up alone (an agent's check-back, a person's reminder) is no routine. Close as done and Close close the task and
// end the wake-up with it; only repeating times keep a task open.
describe('a task with a wake-up alone', () => {
  // A task of the viewer of these tests, and the world they see it from.
  const owned = (id: string, props: Record<string, unknown> = {}, status = 'planned'): Task => ({ id, status, properties: { assignee_ids: ['dev-user'], goal: 'Done', ...props } })
  const world = (tasks: Task[], opts: Parameters<typeof baseWorld>[1] = {}) => {
    const w = baseWorld(tasks, opts)
    w.deps.viewer = 'dev-user'
    return w
  }
  const WAKE = { at: '2026-11-21T09:00:00.000Z', why: 'Check the reply', by: 'atlas', by_session: 's1', time_zone: 'UTC' }
  const ROUTINE = { crons: ['0 8 * * *'], at: '2026-11-21T09:00:00.000Z', by: 'atlas', time_zone: 'UTC' }
  const review = { id: 's1', who: 'dev-user', kind: 'review', why: 'Review: reply drafted', since: '2026-11-19T08:00:00.000Z', session_id: 's1' }
  const question = { id: 's2', who: 'dev-user', kind: 'question', why: 'Which list?', since: '2026-11-19T08:30:00.000Z', session_id: 's2' }
  const ending = (tasks: Task[], opts: Parameters<typeof world>[1] = {}) => {
    const w = world(tasks, opts)
    const ended: string[] = []
    w.deps.endRecord = (_spaceId, taskId) => { ended.push(taskId) }
    return { ...w, ended }
  }

  it('Close as done closes it and ends the wake-up: the schedule goes in the same write, the journal says whose check-back ended, and this cockpit\'s record ends', async () => {
    const w = ending([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [review], schedule: WAKE }, 'active'), owned('anon', { waits: [review], schedule: { at: WAKE.at } }, 'active'), owned('plain', { waits: [review] }, 'active')])
    const r = await w.commands.submit({ opId: 'op-1', kind: 'review', spaceId: 'main', taskId: 't1' })
    expect(r).toMatchObject({ ok: true, command: { state: 'pending' } })
    expect(w.store.get('op-1')!.runOnly).toBeUndefined()
    await w.commands.submit({ opId: 'op-2', kind: 'review', spaceId: 'main', taskId: 'anon' })
    await w.commands.submit({ opId: 'op-3', kind: 'review', spaceId: 'main', taskId: 'plain' })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([
      { path: '/task/t1/track', body: { status: 'resolved', outcome: 'Reviewed and closed by the owner', waits: null, schedule: null, text: 'Closed as done: the owner reviewed the result and closed the task. The wake-up for 2026-11-21T09:00:00.000Z (atlas checks back) ends with it.' } },
      // a wake-up nobody is named for
      { path: '/task/anon/track', body: { status: 'resolved', outcome: 'Reviewed and closed by the owner', waits: null, schedule: null, text: 'Closed as done: the owner reviewed the result and closed the task. The wake-up for 2026-11-21T09:00:00.000Z ends with it.' } },
      // nothing scheduled: nothing ends with it
      { path: '/task/plain/track', body: { status: 'resolved', outcome: 'Reviewed and closed by the owner', waits: null, text: 'Closed as done: the owner reviewed the result and closed the task.' } },
    ])
    expect(w.byId.get('t1')!.status).toBe('resolved')
    expect(w.byId.get('t1')!.properties.schedule).toBeUndefined()
    expect(w.ended).toEqual(['t1', 'anon'])
  })

  it('accepting the review of a routine approves that one run: the task, its repeating times and its wake-up stay, nothing ends', async () => {
    const w = ending([owned('daily', { agent: 'atlas', mode: 'autonomous', waits: [review, question], schedule: ROUTINE }, 'active')])
    expect(await w.commands.submit({ opId: 'op-r', kind: 'review', spaceId: 'main', taskId: 'daily' })).toMatchObject({ ok: true, command: { runOnly: true } })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([{ path: '/task/daily/track', body: { waits: [question], text: 'Run reviewed by the owner: looks good.', kind: 'reviewed' } }])
    expect(w.byId.get('daily')!.status).toBe('active')
    expect(w.byId.get('daily')!.properties.schedule).toEqual(ROUTINE)
    expect(w.ended).toEqual([])
  })

  it('Close takes a task with a wake-up alone and ends the wake-up with it; with repeating times it is refused', async () => {
    const w = ending([owned('once', { agent: 'atlas', mode: 'autonomous', schedule: WAKE }, 'active'), owned('daily', { schedule: ROUTINE }, 'active'), owned('kept', { schedule: WAKE }, 'active')])
    expect(await w.commands.submit({ opId: 'op-r', kind: 'close', spaceId: 'main', taskId: 'daily' })).toEqual({ ok: false, refusal: 'scheduled', message: SCHEDULE_ON })
    expect(await w.commands.submit({ opId: 'op-1', kind: 'close', spaceId: 'main', taskId: 'once' })).toMatchObject({ ok: true, command: { state: 'pending' } })
    // undone inside the window: the wake-up stays and nothing ends
    await w.commands.submit({ opId: 'op-2', kind: 'close', spaceId: 'main', taskId: 'kept' })
    expect(await w.commands.undo('op-2')).toEqual({ ok: true })
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([{ path: '/task/once/track', body: {
      status: 'invalidated', outcome: 'Closed by the owner on the task board', waits: null, schedule: null,
      text: 'Closed on the task board by the owner: not needed. The wake-up for 2026-11-21T09:00:00.000Z (atlas checks back) ends with it.',
    } }])
    expect(w.byId.get('once')!.status).toBe('invalidated')
    expect(w.byId.get('kept')!.properties.schedule).toEqual(WAKE)
    expect(w.byId.get('daily')!.status).toBe('active')
    expect(w.ended).toEqual(['once'])
  })

  it('a Close chosen on a lone wake-up fails when the task got repeating times inside the undo window', async () => {
    const w = ending([owned('once', { schedule: WAKE }, 'active')])
    await w.commands.submit({ opId: 'op-1', kind: 'close', spaceId: 'main', taskId: 'once' })
    w.byId.get('once')!.properties.schedule = ROUTINE
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toEqual([])
    expect(w.store.get('op-1')).toMatchObject({ state: 'failed', error: SCHEDULE_ON })
    expect(w.ended).toEqual([])
  })
})

// Done on a do wait ("Your move"): the owner did their step; the agent is woken at once, and there is no undo.
describe('done on a do wait', () => {
  // A task of the viewer of these tests, and the world they see it from.
  const owned = (id: string, props: Record<string, unknown> = {}, status = 'planned'): Task => ({ id, status, properties: { assignee_ids: ['dev-user'], goal: 'Done', ...props } })
  const world = (tasks: Task[], opts: Parameters<typeof baseWorld>[1] = {}) => {
    const w = baseWorld(tasks, opts)
    w.deps.viewer = 'dev-user'
    return w
  }
  const CHECK_BACK = { at: '2026-11-21T09:00:00.000Z', why: 'See whether it was signed', by: 'atlas', by_session: 's-ask', time_zone: 'UTC' }
  const ask = { id: 'w-do', who: 'dev-user', kind: 'do', why: 'Sign the contract', since: '2026-11-19T09:00:00.000Z', due: '2026-11-20T17:00:00.000Z', session_id: 's-ask' }
  const reminder = { id: 'w-rem', who: 'dev-user', kind: 'do', why: 'Call the bank', since: '2026-11-19T09:00:00.000Z' }
  const question = { id: 's2', who: 'dev-user', kind: 'question', why: 'Which list?', since: '2026-11-19T08:30:00.000Z', session_id: 's2' }
  const theirs = { id: 'w-kim', who: 'kim', kind: 'do', why: 'Send the invoice', since: '2026-11-19T09:00:00.000Z', session_id: 's-ask' }
  const MESSAGE = 'dev-user marked done: Sign the contract. See where the task stands and go on.'
  const doneWorld = (tasks: Task[], opts: { takes?: string[]; newest?: string | null; starts?: string | null } = {}) => {
    const w = world(tasks)
    const tried: Array<{ sessionId: string; text: string }> = []
    const started: Array<{ taskId: string; prompt: string }> = []
    w.deps.newestSessionOn = () => opts.newest === undefined ? 's-newest' : opts.newest
    w.deps.deliver = async (sessionId, text) => { tried.push({ sessionId, text }); return (opts.takes ?? ['s-ask', 's-newest']).includes(sessionId) }
    w.deps.startOnTask = async (_space, taskId, prompt) => { started.push({ taskId, prompt }); return opts.starts === undefined ? 's-started' : opts.starts }
    return { ...w, commands: createTaskCommands(w.deps), tried, started }
  }
  const done = (w: { commands: ReturnType<typeof createTaskCommands> }, taskId: string, waitId?: string, opId = `op-${taskId}-${waitId}`) =>
    w.commands.submit({ opId, kind: 'done', spaceId: 'main', taskId, waitId })

  it('takes off that do wait at once with "<who> marked done: <what>" and wakes the session that asked; the check-back and other waits stay, and there is no undo', async () => {
    const w = doneWorld([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [question, ask], schedule: CHECK_BACK }, 'active')])
    const r = await done(w, 't1', 'w-do', 'op-d')
    expect(r).toMatchObject({ ok: true, command: { kind: 'done', state: 'applied', continued: { sessionId: 's-ask', how: 'delivered' } } })
    if (!r.ok) throw new Error('refused')
    expect(r.command.undoUntil).toBe(r.command.createdAt)
    expect(w.posts).toEqual([{ path: '/task/t1/track', body: { waits: [question], text: 'dev-user marked done: Sign the contract.' } }])
    expect(w.byId.get('t1')!.properties.waits).toEqual([question])
    // the task's check-back is not touched
    expect(w.byId.get('t1')!.properties.schedule).toEqual(CHECK_BACK)
    expect(w.byId.get('t1')!.status).toBe('active')
    expect(w.tried).toEqual([{ sessionId: 's-ask', text: MESSAGE }])
    expect(w.started).toEqual([])
    expect(w.changed).toContain('main')
    expect(await w.commands.undo('op-d')).toEqual({ ok: false, refusal: 'undo_expired' })
    // the same opId again does nothing more, and nothing waits for the tick
    expect(await done(w, 't1', 'w-do', 'op-d')).toEqual(r)
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toHaveLength(1)
    expect(w.tried).toHaveLength(1)
    expect(w.commands.pending()).toEqual([])
  })

  it('wakes nobody when the wait was taken off between the read and the write: only the call that took it off wakes', async () => {
    const w = doneWorld([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [question, ask] }, 'active')])
    // the owner's other device answers the same step while this call is on its way to the write
    const get = w.deps.brain(null as never)!.get
    let reads = 0
    ;(w.deps.brain(null as never) as { get: typeof get }).get = async (path: string, query?: Parameters<typeof get>[1]) => {
      const t = await get(path, query) as { id: string }
      if (path === '/engram/t1' && ++reads === 2) w.byId.get('t1')!.properties.waits = [question]
      return reads === 2 ? { ...t, properties: { ...w.byId.get('t1')!.properties } } : t
    }
    const r = await done(w, 't1', 'w-do', 'op-race')
    expect(r).toMatchObject({ ok: true, command: { state: 'applied' } })
    if (r.ok) expect(r.command.continued).toBeUndefined()
    expect(w.posts).toEqual([])
    expect(w.tried).toEqual([])
    expect(w.started).toEqual([])
  })

  it('a retry with the same opId while the first call still runs gets its answer and does not run Done twice', async () => {
    const w = doneWorld([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [ask] }, 'active')])
    const [a, b] = await Promise.all([done(w, 't1', 'w-do', 'op-twice'), done(w, 't1', 'w-do', 'op-twice')])
    expect(a).toEqual(b)
    expect(a).toMatchObject({ ok: true, command: { state: 'applied', continued: { sessionId: 's-ask', how: 'delivered' } } })
    expect(w.posts).toHaveLength(1)
    expect(w.tried).toEqual([{ sessionId: 's-ask', text: MESSAGE }])
  })

  it('a brain write that fails answers no_brain, wakes nobody and keeps the Done pending; the retry finishes it once', async () => {
    const w = doneWorld([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [ask] }, 'active')])
    const brain = w.deps.brain(null as never) as { post: (path: string, body: Record<string, unknown>) => Promise<unknown> }
    const post = brain.post
    brain.post = async () => { throw new Error('the brain does not answer') }
    expect(await done(w, 't1', 'w-do', 'op-fail')).toEqual({ ok: false, refusal: 'no_brain', message: 'The task could not be written (the brain does not answer); try again.' })
    expect(w.byId.get('t1')!.properties.waits).toEqual([ask])
    expect(w.tried).toEqual([])
    expect(w.store.get('op-fail')).toMatchObject({ kind: 'done', state: 'pending', done: { wait: { who: 'dev-user', why: 'Sign the contract', session_id: 's-ask', autonomous: true } } })
    brain.post = post
    expect(await done(w, 't1', 'w-do', 'op-fail')).toMatchObject({ ok: true, command: { state: 'applied', continued: { how: 'delivered' } } })
    expect(w.byId.get('t1')!.properties.waits).toBeUndefined()
    expect(w.tried).toHaveLength(1)
  })

  it('after a crash between taking the wait off and saving, a retry with the same opId (or the tick) still wakes the agent, once', async () => {
    const w = doneWorld([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [ask] }, 'active')])
    // what the first call left: its pending command, and the wait gone from the task with its journal line
    w.store.put({
      opId: 'op-crash', kind: 'done', spaceId: 'main', taskId: 't1', waitId: 'w-do', createdAt: new Date(w.clock.now).toISOString(), undoUntil: new Date(w.clock.now).toISOString(),
      state: 'pending', done: { wait: { who: 'dev-user', why: 'Sign the contract', session_id: 's-ask', autonomous: true } },
    }, w.clock.now)
    const t = w.byId.get('t1')!
    delete t.properties.waits
    ;(t as { entries?: unknown[] }).entries = [{ kind: 'note', at: new Date(w.clock.now + 5).toISOString(), text: 'dev-user marked done: Sign the contract.' }]
    w.later(10)
    expect(await done(w, 't1', 'w-do', 'op-crash')).toMatchObject({ ok: true, command: { state: 'applied', continued: { sessionId: 's-ask', how: 'delivered' } } })
    expect(w.posts).toEqual([])
    expect(w.tried).toEqual([{ sessionId: 's-ask', text: MESSAGE }])
    await w.commands.tick()
    expect(w.tried).toHaveLength(1)
  })

  it('the tick finishes a Done left pending', async () => {
    const w = doneWorld([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [ask] }, 'active')])
    w.store.put({
      opId: 'op-left', kind: 'done', spaceId: 'main', taskId: 't1', waitId: 'w-do', createdAt: new Date(w.clock.now).toISOString(), undoUntil: new Date(w.clock.now).toISOString(),
      state: 'pending', done: { wait: { who: 'dev-user', why: 'Sign the contract', session_id: 's-ask', autonomous: true } },
    }, w.clock.now)
    w.later(1)
    await w.commands.tick()
    expect(w.store.get('op-left')).toMatchObject({ state: 'applied', continued: { how: 'delivered' } })
    expect(w.byId.get('t1')!.properties.waits).toBeUndefined()
    expect(w.tried).toHaveLength(1)
  })

  it('falls back to the task\'s newest session when the asking one cannot take it, else starts one on the task', async () => {
    const newest = doneWorld([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [ask] }, 'active')], { takes: ['s-newest'] })
    expect(await done(newest, 't1', 'w-do')).toMatchObject({ ok: true, command: { continued: { sessionId: 's-newest', how: 'delivered' } } })
    expect(newest.tried.map((t) => t.sessionId)).toEqual(['s-ask', 's-newest'])
    expect(newest.started).toEqual([])

    // a do wait no session asked for, on a delegated task without a session: a new one starts with the text
    const fresh = doneWorld([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [reminder] }, 'active')], { newest: null })
    expect(await done(fresh, 't1', 'w-rem')).toMatchObject({ ok: true, command: { continued: { sessionId: 's-started', how: 'started' } } })
    expect(fresh.tried).toEqual([])
    expect(fresh.started).toEqual([{ taskId: 't1', prompt: 'dev-user marked done: Call the bank. See where the task stands and go on.' }])

    // nobody could be woken: the wait is gone all the same, and the command says so
    const none = doneWorld([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [ask] }, 'active')], { takes: [], starts: null })
    expect(await done(none, 't1', 'w-do')).toMatchObject({ ok: true, command: { state: 'applied', continued: { how: 'failed' } } })
    expect(none.byId.get('t1')!.properties.waits).toBeUndefined()
  })

  it('a person\'s own reminder (no asking session) on a task nobody is delegated wakes nobody', async () => {
    const w = doneWorld([owned('t1', { waits: [reminder] }, 'active')])
    const r = await done(w, 't1', 'w-rem')
    expect(r).toMatchObject({ ok: true, command: { state: 'applied' } })
    if (!r.ok) throw new Error('refused')
    expect(r.command.continued).toBeUndefined()
    expect(w.posts).toEqual([{ path: '/task/t1/track', body: { waits: null, text: 'dev-user marked done: Call the bank.' } }])
    expect(w.tried).toEqual([])
    expect(w.started).toEqual([])
  })

  it('refuses a wait that is not open, not a do wait, someone else\'s, none named, and a closed or unknown task', async () => {
    const w = doneWorld([owned('t1', { agent: 'atlas', mode: 'autonomous', waits: [question, theirs, ask] }, 'active'), owned('closed', { waits: [ask] }, 'resolved')])
    const gone = { ok: false, refusal: 'unknown_wait', message: 'That step is not open on the task any more.' }
    expect(await done(w, 't1', 'w-nope')).toEqual(gone)
    expect(await done(w, 't1', 's2')).toEqual(gone)
    expect(await done(w, 't1', 'w-kim')).toEqual(gone)
    expect(await done(w, 't1')).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(await done(w, 'closed', 'w-do')).toEqual({ ok: false, refusal: 'task_closed' })
    expect(await done(w, 'nope', 'w-do')).toEqual({ ok: false, refusal: 'unknown_task' })
    expect(w.posts).toEqual([])
    expect(w.tried).toEqual([])
    expect(w.store.commands()).toEqual([])
    // done once, the same step again is refused: it is not open any more
    expect(await done(w, 't1', 'w-do', 'op-first')).toMatchObject({ ok: true })
    expect(await done(w, 't1', 'w-do', 'op-second')).toEqual(gone)
  })
})

describe('the wake-up\'s controls on the task: remove and move it', () => {
  // A task of the viewer of these tests, and the world they see it from.
  const owned = (id: string, props: Record<string, unknown> = {}, status = 'planned'): Task => ({ id, status, properties: { assignee_ids: ['dev-user'], goal: 'Done', ...props } })
  const world = (tasks: Task[], opts: Parameters<typeof baseWorld>[1] = {}) => {
    const w = baseWorld(tasks, opts)
    w.deps.viewer = 'dev-user'
    return w
  }
  const ROUTINE = { crons: ['0 8 * * *'], at: '2026-11-21T09:00:00.000Z', why: 'Check the reply', by: 'atlas', by_session: 's1', time_zone: 'UTC' }
  const LONE = { at: '2026-11-21T09:00:00.000Z', time_zone: 'UTC' }
  const control = (w: ReturnType<typeof world>, kind: 'remove_wake' | 'reschedule_wake', taskId: string, at?: string) =>
    w.commands.submit({ opId: `op-${kind}-${taskId}-${at ?? ''}`, kind, spaceId: 'main', taskId, ...(at !== undefined ? { at } : {}) })

  it('Remove takes off the wake-up at once and keeps the repeating times; a lone one leaves no schedule; no undo', async () => {
    const w = world([owned('daily', { schedule: ROUTINE }, 'active'), owned('once', { schedule: LONE }, 'active')])
    const r = await control(w, 'remove_wake', 'daily')
    expect(r).toMatchObject({ ok: true, command: { state: 'applied', undoUntil: new Date(w.clock.now).toISOString() } })
    expect(w.posts[0]).toEqual({ path: '/task/daily/track', body: { schedule: { crons: ['0 8 * * *'], time_zone: 'UTC' }, text: 'The owner removed the wake-up (atlas\'s check-back) for 2026-11-21T09:00:00.000Z.' } })
    expect(w.byId.get('daily')!.status).toBe('active')
    expect(await w.commands.undo('op-remove_wake-daily-')).toEqual({ ok: false, refusal: 'undo_expired' })
    await control(w, 'remove_wake', 'once')
    expect(w.posts[1]).toEqual({ path: '/task/once/track', body: { schedule: null, text: 'The owner removed the wake-up for 2026-11-21T09:00:00.000Z.' } })
    expect(w.byId.get('once')!.properties.schedule).toBeUndefined()
    expect(w.byId.get('once')!.status).toBe('active')
  })

  it('Move gives the wake-up a new time and keeps who it is for, its reason and its session', async () => {
    const w = world([owned('daily', { schedule: ROUTINE }, 'active')])
    expect(await control(w, 'reschedule_wake', 'daily', '2026-11-22T10:00:00Z')).toMatchObject({ ok: true, command: { state: 'applied' } })
    expect(w.posts).toEqual([{ path: '/task/daily/track', body: {
      schedule: { ...ROUTINE, at: '2026-11-22T10:00:00.000Z' },
      text: 'The owner moved the wake-up (atlas\'s check-back) from 2026-11-21T09:00:00.000Z to 2026-11-22T10:00:00.000Z.',
    } }])
  })

  it('refuses both without a wake-up, Move without a time or with one that has passed, and on another owner\'s or a closed task', async () => {
    const w = world([
      owned('crons', { schedule: { crons: ['0 8 * * *'], time_zone: 'UTC' } }, 'active'), owned('plain', {}, 'active'), owned('once', { schedule: LONE }, 'active'),
      { id: 'theirs', status: 'active', properties: { assignee_ids: ['dominik'], schedule: LONE } }, owned('closed', { schedule: LONE }, 'resolved'),
    ])
    expect(await control(w, 'remove_wake', 'crons')).toEqual({ ok: false, refusal: 'not_scheduled', message: 'It has no wake-up.' })
    expect(await control(w, 'remove_wake', 'plain')).toEqual({ ok: false, refusal: 'not_scheduled', message: 'It has no wake-up.' })
    expect(await control(w, 'reschedule_wake', 'crons', '2026-11-22T10:00:00Z')).toEqual({ ok: false, refusal: 'not_scheduled', message: 'It has no wake-up to move.' })
    expect(await control(w, 'reschedule_wake', 'once')).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(await control(w, 'reschedule_wake', 'once', 'soon')).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(await control(w, 'reschedule_wake', 'once', '2026-11-19T09:00:00Z')).toEqual({ ok: false, refusal: 'invalid', message: 'That time has passed: pick one still to come.' })
    for (const kind of ['remove_wake', 'reschedule_wake'] as const) {
      expect(await control(w, kind, 'theirs', '2026-11-22T10:00:00Z')).toMatchObject({ ok: false, refusal: 'not_owner' })
      expect(await control(w, kind, 'closed', '2026-11-22T10:00:00Z')).toMatchObject({ ok: false, refusal: 'task_closed' })
    }
    expect(w.posts).toEqual([])
    expect(w.store.commands()).toEqual([])
  })
})

describe('the panel\'s buttons (release 1 of the new Inbox)', () => {
  const REVIEW = { id: 's1', who: 'lara', kind: 'review', why: 'Four pages are live', since: '2026-11-18T08:00:00.000Z', session_id: 's1' }
  const QUESTION = { id: 's2', who: 'lara', kind: 'question', why: 'Old links or dashboard?', since: '2026-11-18T09:00:00.000Z', session_id: 's2' }
  const STOPPED = { id: 's3', who: 'lara', kind: 'stopped', why: 'permission denied', since: '2026-11-18T10:00:00.000Z', session_id: 's3' }
  const CHECK = { at: '2026-12-01T10:00:00.000Z', by: 'atlas', by_session: 's1' }
  const review = (w: ReturnType<typeof world>, taskId: string, more: Record<string, unknown> = {}) =>
    w.commands.submit({ opId: `r-${taskId}`, kind: 'review', spaceId: 'main', taskId, ...more })
  const passed = async (w: ReturnType<typeof world>) => { w.later(UNDO_WINDOW_MS + 1); await w.commands.tick() }

  it('Approve with nothing coming closes the task', async () => {
    const w = world([owned('t', { waits: [REVIEW] }, 'active')])
    expect(await review(w, 't', { keepCheck: true })).toMatchObject({ ok: true })
    await passed(w)
    expect(w.byId.get('t')!.status).toBe('resolved')
  })

  it('Approve keeps a coming check: the review goes, the wake-up and the task stay', async () => {
    const w = world([owned('t', { waits: [REVIEW], schedule: CHECK }, 'active')])
    await review(w, 't', { keepCheck: true })
    await passed(w)
    expect(w.posts).toEqual([{ path: '/task/t/track', body: { waits: null, text: APPROVED_CHECK_STAYS, kind: 'reviewed' } }])
    expect(w.byId.get('t')).toMatchObject({ status: 'active', properties: { schedule: CHECK } })
  })

  it('Approve keeps a check that was set after the click, and the plain review still ends it', async () => {
    const w = world([owned('t', { waits: [REVIEW] }, 'active'), owned('old', { waits: [REVIEW], schedule: CHECK }, 'active')])
    await review(w, 't', { keepCheck: true })
    w.byId.get('t')!.properties.schedule = CHECK
    await review(w, 'old')
    await passed(w)
    expect(w.byId.get('t')).toMatchObject({ status: 'active', properties: { schedule: CHECK } })
    expect(w.byId.get('old')!.status).toBe('resolved')
  })

  it('Approve answers the review it was clicked on and leaves another one, with a check or a routine', async () => {
    const other = { ...REVIEW, id: 's8', session_id: 's8' }
    for (const schedule of [CHECK, { crons: ['0 8 * * *'], time_zone: 'UTC' }]) {
      const w = world([owned('t', { waits: [REVIEW, other], schedule }, 'active')])
      await review(w, 't', { keepCheck: true, waitId: 's1' })
      await passed(w)
      expect(w.byId.get('t')!.properties.waits).toEqual([other])
    }
  })

  it('a close asks which bound items stay, keeps those, and one bound after the choice stays too', async () => {
    for (const kind of ['review', 'close'] as const) {
      const bound = ['d1', 'd2']
      const w = world([owned('t', { waits: [REVIEW] }, 'active')], { bound })
      expect(await w.commands.submit({ opId: 'op-0', kind, spaceId: 'main', taskId: 't' })).toMatchObject({ ok: false, refusal: 'bound_items' })
      expect(await w.commands.bound('main', 't')).toEqual([{ id: 'd1', type: 'note', title: null }, { id: 'd2', type: 'note', title: null }])
      expect(await w.commands.submit({ opId: 'op-1', kind, spaceId: 'main', taskId: 't', keep: ['d1'], asked: ['d1', 'd2'] })).toMatchObject({ ok: true })
      bound.push('d3')
      await passed(w)
      expect(w.posts.at(-1)!.body).toMatchObject({ keep: ['d1', 'd3'], status: kind === 'review' ? 'resolved' : 'invalidated' })
    }
  })

  it('Not needed on a routine ends its schedule and drops it; without the flag it is refused, as before', async () => {
    const w = world([owned('r', { schedule: { crons: ['0 8 * * *'], time_zone: 'UTC' } }, 'active')])
    expect(await w.commands.submit({ opId: 'op-a', kind: 'close', spaceId: 'main', taskId: 'r' })).toMatchObject({ ok: false, refusal: 'scheduled' })
    await w.commands.submit({ opId: 'op-b', kind: 'close', spaceId: 'main', taskId: 'r', endSchedule: true })
    await passed(w)
    expect(w.byId.get('r')).toMatchObject({ status: 'invalidated' })
    expect(w.byId.get('r')!.properties.schedule).toBeUndefined()
  })

  type Problem = { refusal: 'no_project' | 'not_delivered' | 'task_closed'; message: string }
  /** A world whose sessions in `open` take a message (busy ones cannot), and which starts sessions beside a task unless `problem` says why not. */
  const talking = (tasks: Parameters<typeof world>[0], open: string[], problem: Problem | null = null) => {
    const w = world(tasks)
    const told: Array<[string, string]> = [], started: Array<{ taskId: string; prompt: string; id: string }> = []
    const state = { problem, busy: [] as string[], requested: false, steps: false, hold: null as string | null }
    w.deps.sessionOpen = (id) => open.includes(id)
    w.deps.openSessionOn = () => open[0] ?? null
    w.deps.say = async (id, text) => { if (state.busy.includes(id)) return 'busy'; told.push([id, text]); return 'delivered' }
    w.deps.startBeside = async (_space, taskId, prompt) => { if (state.problem) return state.problem; const id = `new-${started.length}`; started.push({ taskId, prompt, id }); return { sessionId: id } }
    w.deps.requested = () => state.requested
    w.deps.startHold = () => state.hold
    w.deps.hasOpenSteps = () => state.steps
    return { ...w, told, started, state, tell: (how: 'decide' | 'again' | 'message', more: Record<string, unknown>) => w.commands.submit({ opId: 'op-t', kind: 'tell', spaceId: 'main', taskId: 't', tell: how, ...more }) }
  }

  it('You decide tells the session that asked and takes its question off, and no other ask', async () => {
    const w = talking([owned('t', { waits: [QUESTION, REVIEW] }, 'active')], ['s9', 's2'])
    expect(await w.tell('decide', { waitId: 's2' })).toMatchObject({ ok: true, command: { state: 'applied', continued: { sessionId: 's2', how: 'delivered' } } })
    expect(w.told).toEqual([['s2', expect.stringContaining('Old links or dashboard?')]])
    expect(w.byId.get('t')!.properties.waits).toEqual([REVIEW])
    expect(w.posts.at(-1)!.body.text).toBe('lara left the decision to the agent: Old links or dashboard?')
  })

  it('You decide on a question whose session is gone starts one with it', async () => {
    const w = talking([owned('t', { waits: [QUESTION] }, 'active')], [])
    expect(await w.tell('decide', { waitId: 's2' })).toMatchObject({ ok: true, command: { continued: { how: 'started' } } })
    expect(w.told).toEqual([])
    expect(w.started).toEqual([{ taskId: 't', prompt: expect.stringContaining('Old links or dashboard?'), id: expect.any(String) }])
  })

  it('Try again sends the stopped agent on in its session and is told what failed', async () => {
    const w = talking([owned('t', { waits: [STOPPED], agent: 'atlas', mode: 'autonomous' }, 'active')], ['s3'])
    await w.tell('again', { waitId: 's3' })
    expect(w.told).toEqual([['s3', expect.stringContaining('permission denied')]])
    expect(w.byId.get('t')!.properties.waits).toBeUndefined()
    expect(await w.commands.submit({ opId: 'op-2', kind: 'tell', spaceId: 'main', taskId: 't', tell: 'again', waitId: 's3' })).toMatchObject({ ok: false, refusal: 'unknown_wait' })
  })

  it('a message on a task without a session starts one with the text and the asks, and sets no delegate', async () => {
    const w = talking([owned('t', { waits: [REVIEW] }, 'active')], [])
    await w.tell('message', { message: 'Fewer columns' })
    expect(w.started[0].prompt).toMatch(/Fewer columns[\s\S]*review: Four pages are live[\s\S]*eml_get/)
    expect(w.byId.get('t')!.properties).toEqual({ assignee_ids: ['lara'], goal: 'Done' })
    expect(w.posts.map((p) => p.body.text)).toEqual(['lara wrote: Fewer columns'])
  })

  it('a message nobody can be given changes nothing and says so; the same click tries again', async () => {
    const w = talking([owned('t', { waits: [REVIEW] }, 'active')], [], { refusal: 'no_project', message: 'no project' })
    expect(await w.tell('message', { message: 'Hi' })).toMatchObject({ ok: false, refusal: 'no_project' })
    w.later(1000)
    await w.commands.tick()
    expect(w.posts).toEqual([])
    expect(w.started).toEqual([])
    w.state.problem = null
    expect(await w.tell('message', { message: 'Hi' })).toMatchObject({ ok: true, command: { state: 'applied' } })
    expect(w.started).toHaveLength(1)
  })

  it('an open session that cannot take it now is never doubled, and a message on a task whose agent is to start goes to that start, not a second session', async () => {
    const w = talking([owned('t', { waits: [QUESTION] }, 'active')], ['s2'])
    w.state.busy = ['s2']
    expect(await w.tell('decide', { waitId: 's2' })).toMatchObject({ ok: false, refusal: 'not_delivered' })
    const next = talking([owned('t', { agent: 'atlas', mode: 'autonomous' })], [])
    next.state.requested = true
    expect(await next.tell('message', { message: 'Hi' })).toMatchObject({ ok: true, command: { state: 'applied', continued: { sessionId: null, how: 'started' } } })
    expect([...w.started, ...next.started, ...w.posts]).toEqual([])
    expect(next.posts.map((p) => p.body.text)).toEqual(['lara wrote: Hi'])
  })

  it('a message on a handed-over task that waits on someone outside goes to its delegate\'s start: the journal and the start brief carry it', async () => {
    const OUTSIDE = { id: 'waiting_on', who: 'lara', kind: 'outside', why: 'Final balances depend on the accountant', since: '2026-11-24T08:00:00.000Z' }
    const w = talking([owned('t', { agent: 'sachi', mode: 'autonomous', checkpoint: 'after', waits: [OUTSIDE], requested_at: '2026-11-19T09:00:00.000Z' }, 'active')], [])
    w.state.requested = true
    expect(await w.tell('message', { message: 'schedule next check' })).toMatchObject({ ok: true, command: { state: 'applied', continued: { sessionId: null, how: 'started' } } })
    // No second session beside the request: the runner starts the delegate.
    expect(w.started).toEqual([])
    // The outside wait is not the owner's to answer: it stays, and the words are in the journal.
    expect(w.byId.get('t')!.properties.waits).toEqual([OUTSIDE])
    expect(w.posts.map((p) => p.body.text)).toEqual(['lara wrote: schedule next check'])
    // The runner's start prompt reads the message until a run started after it; also before its request, which Delegate
    // now writes only once its undo window is over.
    expect(w.commands.briefOf('t', null)).toContain('schedule next check')
    expect(w.commands.briefOf('t', '2026-11-19T09:00:00.000Z')).toContain('schedule next check')
    expect(w.commands.briefOf('t', '2099-01-01T00:00:00.000Z')).toBeUndefined()
  })

  it('a message on a handed-over task whose start something else holds back is refused with the reason, and nothing changes', async () => {
    const w = talking([owned('t', { agent: 'sachi', mode: 'autonomous', checkpoint: 'after' }, 'active')], [])
    w.state.requested = true
    w.state.hold = 'its parent task is not in progress'
    expect(await w.tell('message', { message: 'Hi' })).toMatchObject({ ok: false, refusal: 'not_delivered', message: expect.stringContaining('its parent task is not in progress') })
    expect([...w.started, ...w.posts]).toEqual([])
  })

  it('a tell the cockpit stopped before saying is never said later: the asks stay, and the same click says it', async () => {
    const w = talking([owned('t', { waits: [QUESTION] }, 'active')], ['s2'])
    await w.tell('decide', { waitId: 's2' })
    const said = w.store.get('op-t')!
    const { continued: _c, ...before } = said
    w.store.put({ ...before, state: 'pending' }, w.clock.now)
    w.byId.get('t')!.properties.waits = [QUESTION]
    w.later(1000)
    await w.commands.tick()
    expect(w.told).toHaveLength(1)
    expect(w.byId.get('t')!.properties.waits).toEqual([QUESTION])
    expect(await w.tell('decide', { waitId: 's2' })).toMatchObject({ ok: true })
    expect(w.told).toHaveLength(2)
  })

  it('an ask that keeps a requested delegate from starting comes off, and no second session starts', async () => {
    const w = talking([owned('t', { waits: [STOPPED], agent: 'atlas', mode: 'autonomous' }, 'active')], [])
    w.state.requested = true
    expect(await w.tell('again', { waitId: 's3' })).toMatchObject({ ok: true, command: { state: 'applied' } })
    expect(w.started).toEqual([])
    expect(w.byId.get('t')!.properties.waits).toBeUndefined()
    expect(w.posts.at(-1)!.body.text).toContain('try again')
  })

  it('the tick never undoes a tell that was carried out while it was busy', async () => {
    const w = talking([owned('t', { waits: [QUESTION] }, 'active'), owned('c', {}, 'active')], ['s2'])
    await w.commands.submit({ opId: 'op-close', kind: 'close', spaceId: 'main', taskId: 'c' })
    w.later(UNDO_WINDOW_MS + 1)
    let release = () => {}
    w.deps.say = () => new Promise((resolve) => { release = () => resolve('delivered') })
    const click = w.tell('decide', { waitId: 's2' })
    await new Promise((r) => setTimeout(r, 5))
    w.later(1)
    const tick = w.commands.tick()
    release()
    await Promise.all([click, tick])
    expect(w.store.get('op-t')!.state).toBe('applied')
  })

  it('a message leaves a parked ask and a review held back where they are', async () => {
    const parked = { ...QUESTION, snoozed_until: 'open' }
    const w = talking([owned('t', { waits: [parked, REVIEW, STOPPED] }, 'active')], [])
    w.state.steps = true
    await w.tell('message', { message: 'Hi' })
    expect(w.byId.get('t')!.properties.waits).toEqual([parked, REVIEW])
  })

  it('an answer the session already took off is journaled, and a later ask of it stays', async () => {
    const w = talking([owned('t', { waits: [QUESTION] }, 'active')], ['s2'])
    const later = { ...QUESTION, why: 'And the phone?', since: '2026-11-19T10:00:01.000Z' }
    w.deps.say = async () => { w.byId.get('t')!.properties.waits = [later]; return 'delivered' }
    await w.tell('decide', { waitId: 's2' })
    expect(w.byId.get('t')!.properties.waits).toEqual([later])
    expect(w.posts.at(-1)!.body).toEqual({ text: expect.stringContaining('left the decision') })
  })

  it('a write that fails after the agent was told is finished by the tick, which tells nobody twice', async () => {
    const w = talking([owned('t', { waits: [QUESTION] }, 'active')], ['s2'])
    const get = w.deps.brain
    let broken = false
    w.deps.brain = (space) => { const b = get(space)!; return { ...b, post: async (...a: Parameters<typeof b.post>) => { if (broken) throw new Error('down'); return b.post(...a) } } }
    broken = true
    expect(await w.tell('decide', { waitId: 's2' })).toMatchObject({ ok: true })
    broken = false
    w.later(1000)
    await w.commands.tick()
    expect(w.told).toHaveLength(1)
    expect(w.byId.get('t')!.properties.waits).toBeUndefined()
  })

  it('Take it makes the viewer the owner of a task nobody owns, and of no other', async () => {
    const w = world([{ id: 'free', status: 'planned', properties: {} }, { id: 'theirs', status: 'planned', properties: { assignee_ids: ['dominik'] } }])
    const take = (taskId: string) => w.commands.submit({ opId: `t-${taskId}`, kind: 'take', spaceId: 'main', taskId })
    expect(await take('free')).toMatchObject({ ok: true })
    expect(w.byId.get('free')!.properties.assignee_ids).toEqual(['lara'])
    expect(await take('theirs')).toMatchObject({ ok: false, refusal: 'not_owner' })
  })

  it('Add step makes one planned step of the task with its owner and no agent, once per click', async () => {
    const w = world([owned('t', {}, 'active')])
    const add = () => w.commands.submit({ opId: 'op-s', kind: 'add_step', spaceId: 'main', taskId: 't', title: 'Get the signature' })
    await add()
    await add()
    expect(w.posts.filter((p) => p.path === '/engram/task').map((p) => p.body)).toEqual([
      { title: 'get-the-signature', display_title: 'Get the signature', content: 'Get the signature', scope: 'mission.eml', status: 'planned', parent_id: 't', assignee_ids: ['lara'] },
    ])
    expect(await w.commands.submit({ opId: 'op-e', kind: 'add_step', spaceId: 'main', taskId: 't', title: '  ' })).toMatchObject({ ok: false, refusal: 'invalid' })
  })

  it('Add step is made once across a lost answer, and a brain that fails is a refusal', async () => {
    const w = world([owned('t', {}, 'active')])
    const get = w.deps.brain
    let mode: 'down' | 'lost' | 'ok' = 'down'
    w.deps.brain = (space) => { const b = get(space)!; return { ...b, post: async (path, body) => {
      if (mode === 'down') throw new Error('down')
      const made = await b.post(path, body as Record<string, unknown>) as { id: string }
      if (path === '/engram/task' && mode === 'lost') { Object.assign(w.byId.get(made.id)!, { created_at: new Date(w.clock.now).toISOString() }); w.byId.get('t')!.relations = [{ relation: 'part_of', source_id: made.id, target_id: 't' }]; throw new Error('timeout') }
      return made
    } } }
    const add = () => w.commands.submit({ opId: 'op-s', kind: 'add_step', spaceId: 'main', taskId: 't', title: 'Sign' })
    expect(await add()).toMatchObject({ ok: false, refusal: 'no_brain' })
    mode = 'lost'
    expect(await add()).toMatchObject({ ok: false })
    mode = 'ok'
    expect(await add()).toMatchObject({ ok: true, command: { state: 'applied' } })
    expect(w.posts.filter((p) => p.path === '/engram/task')).toHaveLength(1)
  })

  it('Take it is refused when the brain fails or someone took it meanwhile', async () => {
    const w = world([{ id: 'free', status: 'planned', properties: {} }])
    const get = w.deps.brain
    w.deps.brain = (space) => ({ ...get(space)!, post: async () => { throw new Error('down') } })
    expect(await w.commands.submit({ opId: 'a', kind: 'take', spaceId: 'main', taskId: 'free' })).toMatchObject({ ok: false, refusal: 'no_brain' })
    let reads = 0
    w.deps.brain = (space) => { const b = get(space)!; return { ...b, get: async (p: string, q?: Parameters<typeof b.get>[1]) => { if (++reads === 2) w.byId.get('free')!.properties.assignee_ids = ['dominik']; return b.get(p, q) } } as never }
    expect(await w.commands.submit({ opId: 'b', kind: 'take', spaceId: 'main', taskId: 'free' })).toMatchObject({ ok: false, refusal: 'not_owner' })
  })

  it('a next look without a delegate is set for the agent this home binds in a shared space, not the space\'s first one', async () => {
    const w = world([owned('t', { agent: 'atlas', mode: 'autonomous' }, 'active'), owned('u', {}, 'active')], { agent: 'motti' })
    const set = (taskId: string) => w.commands.submit({ opId: `w-${taskId}`, kind: 'set_wake', spaceId: 'main', taskId, at: '2026-11-21T01:00:00Z' })
    expect(await set('t')).toMatchObject({ ok: true })
    expect(await set('u')).toMatchObject({ ok: true })
    expect(w.byId.get('t')!.properties.schedule).toMatchObject({ by: 'atlas' })
    expect(w.byId.get('u')!.properties.schedule).toMatchObject({ by: 'motti' })
  })

  it('a next look is set for the task\'s agent, else the space\'s, and only ahead', async () => {
    const w = world([owned('t', { agent: 'motti', mode: 'autonomous' }, 'active'), owned('u', {}, 'active')])
    const set = (taskId: string, at: string) => w.commands.submit({ opId: `w-${taskId}-${at}`, kind: 'set_wake', spaceId: 'main', taskId, at })
    expect(await set('t', '2026-11-21T01:00:00Z')).toMatchObject({ ok: true })
    expect(await set('u', '2026-11-21T01:00:00Z')).toMatchObject({ ok: true })
    expect(await set('u', '2026-11-22T01:00:00Z')).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(await set('u', '2026-11-01T01:00:00Z')).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(w.byId.get('t')!.properties.schedule).toMatchObject({ at: '2026-11-21T01:00:00.000Z', by: 'motti' })
    expect(w.byId.get('u')!.properties.schedule).toMatchObject({ by: 'atlas' })
  })

  it('ending a routine as not needed is its owner\'s, ends this cockpit\'s record, and End schedule keeps what the owner kept', async () => {
    const routine = { crons: ['0 8 * * *'], time_zone: 'UTC' }
    const bound = ['d1', 'd2']
    const w = world([owned('r', { schedule: routine }, 'active'), owned('e', { schedule: routine }, 'active'), { id: 'theirs', status: 'active', properties: { assignee_ids: ['dominik'], schedule: routine } }], { bound })
    const ended: string[] = []
    w.deps.endRecord = (_s, id) => { ended.push(id) }
    const kept = { keep: ['d2'], asked: ['d1', 'd2'] }
    expect(await w.commands.submit({ opId: 'x', kind: 'close', spaceId: 'main', taskId: 'theirs', endSchedule: true, ...kept })).toMatchObject({ ok: false, refusal: 'not_owner' })
    await w.commands.submit({ opId: 'y', kind: 'close', spaceId: 'main', taskId: 'r', endSchedule: true, ...kept })
    await w.commands.submit({ opId: 'z', kind: 'end_schedule', spaceId: 'main', taskId: 'e', ...kept })
    await passed(w)
    expect(ended.sort()).toEqual(['e', 'r'])
    expect(w.posts.map((p) => p.body.keep)).toEqual([['d2'], ['d2']])
  })

  it('Start on a session\'s placeholder task needs a name too, and gives it', async () => {
    const w = world([{ id: 'p', status: 'planned', title: 'session-2026-11-25-2ee4035f', properties: { goal: 'Synced' } }])
    const go = (name?: string) => w.commands.submit({ opId: `n-${name}`, kind: 'mode', spaceId: 'main', taskId: 'p', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', ...(name ? { name } : {}) } })
    expect(await go()).toMatchObject({ ok: false, refusal: 'not_ready' })
    await go('Fix the sync')
    await passed(w)
    expect(w.byId.get('p')!.properties.display_title).toBe('Fix the sync')
  })

  it('a stalled step is put off until a date on this cockpit, brought back, and undone', async () => {
    const w = world([owned('s', {}, 'planned')])
    const put = (opId: string, until: string) => w.commands.submit({ opId, kind: 'snooze', spaceId: 'main', taskId: 's', snooze: { key: 'stall:s@x', until } })
    expect(await put('op-o', 'open')).toMatchObject({ ok: false, refusal: 'invalid' })
    await put('op-1', '2026-11-20T01:00:00.000Z')
    await put('op-2', '2026-11-23T01:00:00.000Z')
    expect(w.commands.snoozes()).toEqual([{ key: 'stall:s@x', until: '2026-11-23T01:00:00.000Z' }])
    expect(await w.commands.undo('op-2')).toEqual({ ok: true })
    expect(w.commands.snoozes()).toEqual([{ key: 'stall:s@x', until: '2026-11-20T01:00:00.000Z' }])
    await put('op-3', 'now')
    expect(w.commands.snoozes()).toEqual([])
    expect(w.posts).toEqual([])
  })

  it('Start on a task without a goal sets it with the switch to autonomous, and never rewrites one it has', async () => {
    const w = world([{ id: 'n', status: 'planned', title: 'List on OMR', properties: { assignee_ids: ['lara'] } }, owned('has')])
    const go = (taskId: string, goal?: string) => w.commands.submit({ opId: `h-${taskId}-${goal}`, kind: 'mode', spaceId: 'main', taskId, switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', ...(goal ? { goal } : {}) } })
    expect(await go('n')).toMatchObject({ ok: false, refusal: 'needs_goal' })
    expect(await go('n', 'It is listed.')).toMatchObject({ ok: true })
    await go('has', 'Other')
    await passed(w)
    expect(w.byId.get('n')!.properties).toMatchObject({ goal: 'It is listed.', agent: 'atlas', mode: 'autonomous' })
    expect(w.byId.get('has')!.properties.goal).toBe('Done')
  })
})

describe('create (the New task window)', () => {
  type StartCall = { spaceId: string; taskId: string; prompt: string; promptBy: string; opts?: StartOptions }
  /** A world with the New task window's deps: projects p-ui (brain project ui) and p-folder (none). */
  const createWorld = (tasks: Task[] = []) => {
    const w = world(tasks)
    const starts: StartCall[] = []
    const ended: string[] = []
    const same: Array<[string, boolean]> = []
    w.deps.brainProject = (_space, projectId) => (projectId === 'p-ui' ? 'ui' : projectId === 'p-folder' ? null : undefined)
    w.deps.startOnTask = async (spaceId, taskId, prompt, promptBy, opts) => { starts.push({ spaceId, taskId, prompt, promptBy, opts }); return 's-with-me' }
    w.deps.endSession = async (id) => { ended.push(id) }
    w.deps.setSameSession = (_spaceId, taskId, value) => { same.push([taskId, value]) }
    return { ...w, starts, ended, same }
  }
  const create = (opId: string, patch: Record<string, unknown> = {}) => ({
    opId, kind: 'create' as const, spaceId: 'main',
    create: { text: 'Check the invoice export\nIt drops the VAT line.', projectId: 'p-ui', mode: 'only' as const, ...patch },
  })

  it('only: a planned task named from the text\'s first line, owned by the viewer, journaled; nothing starts', async () => {
    const w = createWorld()
    const r = await w.commands.submit(create('op-only', { goal: 'The export has the VAT line.', priority: 'high', dueDate: '2026-12-20', dependsOn: ['t-a'] }))
    expect(r).toMatchObject({ ok: true, command: { kind: 'create', state: 'applied', created: { taskId: 'new-0', linked: true, journaled: true } } })
    expect(w.posts).toEqual([
      { path: '/engram/task', body: { title: 'check-the-invoice-export', display_title: 'Check the invoice export', content: 'Check the invoice export\nIt drops the VAT line.', scope: 'mission.ui', status: 'planned', assignee_ids: ['lara'], goal: 'The export has the VAT line.', priority: 'high', due_date: '2026-12-20', depends_on: ['t-a'] } },
      { path: '/task/new-0/track', body: { text: 'Made by lara in the New task window.' } },
    ])
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts).toHaveLength(2)
  })

  it('takes the name given over the text, and refuses what it cannot make before anything is written', async () => {
    const w = createWorld()
    await w.commands.submit(create('op-named', { name: 'VAT line in the export' }))
    expect(w.posts[0].body).toMatchObject({ title: 'vat-line-in-the-export', display_title: 'VAT line in the export' })
    const before = w.posts.length
    expect(await w.commands.submit(create('op-x1', { text: '  ' }))).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(await w.commands.submit(create('op-x2', { projectId: 'p-nope' }))).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(await w.commands.submit(create('op-x3', { projectId: 'p-folder' }))).toMatchObject({ ok: false, refusal: 'no_project' })
    expect(await w.commands.submit(create('op-x4', { mode: 'alone', switchTo: { mode: 'autonomous', agent: 'atlas' } }))).toMatchObject({ ok: false, refusal: 'needs_goal' })
    expect(await w.commands.submit(create('op-x5', { mode: 'alone', goal: 'g', switchTo: { mode: 'autonomous', agent: 'nobody' } }))).toMatchObject({ ok: false, refusal: 'agent_not_in_space' })
    expect(await w.commands.submit(create('op-x6', { mode: 'alone', goal: 'g' }))).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(await w.commands.submit(create('op-x7', { mode: 'with_me' }))).toMatchObject({ ok: false, refusal: 'invalid' })
    expect(await w.commands.submit(create('op-x8', { partOf: { taskId: 'gone', relation: 'sub' } }))).toMatchObject({ ok: false, refusal: 'unknown_task' })
    expect(w.posts).toHaveLength(before)
  })

  it('alone now: the switch to autonomous inside it goes its own way, checkpoint after and the provider with it', async () => {
    const w = createWorld()
    const r = await w.commands.submit(create('op-alone', { mode: 'alone', goal: 'The export has the VAT line.', provider: 'codex', switchTo: { mode: 'autonomous', agent: 'atlas' } }))
    expect(r).toMatchObject({ ok: true, command: { state: 'applied', created: { taskId: 'new-0', handedOver: true } } })
    expect(w.store.get('op-alone:hand')).toMatchObject({ kind: 'mode', state: 'pending', taskId: 'new-0', switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'after', provider: 'codex' } })
    expect(w.commands.held('new-0')).toBe(true)
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts.at(-1)).toEqual({ path: '/task/new-0/track', body: { provider: 'codex', mode: 'autonomous', checkpoint: 'after', text: 'Autonomous: atlas works on it on its own, checkpoint after; the owner stays. Its runs use codex.' } })
    expect(w.byId.get('new-0')!.properties).toMatchObject({ agent: 'atlas', mode: 'autonomous', requested_at: new Date(w.clock.now).toISOString() })
  })

  it('alone on a repeating time: "each run" goes to the task\'s record once the hand-over is written', async () => {
    const w = createWorld()
    await w.commands.submit(create('op-routine', { mode: 'alone', goal: 'g', sameSession: true, switchTo: { mode: 'autonomous', agent: 'atlas', checkpoint: 'none', schedule: { cron: '0 9 * * 1', timeZone: 'UTC' } } }))
    expect(w.same).toEqual([])
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.same).toEqual([['new-0', true]])
  })

  it('with me: worked on together at once, and the owner\'s session starts bound to the task, in its desk, on the agent and model picked', async () => {
    const w = createWorld()
    const r = await w.commands.submit(create('op-me', { mode: 'with_me', deskId: 'd-2', provider: 'claude', model: 'claude-opus-5-5' }))
    expect(r).toMatchObject({ ok: true, command: { state: 'applied', created: { taskId: 'new-0', handedOver: true, sessionId: 's-with-me' } } })
    // The space's agent works on it with the owner; the task is active from its first write after it was made.
    expect(w.store.get('op-me:hand')).toMatchObject({ state: 'applied', switchTo: { mode: 'with_you', agent: 'atlas', desk: 'd-2' } })
    expect(w.byId.get('new-0')!.status).toBe('active')
    expect(w.starts).toEqual([{ spaceId: 'main', taskId: 'new-0', promptBy: 'user', prompt: expect.stringContaining('Check the invoice export'), opts: { projectId: 'p-ui', deskId: 'd-2', title: 'Check the invoice export', provider: 'claude', model: 'claude-opus-5-5' } }])
    expect(w.commands.together('new-0')).toBe(true)
  })

  it('a step goes under its task and a follow-up is linked to it; both journals say so, and what it was made from is linked', async () => {
    const w = createWorld([owned('t-root', { display_title: 'Invoice export' }, 'active')])
    await w.commands.submit(create('op-step', { partOf: { taskId: 't-root', relation: 'sub' } }))
    expect(w.posts[0].body).toMatchObject({ parent_id: 't-root' })
    expect(w.posts.slice(1)).toEqual([
      { path: '/task/new-1/track', body: { text: 'Made by lara in the New task window. A sub-task of Invoice export.' } },
      { path: '/task/t-root/track', body: { text: 'Check the invoice export was added here as a sub-task; this task can\'t close before it. (new-1)' } },
    ])
    w.posts.length = 0
    await w.commands.submit(create('op-follow', { partOf: { taskId: 't-root', relation: 'spun' }, derivedFrom: 'e-review' }))
    expect(w.posts[0].body).not.toHaveProperty('parent_id')
    expect(w.posts.filter((p) => p.path === '/relate').map((p) => [p.body.target_id, p.body.relation])).toEqual([['t-root', 'derived_from'], ['e-review', 'derived_from']])
    expect(w.posts.find((p) => p.path === '/task/new-2/track')!.body.text).toBe('Made by lara in the New task window. Follow-up of Invoice export.')
  })

  it('a retry by the same click after a failure part-way does each step once', async () => {
    const w = createWorld([owned('t-root', {}, 'active')])
    const brain = w.deps.brain(null as never)!
    let fail = true
    w.deps.brain = () => ({ get: brain.get, post: async (path: string, body: Record<string, unknown>) => { if (path === '/relate' && fail) { fail = false; throw new Error('brain went away') } return brain.post(path, body) } }) as never
    const input = create('op-retry', { partOf: { taskId: 't-root', relation: 'spun' } })
    expect(await w.commands.submit(input)).toMatchObject({ ok: false, refusal: 'no_brain' })
    expect(w.store.get('op-retry')).toMatchObject({ state: 'failed', created: { taskId: 'new-1' } })
    // The tick leaves it to the click.
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts.filter((p) => p.path === '/relate')).toEqual([])
    expect(await w.commands.submit(input)).toMatchObject({ ok: true, command: { state: 'applied', created: { taskId: 'new-1', linked: true, journaled: true } } })
    expect(w.posts.filter((p) => p.path === '/engram/task')).toHaveLength(1)
    expect(w.posts.filter((p) => p.path === '/relate')).toHaveLength(1)
  })

  it('undo inside the window drops the task first, then the hand-over inside it (never written) and the session it opened', async () => {
    const w = createWorld()
    await w.commands.submit(create('op-u1', { mode: 'alone', goal: 'g', switchTo: { mode: 'autonomous', agent: 'atlas' } }))
    expect(await w.commands.undo('op-u1')).toEqual({ ok: true })
    expect(w.byId.get('new-0')!.status).toBe('invalidated')
    expect(w.store.get('op-u1:hand')!.state).toBe('undone')
    w.later(UNDO_WINDOW_MS + 1)
    await w.commands.tick()
    expect(w.posts.some((p) => p.body.delegation)).toBe(false)

    await w.commands.submit(create('op-u2', { mode: 'with_me', deskId: 'd-1' }))
    expect(await w.commands.undo('op-u2')).toEqual({ ok: true })
    expect(w.byId.get('new-1')!.status).toBe('invalidated')
    expect(w.ended).toEqual(['s-with-me'])
    expect(w.commands.together('new-1')).toBe(false)

    await w.commands.submit(create('op-u3'))
    w.later(UNDO_WINDOW_MS + 1)
    expect(await w.commands.undo('op-u3')).toEqual({ ok: false, refusal: 'undo_expired' })
  })
})
