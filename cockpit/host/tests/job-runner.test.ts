import { describe, it, expect, beforeEach } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JobStore } from '../src/job-store.js'
import { JobRunner, runProjectOf, type JobRunnerDeps, type RunnerSpace, type RunnerTask, type RunSessionState } from '../src/application/job-runner.js'
import { newRecord, RECORD_GRACE_MS, scheduleFactsOf, type Job, type JobRun, runsLeft, withRunsLeft } from '../src/domain/job.js'
import type { ScheduleFields } from '../src/domain/task-mode.js'
import type { DeliveryOutcome } from '../src/domain/session-delivery.js'
import type { WorkerStatus } from '../src/domain/session-attention.js'
import { ROUTINE_RULE } from '../src/domain/run-text.js'
import { planJobMigration } from '../src/domain/job-migration.js'

// The engine fires the tasks' schedules: it reads the open tasks of each space, works out what is due against the
// task's local record, and carries a firing out by the four-line order. It starts only with room, retries a busy
// session, never fires a time twice, and records what came of each run.

const MIN = 60_000
const HOUR = 60 * MIN
const ZONE = 'Asia/Makassar'
const WEEKDAYS_8: ScheduleFields = { crons: ['0 8 * * 1-5'], time_zone: ZONE }
const HOURLY: ScheduleFields = { crons: ['0 * * * *'], time_zone: 'UTC' }

const MAIN: RunnerSpace = { key: null, name: 'Main', shared: false }
const TEAM: RunnerSpace = { key: 'team', name: 'Team', shared: true }

type WorldTask = RunnerTask & { space: string | null }

class World {
  now = Date.parse('2026-11-09T00:00:00Z') // Monday 08:00 in Asia/Makassar
  room = true
  me = 'member'
  spaces: RunnerSpace[] = [MAIN]
  /** Every task of every space, open or closed, by id; `space` says where it lives. */
  tasks = new Map<string, WorldTask>()
  /** Spaces whose brain cannot be asked. */
  unreadable = new Set<string | null>()
  /** Tasks whose version 1 jobs have not moved onto them yet. */
  unmoved = new Set<string>()
  /** Spaces whose first look for schedules left without a job is still to come (the jobs migration). */
  unchecked = new Set<string | null>()
  /** At most this many tasks come back from a list. */
  listLimit = Infinity
  listReads = 0
  taskReads: string[] = []
  /** `linked`: the session was started for the task's record (the ledger's jobId), so it has the bridge's tools. */
  sessions: Array<{ taskId: string; sessionId: string; working: boolean; linked: boolean }> = []
  elsewhere = new Set<string>()
  /** The people of a shared space; null: they cannot be read. */
  members: string[] | null = ['member', 'other']
  /** What the brain server says of a space of unknown kind when it is asked again, by key; the calls are counted. */
  kinds = new Map<string | null, boolean>()
  kindAsked = 0
  states = new Map<string, RunSessionState>()
  statuses = new Map<string, WorkerStatus>()
  started: Array<{ record: Job; task: RunnerTask; sessionId: string; text: string }> = []
  startProblem: string | null = null
  /** Tasks without a project a new session could start in. */
  noProject = new Set<string>()
  delivered: Array<{ sessionId: string; text: string }> = []
  deliveryOutcome: DeliveryOutcome = 'resumed'
  outcomes = new Map<string, DeliveryOutcome>()
  edits: Array<{ taskId: string; text?: string; schedule: ScheduleFields | null }> = []
  editFails = false
  alerts: string[] = []
  flagged: string[] = []
  ended: string[] = []
  file = join(mkdtempSync(join(tmpdir(), 'jobs-')), 'jobs.json')
  store = new JobStore(this.file)

  task(id: string, schedule: ScheduleFields | null, patch: Partial<RunnerTask> & { space?: string | null; owner?: string[] } = {}): WorldTask {
    const { space = null, owner = ['member'], properties, ...rest } = patch
    const task: WorldTask = {
      id, title: `slug-${id}`, content: `Do the work of ${id}.`, status: 'active', scope: 'mission.eml', ingested_by: 'member', space,
      properties: { assignee_ids: owner, display_title: `Task ${id}`, ...(schedule ? { agent: 'atlas', mode: 'autonomous', checkpoint: 'none', schedule } : {}), ...properties },
      ...rest,
    }
    this.tasks.set(id, task)
    return task
  }

  patch(id: string, patch: Partial<WorldTask>): void {
    this.tasks.set(id, { ...this.tasks.get(id)!, ...patch })
  }

  scheduleOf(id: string): ScheduleFields | null {
    return this.tasks.get(id)?.properties?.schedule ?? null
  }

  setSchedule(id: string, schedule: ScheduleFields | null): void {
    const task = this.tasks.get(id)!
    const { schedule: _old, ...rest } = task.properties ?? {}
    this.patch(id, { properties: { ...rest, ...(schedule ? { schedule } : {}) } })
  }

  session(taskId: string, sessionId: string, working = false, linked = true): void {
    this.sessions.unshift({ taskId, sessionId, working, linked })
    this.states.set(sessionId, working ? 'working' : 'idle')
  }

  wait(taskId: string, sessionId: string, kind: string): void {
    const task = this.tasks.get(taskId)!
    this.patch(taskId, { properties: { ...task.properties, waits: [{ id: sessionId, who: 'member', kind, why: 'asks', session_id: sessionId }] } })
  }

  deps(patch: Partial<JobRunnerDeps> = {}): JobRunnerDeps {
    return {
      store: this.store,
      now: () => this.now,
      me: this.me,
      spaces: () => this.spaces,
      openTasks: async (space) => {
        if (this.unreadable.has(space.key)) return null
        this.listReads += 1
        return [...this.tasks.values()].filter((t) => t.space === space.key && ['planned', 'active'].includes(t.status)).slice(0, this.listLimit).map((t) => structuredClone(t))
      },
      task: async (space, taskId) => {
        if (this.unreadable.has(space.key)) throw new Error('the brain does not answer')
        this.taskReads.push(taskId)
        const found = this.tasks.get(taskId)
        return found && found.space === space.key ? structuredClone(found) : null
      },
      waitsForMigration: (taskId) => this.unmoved.has(taskId),
      migratingTasks: () => new Set(this.unmoved),
      holdsFirstSight: (space) => this.unchecked.has(space.key),
      spaceKind: async (space) => { this.kindAsked += 1; return this.kinds.get(space.key) ?? null },
      members: async () => this.members,
      workingElsewhere: async (_space, taskId) => this.elsewhere.has(taskId),
      sessionsOf: (taskId) => this.sessions.filter((s) => s.taskId === taskId).map(({ sessionId, working, linked }) => ({ sessionId, working, linked })),
      editSchedule: async (_space, taskId, edit, text) => {
        if (this.editFails) throw new Error('the brain refused the write')
        const before = this.scheduleOf(taskId)
        const next = edit(before, this.tasks.get(taskId) as never)
        const changed = JSON.stringify(next) !== JSON.stringify(before)
        const line = typeof text === 'function' ? text(before, next, changed) : text
        if (!changed && !line) return
        this.setSchedule(taskId, next)
        this.edits.push({ taskId, schedule: next, ...(line ? { text: line } : {}) })
      },
      place: () => (this.room ? { done: () => {} } : null),
      sessionState: (id) => this.states.get(id) ?? 'queued',
      sessionRuns: (id) => ['working', 'idle'].includes(this.states.get(id) ?? ''),
      statusSince: (id) => { const kind = this.statuses.get(id); return kind ? { kind, reason: kind === 'review' ? 'Brief written' : null } : null },
      deliver: async (sessionId, text) => {
        this.delivered.push({ sessionId, text })
        return this.outcomes.get(sessionId) ?? this.deliveryOutcome
      },
      projectOf: (_record, task) => (this.noProject.has(task.id) ? null : 'eml'),
      startWorker: (record, task, sessionId, text) => {
        if (this.startProblem) return this.startProblem
        this.started.push({ record, task, sessionId, text })
        return null
      },
      notify: (input) => { this.alerts.push(`${input.kind}: ${input.title}: ${input.body}`) },
      flag: (_record, text) => { this.flagged.push(text) },
      log: () => {},
      timeZone: () => ZONE,
      onGrantEnd: (record, tools) => { this.ended.push(`${record.id}:${tools.join(',')}`) },
      // The tests move the clock themselves: every pass reads the tasks.
      deriveEveryMs: 0,
      ...patch,
    }
  }
}

let world: World
let runner: JobRunner
const runs = (id: string) => world.store.runs(id)
const statuses = (id: string) => runs(id).map((r) => r.status)
/** The first pass sees the schedule (its cursor is now); then the clock moves to `at` and a pass runs. */
const firstSeenThen = async (at: string) => {
  await runner.tick()
  world.now = Date.parse(at)
  await runner.tick()
}

/** The session of the task works past the time, and is quiet again only shortly before the next one: left out. */
const leftOutLater = async (taskId: string) => {
  world.session(taskId, 's-work', true)
  await runner.tick()
  world.sessions[0].working = false
  world.states.set('s-work', 'idle')
  world.now = Date.parse('2026-11-09T01:45:00Z')
  await runner.tick()
}

beforeEach(() => {
  world = new World()
  runner = new JobRunner(world.deps())
})

describe('deriving what is due', () => {
  it('makes a record when a schedule is first seen, with the cursor at now: no time of the past fires', async () => {
    world.now = Date.parse('2026-11-09T00:30:00Z') // 08:30: today's 08:00 has passed
    world.task('daily', WEEKDAYS_8)
    await runner.tick()
    expect(world.store.get('daily')).toMatchObject({ id: 'daily', taskId: 'daily', spaceId: null, cursor: '2026-11-09T00:30:00.000Z', firedWake: null, runCount: 0, notify: 'needs-me' })
    expect(runs('daily')).toEqual([])
    expect(world.started).toEqual([])
  })

  it('starts a new session with the prompt built from the task and a line naming what fired, and not again for the same time', async () => {
    world.task('daily', WEEKDAYS_8, { properties: { mode: 'autonomous', checkpoint: 'none' } })
    await firstSeenThen('2026-11-10T00:00:30Z')
    await runner.tick()
    await runner.tick()
    expect(world.started).toHaveLength(1)
    const text = world.started[0].text
    expect(text.split('\n')[0]).toBe('The task\'s schedule started you for "Task daily" (task daily).')
    expect(text).toContain('Do the work of daily.')
    // a run for a schedule is never told to close the task
    expect(text).toContain('Autonomy level 3: run on its own. Do this run to the end on your own; ask only when you cannot go on.')
    expect(text).not.toContain('Closing means')
    expect(text.split('\n\n').at(-1)).toBe(
      '[From the cockpit, not from your user: run 1 for task "Task daily" (daily). '
      + 'What fired: the repeating time on weekdays at 08:00 (cron "0 8 * * 1-5", Asia/Makassar), due Tue 10 Nov 08:00. '
      + `Nobody may be watching: end your turn with end_turn if you have it. ${ROUTINE_RULE}]`,
    )
    expect(world.store.get('daily')).toMatchObject({ cursor: '2026-11-10T00:00:30.000Z', runCount: 1, lastRunAt: '2026-11-10T00:00:30.000Z' })
    expect(runs('daily')).toEqual([expect.objectContaining({
      status: 'started', number: 1, trigger: 'schedule', dueAt: '2026-11-10T00:00:00.000Z', sessionId: world.started[0].sessionId, newSession: true,
      fired: { crons: [{ cron: '0 8 * * 1-5', dueAt: '2026-11-10T00:00:00.000Z' }], timeZone: ZONE },
    })])
  })

  it('fires nothing while the task is parked: its wake-up fires once it comes back, a repeating time due meanwhile is not made up', async () => {
    const parked = [{ id: 's', who: 'member', kind: 'question', why: 'Before the sale?', snoozed_until: 'open' }]
    const wake = { at: '2026-11-09T23:30:00.000Z', by: 'atlas' }
    world.task('daily', WEEKDAYS_8, { properties: { waits: parked } })
    world.task('check', wake, { properties: { waits: parked } })
    await firstSeenThen('2026-11-10T00:00:30Z')
    await runner.tick()
    expect(world.started).toEqual([])
    world.task('daily', WEEKDAYS_8)
    world.task('check', wake)
    world.now = Date.parse('2026-11-10T00:05:00Z')
    await runner.tick()
    expect(world.started.map((s) => s.task.id)).toEqual(['check'])
  })

  it('starts the session with the record\'s project and limits, for the task and the record', async () => {
    world.task('daily', WEEKDAYS_8)
    await runner.tick()
    world.store.put({ ...world.store.get('daily')!, projectId: 'bp-other', limited: true, toolProfile: { deny: ['Bash'] } as never })
    world.now = Date.parse('2026-11-10T00:00:30Z')
    await runner.tick()
    expect(world.started[0].record).toMatchObject({ id: 'daily', taskId: 'daily', projectId: 'bp-other', limited: true, toolProfile: { deny: ['Bash'] } })
    expect(world.started[0].task).toMatchObject({ id: 'daily', scope: 'mission.eml' })
  })

  it('tells a routine\'s run what its autonomy level asks, and that no run closes a task with repeating times', async () => {
    world.task('daily', WEEKDAYS_8, { properties: { mode: 'autonomous', checkpoint: 'after' } })
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started[0].text).toMatch(/Autonomy level 2: act, then ask for review\. /)
    expect(world.started[0].text).toContain(ROUTINE_RULE)
    expect(world.started[0].text).not.toContain('Closing')
  })

  it('makes one firing of several times due at once, naming all of them: the wake-up and every repeating time', async () => {
    world.task('multi', { crons: ['0 8 * * 1-5', '0 8 * * 2'], at: '2026-11-09T23:30:00.000Z', why: 'Check the reply.', by_session: 'gone', time_zone: ZONE })
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started).toHaveLength(1)
    expect(runs('multi')).toHaveLength(1)
    expect(runs('multi')[0]).toMatchObject({ number: 1, dueAt: '2026-11-09T23:30:00.000Z' })
    const parts = world.started[0].text.split('\n\n')
    expect(parts.at(-2)).toContain('What fired: the wake-up set for Tue 10 Nov 07:30 (Asia/Makassar), 31 min late; the repeating time on weekdays at 08:00 (cron "0 8 * * 1-5", Asia/Makassar), due Tue 10 Nov 08:00; the repeating time every Tuesday at 08:00 (cron "0 8 * * 2", Asia/Makassar), due Tue 10 Nov 08:00.')
    expect(parts.at(-1)).toBe('The wake-up\'s reason: Check the reply.')
  })

  it('records a repeating time due longer ago than six hours as missed and tells; a wake-up fires late', async () => {
    world.task('daily', { crons: ['0 9 * * *'], time_zone: ZONE })
    world.task('once', { at: '2026-11-09T02:00:00.000Z', why: 'Check reply.' })
    await firstSeenThen('2026-11-09T09:00:00Z') // 17:00 local: the 09:00 time is 8 h late
    expect(statuses('daily')).toEqual(['missed'])
    expect(runs('daily')[0]).toMatchObject({ number: 0, dueAt: '2026-11-09T01:00:00.000Z', note: 'due 8 h ago while the cockpit was not running' })
    expect(world.alerts).toEqual([expect.stringMatching(/^missed: Task daily: Missed a run due 8 h ago while the cockpit was not running \(cron "0 9 \* \* \*"\)/)])
    expect(world.store.get('daily')).toMatchObject({ cursor: '2026-11-09T09:00:00.000Z', runCount: 0 })
    expect(statuses('once')).toEqual(['started'])
    expect(world.started[0].text).toMatch(/420 min late/)
  })

  it('fires a wake-up that was due before the schedule was first seen', async () => {
    world.now = Date.parse('2026-11-09T05:00:00Z')
    world.task('once', { at: '2026-11-09T02:00:00.000Z' })
    await runner.tick()
    expect(statuses('once')).toEqual(['started'])
  })

  it('reads the open tasks once per space and pass, and no task on its own', async () => {
    world.spaces = [MAIN, TEAM]
    for (let i = 0; i < 20; i++) world.task(`t${i}`, WEEKDAYS_8)
    world.task('theirs', WEEKDAYS_8, { space: 'team' })
    await firstSeenThen('2026-11-10T00:00:30Z')
    // two passes, two spaces: four lists
    expect(world.listReads).toBe(4)
    // a task is read on its own only when one of its runs is tried: two starts per pass
    expect(world.taskReads).toHaveLength(2)
  })

  it('reads the tasks at most once a minute, while every tick still settles and starts runs', async () => {
    runner = new JobRunner(world.deps({ deriveEveryMs: undefined }))
    world.task('daily', WEEKDAYS_8)
    await runner.tick()
    world.now += 30_000
    await runner.tick()
    expect(world.listReads).toBe(1)
    // the tick on the minute reads again, also when its timer fires a little early
    world.now += 29_900
    await runner.tick()
    expect(world.listReads).toBe(2)
  })

  it('leaves a space alone whose tasks cannot be read: nothing fires, and no record is touched', async () => {
    world.task('daily', WEEKDAYS_8)
    world.store.put({ ...newRecord({ id: 'old', spaceId: null }, '2026-11-01T00:00:00.000Z'), cursor: '2026-11-01T00:00:00.000Z' })
    world.unreadable.add(null)
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started).toEqual([])
    expect(world.store.get('daily')).toBeUndefined()
    expect(world.store.get('old')).toBeDefined()
    // once it can be read, the schedule is seen for the first time: from then on
    world.unreadable.clear()
    await runner.tick()
    expect(world.store.get('daily')?.cursor).toBe('2026-11-10T00:00:30.000Z')
    expect(world.started).toEqual([])
  })

  it('leaves a task alone while its version 1 jobs have not moved onto it: nothing is derived, its record is not touched; the others fire', async () => {
    world.task('unmoved', { ...WEEKDAYS_8, at: '2026-11-09T00:00:00.000Z' })
    world.task('old-record', null)
    world.store.put({ ...newRecord({ id: 'old-record', spaceId: null }, '2026-11-01T00:00:00.000Z'), cursor: '2026-11-01T00:00:00.000Z' })
    world.task('daily', WEEKDAYS_8)
    world.unmoved = new Set(['unmoved', 'old-record'])
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started.map((s) => s.task.id)).toEqual(['daily'])
    expect(world.store.get('unmoved')).toBeUndefined()
    expect(world.store.get('old-record')?.cursor).toBe('2026-11-01T00:00:00.000Z')
    // moved: seen for the first time now
    world.unmoved.clear()
    world.setSchedule('unmoved', WEEKDAYS_8)
    await runner.tick()
    expect(world.store.get('unmoved')?.cursor).toBe('2026-11-10T00:00:30.000Z')
    expect(world.store.get('old-record')).toBeUndefined()
    expect(world.started).toHaveLength(1)
  })

  it('while the jobs migration has not looked through a space for left-over schedules, a schedule is not taken up by being seen: only a task with a record fires', async () => {
    // a schedule the old mirror left on a task without a job: nothing ran it before, and its past wake-up must not fire now
    world.task('leftover', { ...HOURLY, at: '2026-11-08T00:00:00.000Z', why: 'An old check.' })
    // a schedule someone set here since the update: its record was made with it
    world.task('set-here', HOURLY)
    world.store.put(newRecord({ id: 'set-here', spaceId: null }, '2026-11-09T00:00:00.000Z'))
    world.unchecked.add(null)
    await firstSeenThen('2026-11-09T01:00:10Z')
    expect(world.started.map((s) => s.task.id)).toEqual(['set-here'])
    expect(world.store.get('leftover')).toBeUndefined()
    // the migration removed what was left over and is through with the space: from now on a schedule is taken up when seen
    world.setSchedule('leftover', null)
    world.task('new', HOURLY)
    world.unchecked.delete(null)
    world.now += MIN
    await runner.tick()
    expect(world.store.get('new')).toMatchObject({ cursor: '2026-11-09T01:01:10.000Z' })
    expect(world.store.get('leftover')).toBeUndefined()
  })

  it('in a home converted from version 1, a space added after the conversion is not held: a schedule a teammate set on a task there fires', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'jobs-')), 'jobs.json')
    writeFileSync(file, JSON.stringify({ version: 1, timeZone: ZONE, jobs: {}, runs: {}, keys: {} }))
    // the cockpit had only its main space when it converted the file
    world.store = new JobStore(file, [null])
    world.spaces = [MAIN, TEAM]
    runner = new JobRunner(world.deps({ holdsFirstSight: (space) => world.store.awaitsLeftoverLook(space.key) }))
    world.task('main-left', HOURLY)
    world.task('team-task', HOURLY, { space: 'team' })
    await firstSeenThen('2026-11-09T01:00:10Z')
    // the main space waits for its look; the team space came later, and its schedule is real
    expect(world.started.map((s) => s.task.id)).toEqual(['team-task'])
    expect(world.store.get('main-left')).toBeUndefined()
  })

  it('a task whose schedule cannot be derived does not hold up the others', async () => {
    world.task('broken', HOURLY)
    world.task('fine', HOURLY)
    await runner.tick()
    // its schedule is due to end, and the brain refuses that write
    world.store.put(withRunsLeft(world.store.get('broken')!, 0))
    world.editFails = true
    world.now += HOUR
    await runner.tick()
    expect(world.started.map((s) => s.task.id)).toEqual(['fine'])
    expect(world.scheduleOf('broken')).toEqual(HOURLY)
    // the next read tries again
    world.editFails = false
    world.now += MIN
    await runner.tick()
    expect(world.scheduleOf('broken')).toBeNull()
  })

  it('honours a pause: nothing fires, and resumed it goes on from then without making up what fell due', async () => {
    world.task('daily', { ...WEEKDAYS_8, paused: true })
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started).toEqual([])
    expect(world.store.get('daily')?.cursor).toBeNull()
    // a pass over a paused schedule writes nothing more
    const before = world.store.get('daily')!.updatedAt
    world.now += MIN
    await runner.tick()
    expect(world.store.get('daily')!.updatedAt).toBe(before)
    world.setSchedule('daily', WEEKDAYS_8)
    world.now = Date.parse('2026-11-10T03:00:00Z')
    await runner.tick()
    expect(world.started).toEqual([])
    expect(world.store.get('daily')?.cursor).toBe('2026-11-10T03:00:00.000Z')
    world.now = Date.parse('2026-11-11T00:00:30Z')
    await runner.tick()
    expect(world.started).toHaveLength(1)
  })

  it('a record that waits for the user\'s OK holds the task\'s repeating times as it holds the channel; the wake-up still fires, and once approved nothing of the hold is made up', async () => {
    world.task('mail', { crons: ['0 13 * * 1-5', '0 18,22 * * 1-5'], time_zone: ZONE })
    await runner.tick()
    world.store.put({ ...world.store.get('mail')!, pendingApproval: true, updatedAt: '2026-11-01T00:00:00.000Z' })
    world.now = Date.parse('2026-11-09T05:00:30Z') // 13:00 in Asia/Makassar
    await runner.tick()
    expect(world.started).toEqual([])
    expect(runs('mail')).toEqual([])
    expect(world.alerts).toEqual([])
    // the wake-up is set by a session, not by an outside sender: it fires
    world.setSchedule('mail', { crons: ['0 13 * * 1-5', '0 18,22 * * 1-5'], at: '2026-11-09T06:00:00.000Z', why: 'Check the reply.', time_zone: ZONE })
    world.now = Date.parse('2026-11-09T06:00:30Z')
    await runner.tick()
    expect(world.started).toHaveLength(1)
    expect(runs('mail')[0].fired).toEqual({ wake: { at: '2026-11-09T06:00:00.000Z', why: 'Check the reply.', by: null, bySession: null }, timeZone: ZONE })
    // approved after 18:00: that time is not made up; 22:00 fires
    const { pendingApproval: _ok, ...approved } = world.store.get('mail')!
    world.store.put(approved)
    world.now = Date.parse('2026-11-09T10:30:00Z')
    await runner.tick()
    expect(world.started).toHaveLength(1)
    world.now = Date.parse('2026-11-09T14:00:30Z')
    await runner.tick()
    expect(world.started).toHaveLength(2)
    expect(runs('mail').at(-1)!.fired?.crons).toEqual([{ cron: '0 18,22 * * 1-5', dueAt: '2026-11-09T14:00:00.000Z' }])
  })

  it('a run of a repeating time that waits when the record comes to wait for the user\'s OK is skipped, with a note, and is no run', async () => {
    world.task('mail', HOURLY)
    await runner.tick()
    world.room = false
    world.now = Date.parse('2026-11-09T01:00:10Z')
    await runner.tick()
    expect(statuses('mail')).toEqual(['waiting'])
    world.store.put({ ...world.store.get('mail')!, pendingApproval: true })
    world.room = true
    world.now = Date.parse('2026-11-09T01:10:10Z')
    await runner.tick()
    expect(world.started).toEqual([])
    expect(runs('mail')).toMatchObject([{ number: 0, status: 'skipped', note: 'the task waits for the user\'s OK: its repeating times do not run until it is given', fired: { crons: [{ cron: '0 * * * *', dueAt: '2026-11-09T01:00:00.000Z' }] } }])
    expect(world.store.get('mail')!.runCount).toBe(0)
  })

  it('a waiting run that carries the wake-up and a repeating time starts while the record waits for the user\'s OK, for its wake-up alone', async () => {
    world.task('both', { ...HOURLY, at: '2026-11-09T01:00:00.000Z', why: 'Check the reply.' })
    await runner.tick()
    world.room = false
    world.now = Date.parse('2026-11-09T01:00:10Z')
    await runner.tick()
    expect(runs('both')).toMatchObject([{ status: 'waiting', fired: { crons: [{ cron: '0 * * * *' }], wake: { at: '2026-11-09T01:00:00.000Z' } } }])
    world.store.put({ ...world.store.get('both')!, pendingApproval: true })
    world.room = true
    world.now = Date.parse('2026-11-09T01:10:10Z')
    await runner.tick()
    expect(world.started).toHaveLength(1)
    const [started, skipped] = runs('both')
    expect(started).toMatchObject({ status: 'started', number: 1 })
    expect(started.fired).not.toHaveProperty('crons')
    expect(skipped).toMatchObject({ number: 0, status: 'skipped', fired: { crons: [{ cron: '0 * * * *', dueAt: '2026-11-09T01:00:00.000Z' }] } })
  })

  it('the reviewer\'s case: a mail routine and a job that waited for the OK on one task, moved at 13:30: the held job is not moved, the others are not held, and there is no 09:00 run, no second 13:00 and no missed time', async () => {
    const now = Date.parse('2026-11-09T05:30:00Z') // Monday 13:30 in Asia/Makassar
    const v1 = (id: string, cron: string, nextRunAt: string, patch: Record<string, unknown> = {}) => ({
      id, name: id, kind: 'routine', spaceId: null, createdBy: null, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', taskId: 'mail',
      prompt: `Do ${id}.`, target: { type: 'worker', projectId: 'eml' }, triggers: [{ type: 'schedule', cron, timeZone: ZONE }],
      toolProfile: null, reply: {}, end: null, notify: 'needs-me', paused: false, pausedReason: null, endedAt: null, nextRunAt, runCount: 3, failures: 0, ...patch,
    })
    const jobs = [
      v1('noon', '0 13 * * 1-5', '2026-11-10T05:00:00.000Z'),
      v1('evening', '0 18,22 * * 1-5', '2026-11-09T10:00:00.000Z'),
      // v1 never fired it: it waited for the user's OK, and its time stood at 09:00 today
      v1('morning', '0 9 * * *', '2026-11-09T01:00:00.000Z', { pendingApproval: true, triggers: [{ type: 'schedule', cron: '0 9 * * *', timeZone: ZONE }, { type: 'mail', match: [] }] }),
    ]
    const task = world.task('mail', null)
    const [planned] = planJobMigration({
      jobs: jobs as never, runs: {}, keys: {}, space: { key: null, name: 'Main', shared: false }, me: 'member', now,
      tasks: { mail: { id: 'mail', status: 'active', content: task.content, properties: task.properties as never } }, routineTaskOf: () => null,
    }).tasks
    // the held job is not moved (one hold of a task would hold the others' times too); the cursor is the migration's now
    expect(planned.schedule?.crons).toEqual(['0 13 * * 1-5', '0 18,22 * * 1-5'])
    expect(planned.jobs.find((j) => j.id === 'morning')).toMatchObject({ kind: 'lost', what: expect.stringContaining('NOT MOVED, IT NO LONGER FIRES: it was waiting for your OK') })
    expect(planned.record).toMatchObject({ cursor: '2026-11-09T05:30:00.000Z', triggers: [] })
    expect(planned.record).not.toHaveProperty('pendingApproval')
    world.setSchedule('mail', planned.schedule)
    world.store.put({ ...planned.record!, updatedAt: '2026-11-01T00:00:00.000Z' })
    world.now = now
    await runner.tick()
    expect(world.started).toEqual([])
    // the evening time runs, as it did before the update
    world.now = Date.parse('2026-11-09T10:00:30Z')
    await runner.tick()
    expect(world.started).toHaveLength(1)
    expect(runs('mail')).toMatchObject([{ status: 'started', dueAt: '2026-11-09T10:00:00.000Z' }])
    expect(world.alerts).toEqual([])
  })

  describe('a waiting run of version 1, moved onto its task', () => {
    const v1 = (id: string, cron: string, timeZone: string, patch: Record<string, unknown> = {}) => ({
      id, name: id, kind: 'routine', spaceId: null, createdBy: null, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', taskId: 'brief',
      prompt: `Do ${id}.`, target: { type: 'worker', projectId: 'eml' }, triggers: [{ type: 'schedule', cron, timeZone }],
      toolProfile: null, reply: {}, end: null, notify: 'needs-me', paused: false, pausedReason: null, endedAt: null, nextRunAt: '2026-11-10T00:00:00.000Z', runCount: 1, failures: 0, ...patch,
    })
    const waiting = (jobId: string, dueAt: string, attempts: number): JobRun => ({
      id: `run-${jobId}`, jobId, trigger: 'schedule', number: 1, dueAt, createdAt: dueAt, status: 'waiting', attempts,
      nextAttemptAt: attempts > 0 ? dueAt : null, sessionId: null, startedAt: null, finishedAt: null, outcome: null, note: attempts > 0 ? 'a session of the task was busy' : null,
    })
    /** Plans the jobs onto the task 'brief' at `now` and writes what the migration writes: the schedule, the record, the carried runs. */
    const migrate = (jobs: Array<Record<string, unknown>>, runsOf: Record<string, JobRun[]>, now: number) => {
      const task = world.task('brief', null)
      const [planned] = planJobMigration({
        jobs: jobs as never, runs: runsOf, keys: {}, space: { key: null, name: 'Main', shared: false }, me: 'member', now,
        tasks: { brief: { id: 'brief', status: 'active', content: task.content, properties: task.properties as never } }, routineTaskOf: () => null,
      }).tasks
      world.setSchedule('brief', planned.schedule)
      world.store.put({ ...planned.record!, updatedAt: '2026-11-01T00:00:00.000Z' })
      for (const run of planned.runs) world.store.addRun(run)
      world.now = now
      return planned
    }

    it('of a repeating job left out (another time zone than the task\'s): it is not carried, so nothing fires for its cron', async () => {
      const now = Date.parse('2026-11-09T08:30:00Z')
      const planned = migrate(
        [v1('makassar', '0 8 * * 1-5', ZONE), v1('berlin', '0 9 * * 1-5', 'Europe/Berlin')],
        { berlin: [waiting('berlin', '2026-11-09T08:00:00.000Z', 0)] }, now,
      )
      expect(planned.schedule?.crons).toEqual(['0 8 * * 1-5'])
      await runner.tick()
      world.now = Date.parse('2026-11-09T09:00:30Z')
      await runner.tick()
      expect(world.started).toEqual([])
      expect(runs('brief')).toEqual([])
      expect(planned.history.berlin).toMatchObject([{ id: 'run-berlin', status: 'skipped' }])
    })

    it('that had tried to start before, due 2 hours ago: it gets a fresh hour from the migration and starts', async () => {
      const now = Date.parse('2026-11-09T08:30:00Z')
      const planned = migrate([v1('brief', '30 14 * * 1-5', ZONE)], { brief: [waiting('brief', '2026-11-09T06:30:00.000Z', 3)] }, now)
      await runner.tick()
      expect(world.started).toHaveLength(1)
      expect(runs('brief')).toMatchObject([{ id: 'run-brief', status: 'started', dueAt: '2026-11-09T06:30:00.000Z' }])
      // its hour counts from the migration, and its attempts start again
      expect(planned.runs).toMatchObject([{ id: 'run-brief', status: 'waiting', attempts: 0, nextAttemptAt: null, createdAt: '2026-11-09T08:30:00.000Z' }])
    })

    it('that was starting (the host\'s recovery ran before the migration): it is carried as waiting, starts on the next tick, and the task\'s next time fires', async () => {
      const now = Date.parse('2026-11-09T08:30:00Z')
      const starting: JobRun = { ...waiting('brief', '2026-11-09T06:30:00.000Z', 1), status: 'starting', sessionId: 'never-reached', newSession: true }
      const planned = migrate([v1('brief', '30 14 * * 1-5', ZONE)], { brief: [starting] }, now)
      expect(planned.runs).toMatchObject([{ id: 'run-brief', status: 'waiting', attempts: 0, sessionId: null, createdAt: '2026-11-09T08:30:00.000Z' }])
      await runner.tick()
      expect(world.started).toHaveLength(1)
      expect(runs('brief')).toMatchObject([{ id: 'run-brief', status: 'started' }])
      world.statuses.set(world.started[0].sessionId, 'done')
      world.now = Date.parse('2026-11-09T08:31:00Z')
      await runner.tick()
      world.now = Date.parse('2026-11-10T06:30:30Z')
      await runner.tick()
      expect(world.started).toHaveLength(2)
      expect(runs('brief').at(-1)).toMatchObject({ status: 'started', dueAt: '2026-11-10T06:30:00.000Z' })
    })

    it('of a repeating time due longer ago than the late limit: it is missed, kept as history, and not started', async () => {
      const now = Date.parse('2026-11-09T08:30:00Z')
      const planned = migrate([v1('brief', '30 8 * * 1-5', ZONE)], { brief: [waiting('brief', '2026-11-09T00:30:00.000Z', 3)] }, now)
      await runner.tick()
      expect(world.started).toEqual([])
      expect(runs('brief')).toEqual([])
      expect(planned.runs).toEqual([])
      expect(planned.history.brief).toMatchObject([{ id: 'run-brief', status: 'missed', finishedAt: '2026-11-09T08:30:00.000Z' }])
      expect(planned.record).toMatchObject({ runCount: 0 })
    })
  })

  it('a pause seen after the schedule ran forgets the cursor, so the times of the pause are never made up', async () => {
    world.task('hourly', HOURLY)
    await runner.tick()
    world.setSchedule('hourly', { ...HOURLY, paused: true })
    world.now += 2 * HOUR + MIN
    await runner.tick()
    expect(world.store.get('hourly')?.cursor).toBeNull()
    world.setSchedule('hourly', HOURLY)
    world.now += 2 * HOUR
    await runner.tick()
    expect(runs('hourly')).toEqual([])
    world.now += HOUR
    await runner.tick()
    expect(statuses('hourly')).toEqual(['started'])
  })

  it('paused and resumed between two reads: a time that fell inside the pause does not run, though no read saw the pause', async () => {
    world.task('hourly', HOURLY)
    await runner.tick()
    expect(world.store.get('hourly')?.cursor).toBe('2026-11-09T00:00:00.000Z')
    // paused at 00:30 and resumed at 01:10, with no read in between: 01:00 fell inside the pause
    world.setSchedule('hourly', { ...HOURLY, paused: true })
    runner.paused('hourly')
    world.now += HOUR + 10 * MIN
    world.setSchedule('hourly', HOURLY)
    runner.resumed('hourly')
    expect(world.store.get('hourly')?.cursor).toBeNull()
    await runner.tick()
    expect(runs('hourly')).toEqual([])
    expect(world.store.get('hourly')?.cursor).toBe('2026-11-09T01:10:00.000Z')
    // it goes on from the resume: the next time runs
    world.now = Date.parse('2026-11-09T02:00:30Z')
    await runner.tick()
    expect(statuses('hourly')).toEqual(['started'])
  })

  it('fires a time that was due at the schedule\'s end when the pass comes just after it, once, and nothing after', async () => {
    world.task('ends', { ...HOURLY, ends_at: '2026-11-09T01:00:00.000Z' })
    await firstSeenThen('2026-11-09T01:00:25Z')
    expect(runs('ends')).toMatchObject([{ status: 'started', dueAt: '2026-11-09T01:00:00.000Z' }])
    world.statuses.set(world.started[0].sessionId, 'done')
    world.now = Date.parse('2026-11-09T01:01:25Z')
    await runner.tick()
    world.now = Date.parse('2026-11-09T02:00:10Z')
    await runner.tick()
    expect(world.started).toHaveLength(1)
    // past its end the cursor is forgotten: nothing of that time is made up should the end be taken off
    expect(world.store.get('ends')?.cursor).toBeNull()
  })

  it('fires a time at the schedule\'s end itself, and nothing after it', async () => {
    world.task('ends', { ...HOURLY, ends_at: '2026-11-09T01:00:00.000Z' })
    await firstSeenThen('2026-11-09T01:00:00Z')
    expect(statuses('ends')).toEqual(['started'])
    world.statuses.set(world.started[0].sessionId, 'done')
    world.now = Date.parse('2026-11-09T02:00:10Z')
    await runner.tick()
    expect(statuses('ends')).toEqual(['finished'])
    expect(world.started).toHaveLength(1)
  })

  describe('a run limit stored on a record', () => {
    const limit = (id: string, afterRuns: number, runCount: number, extra: Partial<Job> = {}) =>
      world.store.put({ ...newRecord({ id, spaceId: null }, '2026-11-01T00:00:00.000Z'), end: { afterRuns }, runCount, ...extra })

    it('with runs left: the times keep firing, past the old limit, and the user is told once', async () => {
      world.task('routine', HOURLY)
      limit('routine', 3, 1, { notify: 'never' })
      await runner.tick()
      expect(world.store.get('routine')?.end).toBeNull()
      expect(world.scheduleOf('routine')).toEqual(HOURLY)
      for (let hour = 1; hour <= 4; hour++) {
        world.now = Date.parse('2026-11-09T00:00:10Z') + hour * HOUR
        await runner.tick()
        world.statuses.set(world.started.at(-1)!.sessionId, 'done')
      }
      expect(world.started).toHaveLength(4)
      expect(world.alerts.filter((line) => line.includes('no longer exists'))).toEqual([
        expect.stringMatching(/^review: .*: Was set to end after 2 more runs\. That limit no longer exists: its repeating times go on until you remove them on the task\.$/),
      ])
    })

    it('with the runs used up: the repeating times go, the wake-up stays, nobody is told', async () => {
      const wake = { at: '2026-11-10T01:00:00.000Z', why: 'Check.' }
      world.task('routine', { ...HOURLY, ...wake })
      limit('routine', 2, 2)
      await runner.tick()
      expect(world.scheduleOf('routine')).toMatchObject(wake)
      expect(world.scheduleOf('routine')).not.toHaveProperty('crons')
      expect(world.edits.at(-1)?.text).toBe('Its repeating times ended after the runs they were set to have.')
      expect(world.store.get('routine')?.end).toBeNull()
      expect(world.started).toEqual([])
      expect(world.alerts).toEqual([])
    })

    it('tells it in the journal too, and names the end date; a schedule past its end says nothing', async () => {
      world.task('ends', { ...HOURLY, ends_at: '2026-11-20T00:00:00.000Z' })
      world.task('over', { ...HOURLY, ends_at: '2026-11-01T00:00:00.000Z' })
      for (const id of ['ends', 'over']) limit(id, 2, 1)
      await runner.tick()
      expect(world.edits).toEqual([{ taskId: 'ends', schedule: { ...HOURLY, ends_at: '2026-11-20T00:00:00.000Z' }, text: expect.stringContaining('go on until the end date of the schedule') }])
      expect(world.alerts).toHaveLength(1)
      expect(world.store.get('over')?.end).toBeNull()
    })

    it('with the runs used up and the last one open: nothing fires, and the times go once it is over', async () => {
      world.task('routine', HOURLY)
      await runner.tick()
      world.now = Date.parse('2026-11-09T01:00:10Z')
      await runner.tick()
      world.states.set(world.started[0].sessionId, 'working')
      world.store.put(withRunsLeft(world.store.get('routine')!, 0))
      world.now = Date.parse('2026-11-09T02:00:10Z')
      await runner.tick()
      expect(world.started).toHaveLength(1)
      expect(world.scheduleOf('routine')).toEqual(HOURLY)
      world.statuses.set(world.started[0].sessionId, 'done')
      world.now += MIN
      await runner.tick()
      expect(world.scheduleOf('routine')).toBeNull()
      expect(world.started).toHaveLength(1)
    })

    it('with the runs used up by a run that is then skipped: one is left again, so the times stay and the user is told', async () => {
      world.task('routine', HOURLY)
      await runner.tick()
      world.room = false
      world.now = Date.parse('2026-11-09T01:00:10Z')
      await runner.tick()
      expect(statuses('routine')).toEqual(['waiting'])
      world.store.put(withRunsLeft(world.store.get('routine')!, 0))
      world.room = true
      await leftOutLater('routine')
      expect(statuses('routine')).toEqual(['skipped'])
      world.now += MIN
      await runner.tick()
      expect(world.scheduleOf('routine')).toEqual(HOURLY)
      expect(world.alerts.filter((line) => line.includes('1 more run.'))).toHaveLength(1)
    })

    it('used up by a time that is then skipped for the missing OK, while its wake-up goes on: one is left again', async () => {
      world.task('both', { ...HOURLY, at: '2026-11-09T01:00:00.000Z', why: 'Check the reply.' })
      await runner.tick()
      world.room = false
      world.now = Date.parse('2026-11-09T01:00:10Z')
      await runner.tick()
      world.store.put({ ...withRunsLeft(world.store.get('both')!, 0), pendingApproval: true })
      world.room = true
      world.now = Date.parse('2026-11-09T01:10:10Z')
      await runner.tick()
      expect(runs('both').map((r) => r.status)).toEqual(['started', 'skipped'])
      expect(runsLeft(world.store.get('both'))).toBe(1)
      world.statuses.set(world.started[0].sessionId, 'done')
      world.now += MIN
      await runner.tick()
      expect(world.scheduleOf('both')).toMatchObject(HOURLY)
      expect(world.edits.map((e) => e.text)).not.toContain('Its repeating times ended after the runs they were set to have.')
      expect(world.alerts.filter((line) => line.includes('1 more run.'))).toHaveLength(1)
    })

    it('used up, and a run of the wake-up alone is taken back: nothing is left again', async () => {
      world.task('routine', { ...HOURLY, at: '2026-11-09T00:30:00.000Z', why: 'Look again.' })
      limit('routine', 2, 2)
      world.editFails = true
      world.room = false
      world.now = Date.parse('2026-11-09T00:30:10Z')
      await runner.tick()
      expect(runs('routine').map((r) => [r.status, r.fired?.crons?.length ?? 0])).toEqual([['waiting', 0]])
      world.room = true
      world.session('routine', 's-work', true)
      world.now += 2 * MIN
      await runner.tick()
      expect(runsLeft(world.store.get('routine'))).toBe(0)
      expect(runs('routine')).toEqual([])
    })

    it.each([[2, 2], [5, 1]])('times changed between the read and the write stay, and nothing is said (limit %i, %i run)', async (afterRuns, runCount) => {
      world.task('routine', HOURLY)
      limit('routine', afterRuns, runCount)
      const edit = world.deps().editSchedule
      const changed = { ...HOURLY, crons: ['30 * * * *'] }
      runner = new JobRunner(world.deps({
        editSchedule: async (space, id, change, text) => {
          world.setSchedule(id, changed)
          await edit(space, id, change, text)
        },
      }))
      await runner.tick()
      expect(world.scheduleOf('routine')).toEqual(changed)
      expect(world.edits).toEqual([])
      expect(world.alerts).toEqual([])
      expect(world.store.get('routine')?.end).not.toBeNull()
    })

    it('a refused write is tried again: the limit stays, the user is told once it went through', async () => {
      world.task('routine', HOURLY)
      limit('routine', 3, 1)
      world.editFails = true
      await runner.tick()
      expect(runsLeft(world.store.get('routine'))).toBe(2)
      expect(world.alerts).toEqual([])
      world.editFails = false
      world.now += MIN
      await runner.tick()
      world.now += MIN
      await runner.tick()
      expect(world.store.get('routine')?.end).toBeNull()
      expect(world.alerts).toHaveLength(1)
    })

    /** A runner whose brain gives the journal with a task: `before`, then the lines written. `lost`: every answer is lost. */
    // the brain keeps a run limit's line as run_limit with the runs that were left (v0.29)
    const asEntry = (text: string) => { const left = /^Was set to end after (\d+) more run/.exec(text); return left ? { kind: 'note', text, note_kind: 'run_limit', data: { left: Number(left[1]) } } : { kind: 'note', text } }
    const withJournal = (before: Array<{ kind: string; text: string }>, lost = false) => {
      const edit = world.deps().editSchedule
      return new JobRunner(world.deps({
        editSchedule: async (space, id, change, text) => {
          const entries = [...before, ...world.edits.filter((e) => e.taskId === id && e.text).map((e) => asEntry(e.text!))]
          const had = world.edits.length
          await edit(space, id, (current, task) => change(current, { ...task, entries }), text)
          if (lost && world.edits.length > had) throw new Error('the answer was lost')
        },
      }))
    }
    const LINE = 'Was set to end after 2 more runs. That limit no longer exists: its repeating times go on until you remove them on the task.'

    it('a journal line whose answer was lost is not written again: the limit goes, and the user is told once', async () => {
      world.task('routine', HOURLY)
      limit('routine', 3, 1)
      runner = withJournal([], true)
      await runner.tick()
      expect(world.alerts).toEqual([])
      expect(world.store.get('routine')?.end).not.toBeNull()
      for (let pass = 0; pass < 3; pass++) {
        world.now += MIN
        await runner.tick()
      }
      expect(world.edits.map((e) => e.text)).toEqual([LINE])
      expect(world.alerts).toHaveLength(1)
      expect(world.store.get('routine')?.end).toBeNull()
      expect(world.scheduleOf('routine')).toEqual(HOURLY)
    })

    it('also when the schedule got an end date in between', async () => {
      world.task('routine', HOURLY)
      limit('routine', 3, 1)
      runner = withJournal([], true)
      await runner.tick()
      world.setSchedule('routine', { ...HOURLY, ends_at: '2026-11-20T00:00:00.000Z' })
      world.now += MIN
      await runner.tick()
      expect(world.edits.map((e) => e.text)).toEqual([LINE])
      expect(world.alerts).toHaveLength(1)
    })

    it.each([
      ['another note', { kind: 'note', text: 'Started by the task runner.' }],
      ['a change entry with its text', { kind: 'change', text: LINE }],
      ['the line of another limit', asEntry(LINE.replace('2 more', '6 more'))],
    ])('%s in the journal is not its line: it is written', async (_what, entry) => {
      world.task('routine', HOURLY)
      limit('routine', 3, 1)
      runner = withJournal([entry])
      await runner.tick()
      expect(world.edits.map((e) => e.text)).toEqual([LINE])
      expect(world.alerts).toHaveLength(1)
    })

    it('a run taken back leaves several runs left as they are', async () => {
      world.task('routine', HOURLY)
      limit('routine', 5, 1)
      world.editFails = true
      await runner.tick()
      world.room = false
      world.now = Date.parse('2026-11-09T01:00:10Z')
      await runner.tick()
      expect(statuses('routine')).toEqual(['waiting'])
      world.room = true
      await leftOutLater('routine')
      expect(statuses('routine')).toEqual(['skipped'])
      expect(runsLeft(world.store.get('routine'))).toBe(4)
    })

    it.each([[false], [true]])('a record without one never gets one when a time is skipped (with a wake-up that goes on: %s)', async (wake) => {
      const schedule = wake ? { ...HOURLY, at: '2026-11-09T01:00:00.000Z', why: 'Look again.' } : HOURLY
      world.task('plain', schedule)
      await runner.tick()
      world.room = false
      world.now = Date.parse('2026-11-09T01:00:10Z')
      await runner.tick()
      world.room = true
      if (wake) world.store.put({ ...world.store.get('plain')!, pendingApproval: true })
      else await leftOutLater('plain')
      world.now += 2 * MIN
      await runner.tick()
      expect(statuses('plain')).toContain('skipped')
      expect(world.store.get('plain')?.end ?? null).toBeNull()
      expect(world.scheduleOf('plain')).toMatchObject(HOURLY)
    })

    it('goes within the grace of a record that just changed, too', async () => {
      world.task('bare', null)
      limit('bare', 1, 1, { limited: true, updatedAt: new Date(world.now).toISOString() })
      await runner.tick()
      expect(world.store.get('bare')).toMatchObject({ limited: true, end: null })
    })

    it('on a paused task too: used up, the times go; runs left, the user is told and the pause stays', async () => {
      world.task('spent', { ...HOURLY, paused: true })
      world.task('going', { ...HOURLY, paused: true })
      limit('spent', 2, 2)
      limit('going', 5, 1)
      await runner.tick()
      expect(world.scheduleOf('spent')).toBeNull()
      expect(world.scheduleOf('going')).toEqual({ ...HOURLY, paused: true })
      expect(world.alerts).toEqual([expect.stringContaining('Was set to end after 4 more runs')])
    })

    it('at the end of the schedule a used-up limit fires nothing more', async () => {
      world.task('routine', { ...HOURLY, ends_at: '2026-11-09T01:00:00.000Z' })
      limit('routine', 2, 2, { cursor: '2026-11-09T00:30:00.000Z' })
      world.now = Date.parse('2026-11-09T01:00:30Z')
      await runner.tick()
      expect(world.started).toEqual([])
      expect(world.scheduleOf('routine')).toBeNull()
    })

    it('a run that comes before the limit is taken off does not use it up: the times go on', async () => {
      world.task('routine', HOURLY)
      limit('routine', 2, 1, { triggers: [{ type: 'mail', match: [] }] })
      world.editFails = true
      await runner.tick()
      expect(await runner.wake(world.store.get('routine')!, 'mail', '1 new message', 'key-1')).toBe('delivered')
      expect(world.store.get('routine')!.runCount).toBe(2)
      expect(runsLeft(world.store.get('routine'))).toBe(1)
      world.editFails = false
      world.now += MIN
      await runner.tick()
      expect(world.scheduleOf('routine')).toEqual(HOURLY)
      expect(world.alerts.some((line) => line.includes('Was set to end after 1 more run.'))).toBe(true)
    })

    it('a refused write holds nothing else up: with runs left the task fires as scheduled, used up only its wake-up does', async () => {
      const wake = { at: '2026-11-09T00:30:00.000Z', why: 'Look again.' }
      world.task('going', HOURLY)
      world.task('spent', { ...HOURLY, ...wake })
      limit('going', 5, 1)
      limit('spent', 2, 2)
      await runner.tick()
      world.store.put(withRunsLeft(world.store.get('going')!, 4))
      world.setSchedule('spent', { ...HOURLY, ...wake })
      world.store.put(withRunsLeft(world.store.get('spent')!, 0))
      world.editFails = true
      world.now = Date.parse('2026-11-09T01:00:10Z')
      await runner.tick()
      expect(world.started.map((s) => s.task.id).sort()).toEqual(['going', 'spent'])
      expect(runs('spent').at(-1)?.fired).toMatchObject({ wake: { at: wake.at } })
      expect(runs('spent').at(-1)?.fired?.crons ?? []).toEqual([])
    })

    it('a setting the user changes while the pass reads the task is not written over', async () => {
      world.task('bare', null)
      limit('bare', 3, 1, { triggers: [{ type: 'mail', match: [] }] })
      runner = new JobRunner(world.deps({
        openTasks: async () => [],
        task: async (_space, id) => {
          world.store.put({ ...world.store.get('bare')!, limited: true, notify: 'always' })
          return (world.tasks.get(id) ?? null) as never
        },
      }))
      await runner.tick()
      expect(world.store.get('bare')).toMatchObject({ limited: true, notify: 'always', end: null })
    })

    it('never ends a schedule set later: it goes off a record without repeating times, and off one without a schedule', async () => {
      world.task('follow', { at: '2026-11-10T00:00:00.000Z', why: 'Follow up.' })
      limit('follow', 3, 3, { toolProfile: { deniedTools: ['Bash'], mcpServers: null } })
      world.task('bare', null)
      limit('bare', 3, 3, { limited: true })
      await runner.tick()
      expect(world.edits).toEqual([])
      expect(world.store.get('follow')?.end).toBeNull()
      expect(world.store.get('bare')).toMatchObject({ limited: true, end: null })
      expect(world.alerts).toEqual([])
    })
  })
})

describe('who fires: the task\'s owner, by the one rule (the first assignee, else the author)', () => {
  beforeEach(() => {
    world.spaces = [TEAM]
  })

  const fires = async (id: string) => {
    await firstSeenThen('2026-11-10T00:00:30Z')
    return { record: world.store.get(id) !== undefined, started: world.started.some((s) => s.task.id === id) }
  }

  it('fires my task', async () => {
    world.task('mine', WEEKDAYS_8, { space: 'team', owner: ['member', 'other'], ingested_by: 'other' })
    expect(await fires('mine')).toEqual({ record: true, started: true })
    expect(world.store.get('mine')?.spaceId).toBe('team')
  })

  it('leaves another member\'s task to their cockpit: no record, no run', async () => {
    world.task('theirs', WEEKDAYS_8, { space: 'team', owner: ['other', 'member'], ingested_by: 'member' })
    expect(await fires('theirs')).toEqual({ record: false, started: false })
  })

  it('fires a task nobody is assigned to that I authored', async () => {
    world.task('authored', WEEKDAYS_8, { space: 'team', owner: [], ingested_by: 'member' })
    expect(await fires('authored')).toEqual({ record: true, started: true })
  })

  it('leaves a task nobody is assigned to that another member authored', async () => {
    world.task('their-own', WEEKDAYS_8, { space: 'team', owner: [], ingested_by: 'other' })
    expect(await fires('their-own')).toEqual({ record: false, started: false })
  })

  it('fires every task of a local space', async () => {
    world.spaces = [MAIN]
    world.task('local', WEEKDAYS_8, { owner: ['other'], ingested_by: 'other' })
    world.task('agents', WEEKDAYS_8, { owner: [], ingested_by: 'atlas' })
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started.map((s) => s.task.id).sort()).toEqual(['agents', 'local'])
  })

  it('fires nothing in a space whose kind is not known, touches none of its records, and asks again at every read until it is', async () => {
    const unsure: RunnerSpace = { key: 'team', name: 'Team', shared: null }
    world.spaces = [unsure, MAIN]
    world.task('mine', WEEKDAYS_8, { space: 'team' })
    world.task('closed', null, { space: 'team', status: 'resolved' })
    world.task('local', WEEKDAYS_8)
    world.store.put({ ...newRecord({ id: 'mine', spaceId: 'team' }, '2026-11-01T00:00:00.000Z'), cursor: '2026-11-09T00:00:00.000Z' })
    world.store.put({ ...newRecord({ id: 'closed', spaceId: 'team' }, '2026-11-01T00:00:00.000Z'), triggers: [{ type: 'mail', match: [] }] })
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started.map((s) => s.task.id)).toEqual(['local'])
    expect(world.store.get('mine')?.cursor).toBe('2026-11-09T00:00:00.000Z')
    expect(world.store.get('closed')?.triggers).toHaveLength(1)
    expect(world.kindAsked).toBe(2)
    // a message for a task of that space stays with the bridge
    expect(await runner.wake(world.store.get('closed')!, 'mail', '1 new message', 'k1')).toBe('refused')
    world.patch('closed', { status: 'active' })
    expect(await runner.wake(world.store.get('closed')!, 'mail', '1 new message', 'k1')).toBe('retry')
    // the brain server answers: the space is shared, and my task fires from the cursor it had
    world.kinds.set('team', true)
    world.now += MIN
    await runner.tick()
    expect(world.started.map((s) => s.task.id)).toEqual(['local', 'mine'])
  })

  describe('a task no member owns (nobody assigned, written by an agent)', () => {
    const ownerless = () => world.task('agents', WEEKDAYS_8, { space: 'team', owner: [], ingested_by: 'atlas' })

    it('does not fire by being seen, and gets no record', async () => {
      ownerless()
      expect(await fires('agents')).toEqual({ record: false, started: false })
    })

    it('fires on the cockpit that holds a record for it', async () => {
      ownerless()
      world.store.put(newRecord({ id: 'agents', spaceId: 'team' }, '2026-11-01T00:00:00.000Z'))
      expect(await fires('agents')).toEqual({ record: true, started: true })
    })

    it('its record is left alone while the members cannot be read: nothing fires, nothing is removed', async () => {
      ownerless()
      world.store.put({ ...newRecord({ id: 'agents', spaceId: 'team' }, '2026-11-01T00:00:00.000Z'), cursor: '2026-11-10T00:00:10.000Z' })
      world.members = null
      expect(await fires('agents')).toEqual({ record: true, started: false })
      expect(world.store.get('agents')?.cursor).toBe('2026-11-10T00:00:10.000Z')
      world.members = ['member', 'other']
      world.now = Date.parse('2026-11-11T00:00:30Z')
      await runner.tick()
      await runner.tick()
      expect(world.started.map((s) => s.task.id)).toEqual(['agents'])
    })

    it('a task nobody is assigned to that another member wrote is that member\'s, record or not', async () => {
      world.task('their-own', WEEKDAYS_8, { space: 'team', owner: [], ingested_by: 'other' })
      world.store.put({ ...newRecord({ id: 'their-own', spaceId: 'team' }, '2026-11-01T00:00:00.000Z'), limited: true })
      expect(await fires('their-own')).toEqual({ record: true, started: false })
    })
  })

  it('drops the record of a task that went to another member, once no run of it is open', async () => {
    world.task('moved', WEEKDAYS_8, { space: 'team' })
    await runner.tick()
    expect(world.store.get('moved')).toBeDefined()
    world.patch('moved', { properties: { ...world.tasks.get('moved')!.properties, assignee_ids: ['other'] } })
    world.now += RECORD_GRACE_MS
    await runner.tick()
    expect(world.store.get('moved')).toBeUndefined()
    expect(world.taskReads).toEqual([])
  })
})

const HELD_NOTE = 'waits until the current session of the task is done'

describe('a repeating time due while a session of the task works', () => {
  /** Due at 01:00:00Z, seen at 01:00:32Z, while s-work is in a turn. */
  const dueWhileWorking = async (schedule: ScheduleFields = HOURLY) => {
    world.task('mail', schedule)
    world.session('mail', 's-work', true)
    await firstSeenThen('2026-11-09T01:00:32Z')
  }
  const unassign = () => world.patch('mail', { ingested_by: 'other', properties: { ...world.tasks.get('mail')!.properties, assignee_ids: [] } })
  const done = () => {
    world.sessions[0].working = false
    world.states.set('s-work', 'idle')
  }
  const at = async (time: string) => {
    world.now = Date.parse(`2026-11-09T${time}Z`)
    await runner.tick()
  }

  it('two seconds before its turn ends: waits, and starts once after two quiet minutes', async () => {
    await dueWhileWorking()
    expect(runs('mail')).toMatchObject([{ status: 'waiting', note: HELD_NOTE, dueAt: '2026-11-09T01:00:00.000Z', waitedFor: 's-work' }])
    done()
    await at('01:01:00')
    await at('01:02:30')
    expect(world.started).toEqual([])
    await at('01:02:40')
    expect(world.started).toHaveLength(1)
    expect(world.started[0].text).toContain('This run waited until session s-work, which worked on this task, was done')
    await at('01:10:00')
    expect(world.started).toHaveLength(1)
  })

  it('is not in the waiting line while it waits, and takes its place there with the time it was due', async () => {
    await dueWhileWorking()
    expect(runner.waiting()).toEqual([])
    done()
    world.room = false
    await at('01:05:00')
    expect(runner.waiting()).toMatchObject([{ since: Date.parse('2026-11-09T01:00:32Z') }])
  })

  it('does not start between two turns of a session the user talks with', async () => {
    await dueWhileWorking()
    done()
    await at('01:02:00')
    world.sessions[0].working = true
    await at('01:03:00')
    done()
    await at('01:04:30')
    expect(world.started).toEqual([])
    await at('01:05:00')
    expect(world.started).toHaveLength(1)
  })

  it('counts a turn that ended between two passes', async () => {
    await dueWhileWorking()
    done()
    const sessionsOf = world.deps().sessionsOf
    runner = new JobRunner(world.deps({ sessionsOf: (id) => sessionsOf(id).map((s) => ({ ...s, turnEndedAt: '2026-11-09T01:09:30.000Z' })) }))
    await at('01:05:00')
    await at('01:10:00')
    expect(world.started).toEqual([])
    await at('01:11:30')
    expect(world.started).toHaveLength(1)
  })

  it('times that come due meanwhile join it: one run, each cron with its latest time', async () => {
    await dueWhileWorking({ crons: ['0 * * * *', '30 2 * * *'], time_zone: 'UTC' })
    await at('02:00:10')
    await at('02:30:10')
    done()
    await at('02:31:00')
    expect(runs('mail')).toHaveLength(1)
    expect(runs('mail')[0].fired?.crons).toEqual([{ cron: '0 * * * *', dueAt: '2026-11-09T02:00:00.000Z' }, { cron: '30 2 * * *', dueAt: '2026-11-09T02:30:00.000Z' }])
  })

  it.each([['01:29:00', 1, 'started'], ['01:31:00', 0, 'skipped']])('quiet at %s with the next time at 02:00: %s start', async (time, starts, status) => {
    await dueWhileWorking()
    done()
    await at(time)
    expect(world.started).toHaveLength(starts)
    expect(statuses('mail')).toEqual([status])
    if (status === 'skipped') {
      expect(runs('mail')[0].note).toBe('left out: a session of the task worked until shortly before the next run (Mon 9 Nov 10:00)')
      expect(world.store.get('mail')).toMatchObject({ runCount: 0 })
    }
  })

  it.each([['01:07:00', 1], ['01:08:00', 0]])('every 15 minutes, quiet at %s: %s start', async (time, starts) => {
    await dueWhileWorking({ crons: ['*/15 * * * *'], time_zone: 'UTC' })
    done()
    await at(time)
    expect(world.started).toHaveLength(starts)
  })

  it('a restart while it waits: it survives, and the quiet time starts anew', async () => {
    await dueWhileWorking()
    done()
    world.now = Date.parse('2026-11-09T01:20:00Z')
    world.store = new JobStore(world.file)
    runner = new JobRunner(world.deps())
    runner.recover()
    await runner.tick()
    expect(world.started).toEqual([])
    await at('01:22:10')
    expect(world.started).toHaveLength(1)
  })

  it.each([['question'], ['go']])('the session ends with a %s: it gets the run, its question stays and is named', async (kind) => {
    await dueWhileWorking()
    done()
    world.wait('mail', 's-work', kind)
    const kept: unknown[] = []
    const deps = world.deps()
    runner = new JobRunner({ ...deps, deliver: async (id, text, opts) => { kept.push(opts); return deps.deliver(id, text) } })
    await at('01:03:00')
    await at('01:05:10')
    expect(world.started).toEqual([])
    expect(world.delivered).toEqual([{ sessionId: 's-work', text: expect.stringContaining('Your question to the user is still open: asks.') }])
    expect(kept).toEqual([{ keepAsk: true }])
  })

  it.each([['review'], ['stopped']])('the session ends with a %s: a new session starts', async (kind) => {
    await dueWhileWorking()
    done()
    world.wait('mail', 's-work', kind)
    await at('01:05:00')
    expect(world.delivered).toEqual([])
    expect(world.started).toHaveLength(1)
  })

  it('a wake-up due together: one run brings both, once', async () => {
    await dueWhileWorking({ ...HOURLY, at: '2026-11-09T01:00:00.000Z', why: 'Check the reply.' })
    expect(runs('mail')).toHaveLength(1)
    done()
    await at('01:05:00')
    expect(world.started).toHaveLength(1)
    expect(world.started[0].text).toContain('The wake-up\'s reason: Check the reply.')
    expect(world.scheduleOf('mail')).toEqual(HOURLY)
  })

  it('a wake-up that comes due while the run waits joins it', async () => {
    await dueWhileWorking({ ...HOURLY, at: '2026-11-09T01:10:00.000Z', why: 'Check the reply.' })
    await at('01:10:10')
    expect(runs('mail')).toMatchObject([{ fired: { wake: { why: 'Check the reply.' } } }])
  })

  it('a wake-up it carries still fires when the times are left out', async () => {
    await dueWhileWorking({ ...HOURLY, at: '2026-11-09T01:00:00.000Z', why: 'Check the reply.' })
    done()
    await at('01:45:00')
    expect(statuses('mail').sort()).toEqual(['skipped', 'started'])
    expect(world.started[0].text).toContain('The wake-up\'s reason: Check the reply.')
    expect(world.started[0].text).not.toContain('the repeating time')
  })

  it('a wake-up that waits with it is told after an hour, once', async () => {
    await dueWhileWorking({ crons: ['0 1 * * *'], time_zone: 'UTC', at: '2026-11-09T01:00:00.000Z', why: 'Check the reply.' })
    for (const time of ['02:01:00', '02:02:00']) await at(time)
    expect(world.alerts.filter((a) => a.includes('has waited an hour'))).toHaveLength(1)
  })

  it('a session that never ends: after six hours the time is missed and told, a later one goes on', async () => {
    await dueWhileWorking({ crons: ['0 1 * * *', '0 5 * * *'], time_zone: 'UTC' })
    await at('05:00:10')
    await at('07:01:00')
    expect(runs('mail').map((r) => [r.status, r.fired?.crons?.map((c) => c.cron)])).toEqual([['waiting', ['0 5 * * *']], ['missed', ['0 1 * * *']]])
    expect(world.alerts.filter((a) => a.startsWith('missed'))).toHaveLength(1)
    await at('11:01:00')
    expect(statuses('mail')).toEqual(['missed', 'missed'])
    expect(world.store.get('mail')).toMatchObject({ runCount: 0, failures: 0 })
  })

  it('never fails for waiting: no attempt and no window, however long within the six hours', async () => {
    await dueWhileWorking({ crons: ['0 1 * * *'], time_zone: 'UTC' })
    for (const time of ['02:30:00', '04:30:00', '06:30:00']) await at(time)
    expect(runs('mail')).toMatchObject([{ status: 'waiting', attempts: 0 }])
  })

  it('released without room, then a session works again: it waits for that one', async () => {
    await dueWhileWorking()
    done()
    world.room = false
    await at('01:05:00')
    expect(runs('mail')[0].note).toMatch(/^no room/)
    world.sessions[0].working = true
    await at('01:06:00')
    expect(runs('mail')[0].note).toBe(HELD_NOTE)
    expect(runner.waiting()).toEqual([])
  })

  it.each<[string, () => void, string]>([
    ['paused', () => world.setSchedule('mail', { ...HOURLY, paused: true }), 'its schedule was paused before it started'],
    ['its time removed', () => world.setSchedule('mail', { crons: ['0 9 * * *'], time_zone: 'UTC' }), 'its time was taken off the schedule before it started'],
    ['waiting for the OK', () => world.store.put({ ...world.store.get('mail')!, pendingApproval: true }), 'the task waits for the user\'s OK: its repeating times do not run until it is given'],
  ])('%s while it waits: it does not start, and the history says why', async (_what, change, note) => {
    await dueWhileWorking()
    change()
    done()
    await at('01:05:00')
    await at('01:10:00')
    expect(world.started).toEqual([])
    expect(runs('mail').map((r) => [r.status, r.note])).toEqual([['skipped', note]])
  })

  it('a task that cannot be read for a pass changes nothing: the quiet time still counts, and it never fails for it', async () => {
    await dueWhileWorking({ ...HOURLY, at: '2026-11-09T01:00:00.000Z', why: 'Check the reply.' })
    done()
    await at('01:01:00')
    runner = new JobRunner(world.deps({ task: async () => { throw new Error('the brain does not answer') } }))
    for (const time of ['01:20:00', '02:40:00', '03:50:00']) await at(time)
    expect(statuses('mail')).toEqual(['waiting'])
    expect(world.store.get('mail')).toMatchObject({ failures: 0, firedWake: null })
    expect(runs('mail')[0].heldSince).toBe('2026-11-09T01:00:32.000Z')
  })

  it('a time that is due but not read yet joins it before it starts', async () => {
    runner = new JobRunner(world.deps({ deriveEveryMs: 55_000 }))
    await dueWhileWorking()
    await at('01:58:00')
    done()
    await at('01:59:40')
    await at('02:00:10')
    expect(world.started).toEqual([])
    await at('02:00:40')
    expect(world.started).toHaveLength(1)
    expect(runs('mail')).toHaveLength(1)
    expect(runs('mail')[0].fired?.crons).toEqual([{ cron: '0 * * * *', dueAt: '2026-11-09T02:00:00.000Z' }])
  })

  it('a session that starts working while another member\'s runs are read is seen', async () => {
    world.spaces = [TEAM]
    world.task('mail', HOURLY, { space: 'team' })
    world.session('mail', 's-work', true)
    runner = new JobRunner(world.deps({ workingElsewhere: async () => { if (world.now >= Date.parse('2026-11-09T01:05:00Z')) world.sessions[0].working = true; return false } }))
    await firstSeenThen('2026-11-09T01:00:32Z')
    done()
    await at('01:05:00')
    expect(world.started).toEqual([])
  })

  it('a stop while another member\'s runs are read loses no time', async () => {
    world.spaces = [TEAM]
    world.task('mail', HOURLY, { space: 'team' })
    runner = new JobRunner(world.deps({ workingElsewhere: () => new Promise(() => {}) }))
    await runner.tick()
    world.now = Date.parse('2026-11-09T01:00:10Z')
    void runner.tick()
    await new Promise((resolve) => setTimeout(resolve, 20))
    world.store = new JobStore(world.file)
    runner = new JobRunner(world.deps())
    runner.recover()
    await at('01:00:40')
    expect(world.started).toHaveLength(1)
  })

  it('a reminder that cannot be written loses no time due with it', async () => {
    world.task('mail', { ...HOURLY, at: '2026-11-09T00:59:00.000Z', why: 'Call.', by: 'member' })
    runner = new JobRunner(world.deps({ remind: async () => { throw new Error('refused') } }))
    await firstSeenThen('2026-11-09T01:00:10Z')
    expect(world.started).toHaveLength(1)
    expect(world.scheduleOf('mail')).toMatchObject({ at: '2026-11-09T00:59:00.000Z' })
  })

  it('a wake-up and a time that come due in one pass both join it', async () => {
    await dueWhileWorking({ ...HOURLY, at: '2026-11-09T02:00:00.000Z', why: 'Check the reply.' })
    await at('02:00:10')
    expect(runs('mail')).toMatchObject([{ fired: { wake: { why: 'Check the reply.' }, crons: [{ dueAt: '2026-11-09T02:00:00.000Z' }] } }])
  })

  it('becomes another member\'s while it waits: it does not start here, the wake-up stays on the task', async () => {
    world.spaces = [TEAM]
    world.task('mail', { ...HOURLY, at: '2026-11-09T01:00:00.000Z', why: 'Check the reply.' }, { space: 'team' })
    world.session('mail', 's-work', true)
    await firstSeenThen('2026-11-09T01:00:32Z')
    done()
    const task = world.tasks.get('mail')!
    world.patch('mail', { properties: { ...task.properties, assignee_ids: ['other'] } })
    await at('01:05:00')
    expect(world.started).toEqual([])
    expect(runs('mail').map((r) => [r.status, r.note])).toEqual([['skipped', 'its task became another member\'s before it started']])
    expect(world.scheduleOf('mail')?.at).toBe('2026-11-09T01:00:00.000Z')
  })

  it('its session is busy once it is free to start: it waits on, joined by later times, and never fails', async () => {
    await dueWhileWorking()
    done()
    world.wait('mail', 's-work', 'question')
    world.deliveryOutcome = 'busy'
    for (const time of ['01:05:00', '01:20:00', '02:00:10', '02:10:00', '03:00:10', '03:20:00']) await at(time)
    expect(statuses('mail')).toEqual(['waiting'])
    expect(world.store.get('mail')).toMatchObject({ failures: 0 })
  })

  it('its task cannot be read before it was ever held, while a session works: it waits, and the wake-up is not used up', async () => {
    runner = new JobRunner(world.deps({ task: async () => { throw new Error('the brain does not answer') } }))
    await dueWhileWorking({ ...HOURLY, at: '2026-11-09T01:00:00.000Z', why: 'Check the reply.' })
    for (const time of ['01:30:00', '02:40:00']) await at(time)
    expect(runs('mail')).toMatchObject([{ status: 'waiting', note: HELD_NOTE }])
    expect(world.store.get('mail')).toMatchObject({ failures: 0, firedWake: null })
  })

  it('free to start but without room, and its task cannot be read: out of the line, and no failure', async () => {
    await dueWhileWorking()
    done()
    world.room = false
    await at('01:05:00')
    expect(runner.waiting()).toHaveLength(1)
    runner = new JobRunner(world.deps({ task: async () => { throw new Error('the brain does not answer') } }))
    for (const time of ['01:10:00', '02:30:00']) await at(time)
    expect(runner.waiting()).toEqual([])
    expect(statuses('mail')).toEqual(['waiting'])
  })

  it.each<[string, () => void, string[]]>([
    ['the kind of its space is not known', () => { world.spaces = [{ ...TEAM, shared: null }] }, ['waiting']],
    ['nobody is assigned and its members cannot be read', () => { world.members = null; unassign() }, ['waiting']],
    ['nobody is assigned and another member wrote it (its record goes with it)', () => unassign(), []],
  ])('%s while it waits: it does not start here', async (_what, change, left) => {
    world.spaces = [TEAM]
    world.task('mail', HOURLY, { space: 'team' })
    world.session('mail', 's-work', true)
    await firstSeenThen('2026-11-09T01:00:32Z')
    done()
    change()
    await at('01:05:00')
    await at('01:10:00')
    expect(world.started).toEqual([])
    expect(statuses('mail')).toEqual(left)
  })

  it('a wake-up alone whose session stays busy is not tried for ever', async () => {
    await dueWhileWorking({ ...HOURLY, at: '2026-11-09T01:00:00.000Z', why: 'Check the reply.', by_session: 's-work' })
    done()
    world.deliveryOutcome = 'busy'
    await at('01:45:00')
    expect(runs('mail').find((r) => r.status === 'waiting')?.note).toMatch(/^its session was busy/)
  })

  it('a channel message starts a session: the held run does not start beside it in the same pass', async () => {
    await dueWhileWorking()
    done()
    await at('01:10:00')
    const first = world.started.length
    expect(first).toBe(1)
    world.store.updateRun({ ...runs('mail')[0], status: 'waiting', heldSince: '2026-11-09T01:00:00.000Z', sessionId: null })
    await at('01:11:00')
    expect(world.started).toHaveLength(first)
  })

  it('a channel message answers the session that asks: it is no run that leaves the question open', async () => {
    world.task('mail', null)
    world.session('mail', 's-asks')
    world.wait('mail', 's-asks', 'question')
    world.store.put({ ...newRecord({ id: 'mail', spaceId: null }, '2026-11-01T00:00:00.000Z'), triggers: [{ type: 'mail', match: [] }] })
    const seen: unknown[] = []
    const deps = world.deps()
    runner = new JobRunner({ ...deps, deliver: async (id, text, opts) => { seen.push(opts, text.includes('still open')); return deps.deliver(id, text) } })
    await runner.wake(world.store.get('mail')!, 'mail', '1 new mail', 'k1')
    expect(seen).toEqual([undefined, false])
  })

  it('its task closed while it waits: it does not start, and nothing of it is left waiting', async () => {
    await dueWhileWorking()
    world.patch('mail', { status: 'resolved' })
    done()
    await at('01:05:00')
    await at('01:10:00')
    expect(world.started).toEqual([])
    expect(runs('mail')).toEqual([])
  })
})

describe('the four-line order', () => {
  it('a: a wake-up due while a session works is not skipped: it stays due, pass after pass without a row, and fires once when the session stops', async () => {
    world.task('once', { at: '2026-11-09T02:00:00.000Z', why: 'Check the reply.', by_session: 's-work' })
    world.session('once', 's-work', true)
    await firstSeenThen('2026-11-09T02:00:10Z')
    for (let pass = 0; pass < 3; pass++) {
      world.now += MIN
      await runner.tick()
    }
    expect(runs('once')).toEqual([])
    expect(world.scheduleOf('once')).toEqual({ at: '2026-11-09T02:00:00.000Z', why: 'Check the reply.', by_session: 's-work' })
    expect(world.store.get('once')).toMatchObject({ firedWake: null, runCount: 0 })
    expect(world.edits).toEqual([])
    // the session stops: the first pass after it gives the wake-up to the session that set it
    world.sessions[0].working = false
    world.states.set('s-work', 'idle')
    world.now += MIN
    await runner.tick()
    expect(world.delivered).toEqual([{ sessionId: 's-work', text: expect.stringContaining('The wake-up\'s reason: Check the reply.') }])
    expect(world.scheduleOf('once')).toBeNull()
    world.now += MIN
    await runner.tick()
    await runner.tick()
    expect(world.delivered).toHaveLength(1)
    expect(statuses('once')).toEqual(['started'])
  })

  it('a wake-up held back by a working session does not wait unseen: one log line in the first pass, one notice once it has waited an hour, and both forgotten when it fires', async () => {
    const logs: string[] = []
    runner = new JobRunner(world.deps({ log: (line) => logs.push(line) }))
    const held = () => logs.filter((line) => line.includes('its wake-up'))
    world.task('once', { at: '2026-11-09T02:00:00.000Z', why: 'Check the reply.', by_session: 's-work' })
    world.session('once', 's-work', true)
    await firstSeenThen('2026-11-09T02:05:00Z')
    expect(held()).toEqual(['[jobs] task once: its wake-up, due 5 min ago, is held back: a session of the task is working; it stays due'])
    // pass after pass: nothing more is said, and no row is written
    for (let pass = 0; pass < 5; pass++) {
      world.now += 10 * MIN
      await runner.tick()
    }
    expect(held()).toHaveLength(1)
    expect(world.alerts).toEqual([])
    // an hour after it was due: the user is told, once
    world.now = Date.parse('2026-11-09T03:01:00Z')
    await runner.tick()
    expect(world.alerts).toEqual(['question: Task once: Its wake-up has waited an hour because a session of the task is still working.'])
    world.now += 30 * MIN
    await runner.tick()
    await runner.tick()
    expect(world.alerts).toHaveLength(1)
    expect(held()).toHaveLength(1)
    expect(runs('once')).toEqual([])
    // the session stops: the wake-up fires, and what was said of it is forgotten
    world.sessions[0].working = false
    world.states.set('s-work', 'idle')
    world.now += MIN
    await runner.tick()
    expect(world.delivered).toHaveLength(1)
    // a later wake-up that is held back is said anew
    world.setSchedule('once', { at: '2026-11-09T06:00:00.000Z', why: 'Check again.' })
    world.sessions[0].working = true
    world.states.set('s-work', 'working')
    world.now = Date.parse('2026-11-09T06:02:00Z')
    await runner.tick()
    expect(held().at(-1)).toBe('[jobs] task once: its wake-up, due 2 min ago, is held back: a session of the task is working; it stays due')
    expect(held()).toHaveLength(2)
    // it leaves the task before the hour is over: nothing is told
    world.setSchedule('once', { crons: ['0 8 * * 1-5'], time_zone: ZONE })
    world.now += 2 * 60 * MIN
    await runner.tick()
    expect(world.alerts).toHaveLength(1)
  })

  it('a wake-up that waited for hours gets its hour to start from when its run was made, not from the time it was set for', async () => {
    world.task('once', { at: '2026-11-09T02:00:00.000Z', why: 'Check the reply.' })
    world.session('once', 's-work', true)
    await firstSeenThen('2026-11-09T02:00:10Z')
    // the session works for three hours, then stops; the machine has no room for a new session at that moment
    world.now = Date.parse('2026-11-09T05:00:10Z')
    world.sessions[0].working = false
    world.states.set('s-work', 'stopped')
    world.room = false
    await runner.tick()
    world.now += 2 * MIN
    await runner.tick()
    expect(runs('once').map((r) => [r.status, r.attempts])).toEqual([['waiting', 0]])
    expect(world.scheduleOf('once')?.at).toBe('2026-11-09T02:00:00.000Z')
    world.room = true
    world.now += 5 * MIN
    await runner.tick()
    expect(statuses('once')).toEqual(['started'])
    expect(world.started[0].text).toContain('The wake-up\'s reason: Check the reply.')
    expect(world.scheduleOf('once')).toBeNull()
  })

  it('a: a wake-up whose run finds a session working meanwhile is not used up: the run is taken back and the wake-up fires later', async () => {
    world.task('once', { at: '2026-11-09T02:00:00.000Z', why: 'Check the reply.' })
    world.session('once', 's-late')
    // the session starts a turn between the read that made the run and the attempt to start it
    let asked = 0
    runner = new JobRunner(world.deps({ sessionsOf: () => [{ sessionId: 's-late', working: ++asked === 2 }] }))
    await firstSeenThen('2026-11-09T02:00:10Z')
    expect(asked).toBe(2)
    expect(runs('once')).toEqual([])
    expect(world.store.get('once')).toMatchObject({ firedWake: null, runCount: 0 })
    expect(world.scheduleOf('once')?.at).toBe('2026-11-09T02:00:00.000Z')
    world.now += MIN
    await runner.tick()
    expect(world.started).toHaveLength(1)
    expect(world.started[0].text).toContain('The wake-up\'s reason: Check the reply.')
    expect(world.scheduleOf('once')).toBeNull()
  })

  it('a wake-up due while a run of the task waits for room joins that run: its text names the reason, and only then is the wake-up off the task', async () => {
    world.task('mixed', { ...HOURLY, at: '2026-11-09T01:02:00.000Z', why: 'IMPORTANT follow-up.', by_session: 's-gone' })
    world.room = false
    await firstSeenThen('2026-11-09T01:00:10Z')
    expect(statuses('mixed')).toEqual(['waiting'])
    world.now = Date.parse('2026-11-09T01:02:10Z')
    await runner.tick()
    // no skipped row, and the wake-up is still the task's
    expect(statuses('mixed')).toEqual(['waiting'])
    expect(runs('mixed')[0].fired).toEqual({ crons: [{ cron: '0 * * * *', dueAt: '2026-11-09T01:00:00.000Z' }], wake: { at: '2026-11-09T01:02:00.000Z', why: 'IMPORTANT follow-up.', by: null, bySession: 's-gone' }, timeZone: 'UTC' })
    expect(world.scheduleOf('mixed')?.at).toBe('2026-11-09T01:02:00.000Z')
    expect(world.store.get('mixed')?.firedWake).toBeNull()
    world.now += MIN
    await runner.tick()
    expect(statuses('mixed')).toEqual(['waiting'])
    expect(world.edits).toEqual([])
    world.room = true
    world.now += 10 * MIN
    await runner.tick()
    expect(world.started).toHaveLength(1)
    expect(world.started[0].text).toContain('What fired: the wake-up set for Mon 9 Nov 01:02 (UTC), 11 min late; the repeating time every hour at :00 (cron "0 * * * *", UTC), due Mon 9 Nov 01:00, 13 min late.')
    expect(world.started[0].text).toContain('The wake-up\'s reason: IMPORTANT follow-up.')
    expect(world.scheduleOf('mixed')).toEqual(HOURLY)
    world.statuses.set(world.started[0].sessionId, 'done')
    world.now += 10 * MIN
    await runner.tick()
    await runner.tick()
    expect(world.started).toHaveLength(1)
    expect(statuses('mixed')).toEqual(['finished'])
  })

  it('a wake-up joins a run by hand that waits for room, and its text says both', async () => {
    world.task('once', { at: '2026-11-09T02:00:00.000Z', why: 'Check the reply.' })
    await runner.tick()
    world.room = false
    world.now = Date.parse('2026-11-09T01:55:00Z')
    expect(await runner.runNow(MAIN, world.tasks.get('once')!)).toMatchObject({ trigger: 'manual' })
    await runner.tick()
    world.now = Date.parse('2026-11-09T02:00:10Z')
    await runner.tick()
    expect(statuses('once')).toEqual(['waiting'])
    world.room = true
    world.now += 5 * MIN
    await runner.tick()
    expect(world.started).toHaveLength(1)
    expect(world.started[0].text).toContain('What fired: the owner started it by hand (Run now); the wake-up set for Mon 9 Nov 10:00 (Asia/Makassar), 5 min late.')
    expect(world.started[0].text).toContain('The wake-up\'s reason: Check the reply.')
    expect(world.scheduleOf('once')).toBeNull()
  })

  it('a wake-up whose run fails is used up, as before: the failure is told, and it does not fire again', async () => {
    world.task('once', { at: '2026-11-09T02:00:00.000Z', why: 'Check the reply.' })
    world.startProblem = 'the task has no project to run in'
    await firstSeenThen('2026-11-09T02:00:10Z')
    expect(statuses('once')).toEqual(['failed'])
    expect(world.scheduleOf('once')).toBeNull()
    // the journal says the wake-up fired and why its run failed
    expect(world.edits.find((e) => e.taskId === 'once')?.text).toBe('Wake-up fired: its run failed (the worker could not start: the task has no project to run in).')
    world.startProblem = null
    world.now += MIN
    await runner.tick()
    expect(world.started).toEqual([])
  })

  it('a: a time waits while another member\'s session works on the task elsewhere', async () => {
    world.spaces = [TEAM]
    world.task('shared', WEEKDAYS_8, { space: 'team' })
    world.elsewhere.add('shared')
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(statuses('shared')).toEqual(['waiting'])
    world.elsewhere.delete('shared')
    world.now += 3 * MIN
    await runner.tick()
    expect(world.started).toHaveLength(1)
  })

  it('a: when it cannot be read whether another member works on the task, a time waits', async () => {
    world.spaces = [TEAM]
    world.task('shared', WEEKDAYS_8, { space: 'team' })
    runner = new JobRunner(world.deps({ workingElsewhere: async () => { throw new Error('no answer') } }))
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started).toEqual([])
    expect(statuses('shared')).toEqual(['waiting'])
  })

  it('skips a time while the task\'s previous run still waits to start, and says so', async () => {
    world.task('hourly', HOURLY)
    world.room = false
    await firstSeenThen('2026-11-09T01:00:10Z')
    expect(statuses('hourly')).toEqual(['waiting'])
    world.now = Date.parse('2026-11-09T01:59:50Z')
    await runner.tick()
    world.now = Date.parse('2026-11-09T02:00:05Z')
    await runner.tick()
    expect(runs('hourly').map((r) => [r.status, r.note])).toEqual([['waiting', expect.stringMatching(/^no room/)], ['skipped', 'the previous run had not started yet']])
  })

  it('b: a session that waits on its question continues and gets only the line; no new session', async () => {
    world.task('daily', WEEKDAYS_8)
    world.session('daily', 's-asks')
    world.wait('daily', 's-asks', 'question')
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started).toEqual([])
    expect(world.delivered).toEqual([{ sessionId: 's-asks', text: expect.stringMatching(/^\[From the cockpit, not from your user: run 1 for task "Task daily".*What fired: the repeating time on weekdays at 08:00/) }])
    expect(world.delivered[0].text).not.toContain('Do the work of daily.')
    expect(runs('daily')[0]).toMatchObject({ status: 'started', sessionId: 's-asks', newSession: false })
  })

  it('b: a session that waits for the go continues too; a review does not count: a new session starts', async () => {
    world.task('go', WEEKDAYS_8)
    world.session('go', 's-go')
    world.wait('go', 's-go', 'go')
    world.task('review', WEEKDAYS_8)
    world.session('review', 's-review')
    world.wait('review', 's-review', 'review')
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.delivered.map((d) => d.sessionId)).toEqual(['s-go'])
    expect(world.started.map((s) => s.task.id)).toEqual(['review'])
  })

  it('c: the session that set the wake-up continues, with the wake-up\'s reason', async () => {
    world.task('once', { at: '2026-11-09T02:00:00.000Z', why: 'Check whether the customer answered.', by_session: 's-set' })
    world.session('once', 's-set')
    world.session('once', 's-other')
    world.states.set('s-set', 'stopped')
    await firstSeenThen('2026-11-09T02:00:10Z')
    expect(world.started).toEqual([])
    expect(world.delivered).toHaveLength(1)
    expect(world.delivered[0].sessionId).toBe('s-set')
    expect(world.delivered[0].text.split('\n\n')).toEqual([expect.stringContaining('What fired: the wake-up set for Mon 9 Nov 10:00 (Asia/Makassar).'), 'The wake-up\'s reason: Check whether the customer answered.'])
  })

  it('c: a new session starts when the session that set the wake-up is gone', async () => {
    world.task('once', { at: '2026-11-09T02:00:00.000Z', why: 'Check the reply.', by_session: 's-gone' })
    world.session('once', 's-other')
    await firstSeenThen('2026-11-09T02:00:10Z')
    expect(world.delivered).toEqual([])
    expect(world.started).toHaveLength(1)
    expect(world.started[0].text).toContain('The wake-up\'s reason: Check the reply.')
  })

  it('c: a new session starts when that session cannot be woken after all', async () => {
    world.task('once', null)
    world.session('once', 's-set')
    for (const outcome of ['refused', 'unknown'] as const) {
      world.outcomes.set('s-set', outcome)
      world.setSchedule('once', { at: new Date(world.now + HOUR).toISOString(), by_session: 's-set' })
      await runner.tick()
      world.now += HOUR + 10_000
      await runner.tick()
      world.statuses.set(world.started.at(-1)!.sessionId, 'done')
    }
    expect(world.delivered.map((d) => d.sessionId)).toEqual(['s-set', 's-set'])
    expect(world.started).toHaveLength(2)
    expect(runs('once').map((r) => [r.attempts, r.newSession])).toEqual([[1, true], [1, true]])
  })

  it('b then d: a waiting session that takes no message is passed over, and a new session starts', async () => {
    world.task('daily', WEEKDAYS_8)
    world.session('daily', 's-asks')
    world.wait('daily', 's-asks', 'question')
    world.outcomes.set('s-asks', 'refused')
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.delivered).toHaveLength(1)
    expect(world.started).toHaveLength(1)
  })

  it('d: a repeating time starts a new session beside idle sessions of the task', async () => {
    world.task('daily', WEEKDAYS_8)
    world.session('daily', 's-idle')
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.delivered).toEqual([])
    expect(world.started).toHaveLength(1)
  })

  it('a firing that names the wake-up and a repeating time is one run, in the session that set the wake-up', async () => {
    world.task('both', { crons: ['0 8 * * 1-5'], at: '2026-11-09T23:59:00.000Z', why: 'Look again.', by_session: 's-set', time_zone: ZONE })
    world.session('both', 's-set')
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started).toEqual([])
    expect(world.delivered).toHaveLength(1)
    expect(world.delivered[0].text).toContain('the wake-up set for Tue 10 Nov 07:59 (Asia/Makassar); the repeating time on weekdays at 08:00')
    expect(runs('both')).toHaveLength(1)
  })

  it('a run that waited for room waits for the session when one of the task works by the time it can start', async () => {
    world.task('daily', WEEKDAYS_8)
    world.room = false
    await firstSeenThen('2026-11-10T00:00:30Z')
    world.room = true
    world.session('daily', 's-work', true)
    world.now += 2 * MIN
    await runner.tick()
    expect(runs('daily').map((r) => [r.status, r.number, r.note])).toEqual([['waiting', 1, HELD_NOTE]])
  })

  it('a wake-up that joins a run while its start is under way has fired only if the text the session got named it: unnamed, it stays on the task and fires on its own', async () => {
    world.task('mail', { at: '2026-11-09T00:30:00.000Z', why: 'Check the reply.' })
    world.store.put({ ...newRecord({ id: 'mail', spaceId: null }, '2026-11-01T00:00:00.000Z'), triggers: [{ type: 'mail', match: [] }], cursor: '2026-11-09T00:00:00.000Z' })
    world.now = Date.parse('2026-11-09T00:30:05Z')
    // The message's run is being started (its text is built) when a pass finds the wake-up due and joins it to that run.
    let joined = false
    runner = new JobRunner(world.deps({
      workingElsewhere: async () => {
        const run = runs('mail').find((r) => r.status === 'waiting')
        if (run && !joined) {
          joined = true
          world.store.updateRun({ ...run, fired: { ...run.fired, wake: { at: '2026-11-09T00:30:00.000Z', why: 'Check the reply.', by: null, bySession: null } } })
        }
        return false
      },
    }))
    expect(await runner.wake(world.store.get('mail')!, 'mail', '1 new message', 'key-1')).toBe('delivered')
    expect(joined).toBe(true)
    expect(world.started).toHaveLength(1)
    expect(world.started[0].text).not.toContain('wake-up')
    // not named, so not fired: still on the task, not remembered as fired, and off the run that did not bring it
    expect(world.scheduleOf('mail')?.at).toBe('2026-11-09T00:30:00.000Z')
    expect(world.store.get('mail')).toMatchObject({ firedWake: null })
    expect(runs('mail')[0].fired?.wake).toBeUndefined()
    // the next pass gives it to a session, with its reason
    world.states.set(world.started[0].sessionId, 'idle')
    world.statuses.set(world.started[0].sessionId, 'done')
    world.now += 2 * MIN
    await runner.tick()
    await runner.tick()
    const texts = [...world.started.slice(1).map((s) => s.text), ...world.delivered.map((d) => d.text)]
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('The wake-up\'s reason: Check the reply.')
    expect(world.scheduleOf('mail')).toBeNull()
  })
})

describe('the wake-up fires once', () => {
  it('remembers the wake-up it fired and clears it on the task; the repeating times stay', async () => {
    world.task('mixed', { crons: ['0 8 * * 1-5'], at: '2026-11-09T02:00:00.000Z', why: 'Check.', by_session: 's1', time_zone: ZONE })
    await firstSeenThen('2026-11-09T02:00:10Z')
    expect(world.started).toHaveLength(1)
    expect(world.scheduleOf('mixed')).toEqual({ crons: ['0 8 * * 1-5'], time_zone: ZONE })
    expect(world.edits).toHaveLength(1)
    // the next read finds it off the task: the record forgets it
    world.now += MIN
    await runner.tick()
    expect(world.store.get('mixed')?.firedWake).toBeNull()
    expect(world.started).toHaveLength(1)
  })

  it('does not fire it again when clearing it on the task failed, and clears it at the next read', async () => {
    world.task('once', { at: '2026-11-09T02:00:00.000Z' })
    world.editFails = true
    await firstSeenThen('2026-11-09T02:00:10Z')
    expect(world.started).toHaveLength(1)
    expect(world.scheduleOf('once')).toEqual({ at: '2026-11-09T02:00:00.000Z' })
    expect(world.store.get('once')?.firedWake).toBe('2026-11-09T02:00:00.000Z')
    world.now += MIN
    await runner.tick()
    expect(world.started).toHaveLength(1)
    world.editFails = false
    world.now += MIN
    await runner.tick()
    expect(world.scheduleOf('once')).toBeNull()
    expect(world.started).toHaveLength(1)
  })

  it('leaves a new wake-up the task got meanwhile alone, and fires that one at its time', async () => {
    world.task('once', { at: '2026-11-09T02:00:00.000Z' })
    // the brain write that clears the fired wake-up arrives after the session has set its next one
    runner = new JobRunner(world.deps({
      editSchedule: async (_space, taskId, edit) => {
        world.setSchedule(taskId, { at: '2026-11-09T04:00:00.000Z', why: 'Look again.' })
        world.setSchedule(taskId, edit(world.scheduleOf(taskId), world.tasks.get(taskId) as never))
      },
    }))
    await firstSeenThen('2026-11-09T02:00:10Z')
    expect(world.scheduleOf('once')).toEqual({ at: '2026-11-09T04:00:00.000Z', why: 'Look again.' })
    world.statuses.set(world.started[0].sessionId, 'done')
    world.now = Date.parse('2026-11-09T04:00:10Z')
    await runner.tick()
    expect(world.started).toHaveLength(2)
    expect(world.started[1].text).toContain('The wake-up\'s reason: Look again.')
  })
})

describe('keeping the records in step with their tasks', () => {
  const mail: Job['triggers'] = [{ type: 'mail', match: [{ kind: 'domain', domain: 'customer.example' }] }]

  it('a record made while a pass was under way is left alone: that pass read the tasks before the schedule was written', async () => {
    world.task('fresh', null)
    const read = world.deps().openTasks
    let raced = false
    runner = new JobRunner(world.deps({
      openTasks: async (space) => {
        const tasks = await read(space)
        if (!raced) {
          raced = true
          // the schedule tool, after this pass read the tasks: the schedule onto the task, then the record with its settings
          world.setSchedule('fresh', HOURLY)
          world.store.put({ ...newRecord({ id: 'fresh', spaceId: null }, new Date(world.now).toISOString(), 's-maker'), notify: 'always', projectId: 'bp-ops' })
        }
        return tasks
      },
    }))
    await runner.tick()
    expect(world.store.get('fresh')).toMatchObject({ notify: 'always', projectId: 'bp-ops', createdBy: 's-maker', cursor: null })
    // the next read sees the schedule: it is first seen now, with every setting it was given
    world.now += MIN
    await runner.tick()
    expect(world.store.get('fresh')).toMatchObject({ notify: 'always', projectId: 'bp-ops', createdBy: 's-maker', cursor: '2026-11-09T00:01:00.000Z' })
  })

  it('a task the jobs migration wrote after the pass read its list is not derived from that list: nothing fires, and the next pass fires from the moved schedule', async () => {
    // the old mirror's schedule, as the list has it: a past wake-up of a one-time job that ran long ago
    world.task('routine', { at: '2026-11-08T23:00:00.000Z', why: 'An old check.' })
    world.unmoved.add('routine')
    const read = world.deps().openTasks
    let raced = false
    runner = new JobRunner(world.deps({
      openTasks: async (space) => {
        const tasks = await read(space)
        if (!raced) {
          raced = true
          // the migration, after this pass read the tasks: the task's schedule from its jobs, then its record (made
          // at the time of the plan, before this read), and its jobs leave the version 1 data
          world.setSchedule('routine', WEEKDAYS_8)
          world.store.put({ ...newRecord({ id: 'routine', spaceId: null }, '2026-11-08T23:59:00.000Z'), cursor: '2026-11-09T00:00:00.000Z' })
          world.unmoved.delete('routine')
        }
        return tasks
      },
    }))
    await runner.tick()
    expect(world.started).toEqual([])
    expect(runs('routine')).toEqual([])
    expect(world.edits).toEqual([])
    expect(world.store.get('routine')).toMatchObject({ cursor: '2026-11-09T00:00:00.000Z', firedWake: null })
    world.now = Date.parse('2026-11-10T00:00:30Z')
    await runner.tick()
    expect(world.started).toHaveLength(1)
    expect(runs('routine')).toMatchObject([{ number: 1, fired: { crons: [{ cron: '0 8 * * 1-5', dueAt: '2026-11-10T00:00:00.000Z' }], timeZone: ZONE } }])
    expect(runs('routine')[0].fired).not.toHaveProperty('wake')
  })

  it('a task whose record changed after the pass read its list is not derived from that list in that pass', async () => {
    world.task('checked', { ...HOURLY, at: '2026-11-08T23:00:00.000Z', why: 'Check the reply.' })
    world.store.put({ ...newRecord({ id: 'checked', spaceId: null }, '2026-11-01T00:00:00.000Z'), cursor: '2026-11-08T23:59:00.000Z' })
    const read = world.deps().openTasks
    let raced = false
    runner = new JobRunner(world.deps({
      openTasks: async (space) => {
        const tasks = await read(space)
        if (!raced) {
          raced = true
          // a turn ended without a time, after this read: the wake-up off the task, then the record
          world.now += 1000
          world.setSchedule('checked', HOURLY)
          world.store.put({ ...world.store.get('checked')!, updatedAt: new Date(world.now).toISOString() })
        }
        return tasks
      },
    }))
    await runner.tick()
    expect(world.started).toEqual([])
    expect(runs('checked')).toEqual([])
    world.now = Date.parse('2026-11-09T01:00:30Z')
    await runner.tick()
    expect(world.started).toHaveLength(1)
    expect(runs('checked')[0].fired).not.toHaveProperty('wake')
  })

  it('a record without anything that keeps it goes once it has not changed for the grace, not before', async () => {
    world.task('plain', null)
    world.store.put({ ...newRecord({ id: 'plain', spaceId: null }, new Date(world.now).toISOString()), notify: 'always' })
    await runner.tick()
    world.now += RECORD_GRACE_MS - 1
    await runner.tick()
    expect(world.store.get('plain')).toMatchObject({ notify: 'always', updatedAt: '2026-11-09T00:00:00.000Z' })
    world.now += 1
    await runner.tick()
    expect(world.store.get('plain')).toBeUndefined()
  })

  it('removes a record when its task has no schedule, no channel trigger and no open run', async () => {
    world.task('once', { at: '2026-11-09T02:00:00.000Z' })
    await firstSeenThen('2026-11-09T02:00:10Z')
    const sessionId = world.started[0].sessionId
    world.states.set(sessionId, 'working')
    // the wake-up is off the task, but its run is open: the record stays
    world.now += MIN
    await runner.tick()
    expect(world.store.get('once')).toBeDefined()
    world.statuses.set(sessionId, 'done')
    world.now += RECORD_GRACE_MS
    await runner.tick()
    expect(world.store.get('once')).toBeUndefined()
    expect(runs('once')).toEqual([])
    // the task was among the open ones listed: it was read on its own only to start its run
    expect(world.taskReads).toEqual(['once'])
  })

  it('keeps the record of a task that only a channel wakes, and forgets where its schedule stood', async () => {
    world.task('mail', WEEKDAYS_8)
    await runner.tick()
    world.store.put({ ...world.store.get('mail')!, triggers: mail, firedWake: '2026-11-01T00:00:00.000Z' })
    world.setSchedule('mail', null)
    world.now += RECORD_GRACE_MS
    await runner.tick()
    expect(world.store.get('mail')).toMatchObject({ triggers: mail, cursor: null, firedWake: null })
    // a schedule set later counts from then
    world.setSchedule('mail', WEEKDAYS_8)
    world.now = Date.parse('2026-11-12T03:00:00Z')
    await runner.tick()
    expect(world.store.get('mail')?.cursor).toBe('2026-11-12T03:00:00.000Z')
    expect(runs('mail')).toEqual([])
  })

  it('keeps a limited record while its task is open, so a schedule set later starts no freer session', async () => {
    world.task('plain', null)
    world.store.put({ ...newRecord({ id: 'plain', spaceId: null }, '2026-11-01T00:00:00.000Z'), limited: true })
    await runner.tick()
    expect(world.store.get('plain')?.limited).toBe(true)
  })

  it('a closed task stops listening: its channel no longer wakes it, lent tools go back, and the record goes', async () => {
    world.task('mail', null)
    world.store.put({ ...newRecord({ id: 'mail', spaceId: null }, '2026-11-01T00:00:00.000Z'), triggers: mail, pendingApproval: true, grants: [{ tool: 'chrome', until: '2026-11-10T00:00:00.000Z', reason: null }] })
    await runner.tick()
    expect(world.store.get('mail')?.triggers).toEqual(mail)
    // closed some other way than End schedule: Close task or Close as done, Close, or the agent itself
    world.patch('mail', { status: 'resolved' })
    world.now += MIN
    await runner.tick()
    expect(world.store.get('mail')).toBeUndefined()
    expect(world.ended).toEqual(['mail:chrome'])
    // the task's status was read once to tell closed from "not listed"
    expect(world.taskReads).toEqual(['mail'])
  })

  it('keeps a closed task\'s record while a session still has a run of it, without its channel; then it goes', async () => {
    world.task('mail', null)
    world.store.put({ ...newRecord({ id: 'mail', spaceId: null }, '2026-11-01T00:00:00.000Z'), triggers: mail, runCount: 2 })
    const run = (id: string, status: JobRun['status'], sessionId: string | null): JobRun => ({
      id, jobId: 'mail', trigger: 'mail', number: id === 'r1' ? 1 : 2, dueAt: '2026-11-09T00:00:00.000Z', createdAt: '2026-11-09T00:00:00.000Z', status, attempts: 1,
      nextAttemptAt: null, sessionId, startedAt: sessionId ? '2026-11-09T00:00:00.000Z' : null, finishedAt: null, outcome: null, note: null,
    })
    world.store.addRun(run('r1', 'started', 's-run'))
    world.store.addRun(run('r2', 'waiting', null))
    world.states.set('s-run', 'working')
    world.patch('mail', { status: 'invalidated' })
    await runner.tick()
    expect(world.store.get('mail')).toMatchObject({ triggers: [] })
    expect(runs('mail').map((r) => [r.status, r.note])).toEqual([['started', null], ['skipped', 'its task was closed before it started']])
    world.statuses.set('s-run', 'done')
    world.now += MIN
    await runner.tick()
    expect(world.store.get('mail')).toBeUndefined()
  })

  it('removes the record of a task that is gone from the brain', async () => {
    world.store.put({ ...newRecord({ id: 'gone', spaceId: null }, '2026-11-01T00:00:00.000Z'), triggers: mail })
    await runner.tick()
    expect(world.store.get('gone')).toBeUndefined()
  })

  it('still fires a scheduled task the list did not reach, as long as it has a record', async () => {
    world.task('first', null)
    world.task('daily', WEEKDAYS_8)
    await runner.tick()
    world.listLimit = 1
    world.now = Date.parse('2026-11-10T00:00:30Z')
    await runner.tick()
    expect(world.started.map((s) => s.task.id)).toEqual(['daily'])
  })

  it('lifts the pause the cockpit set after failures once the schedule runs again, whoever resumed it', async () => {
    world.task('hourly', { ...HOURLY, paused: true })
    world.store.put({ ...newRecord({ id: 'hourly', spaceId: null }, '2026-11-01T00:00:00.000Z'), pausedReason: '3 failed runs in a row', failures: 3 })
    await runner.tick()
    expect(world.store.get('hourly')).toMatchObject({ pausedReason: '3 failed runs in a row', failures: 3 })
    world.setSchedule('hourly', HOURLY)
    world.now += MIN
    await runner.tick()
    expect(world.store.get('hourly')).toMatchObject({ pausedReason: null, failures: 0, cursor: '2026-11-09T00:01:00.000Z' })
  })
})

describe('carrying a run out', () => {
  it('waiting for room never fails a run: no attempt is counted, nothing is told, and it starts at the first pass with room', async () => {
    world.task('once', { at: '2026-11-09T01:00:00.000Z' })
    world.room = false
    await firstSeenThen('2026-11-09T01:00:00Z')
    for (let hour = 0; hour < 24; hour += 1) {
      world.now += HOUR
      await runner.tick()
    }
    expect(runs('once')).toMatchObject([{ status: 'waiting', attempts: 0, nextAttemptAt: null, note: expect.stringMatching(/^no room/) }])
    expect(world.alerts).toEqual([])
    expect(world.flagged).toEqual([])
    expect(world.store.get('once')?.failures).toBe(0)
    world.room = true
    world.now += 30_000
    await runner.tick()
    expect(runs('once')[0].status).toBe('started')
  })

  it('a run an older version put on a long pause for lack of room is tried at the next pass', async () => {
    world.task('once', { at: '2026-11-09T01:00:00.000Z' })
    world.room = false
    await firstSeenThen('2026-11-09T01:00:00Z')
    world.store.updateRun({ ...runs('once')[0], attempts: 6, nextAttemptAt: new Date(world.now + 30 * MIN).toISOString() })
    world.room = true
    world.now += 30_000
    await runner.tick()
    expect(runs('once')[0].status).toBe('started')
  })

  it('a repeating time that found no room within six hours is missed, not failed', async () => {
    world.task('daily', WEEKDAYS_8)
    world.room = false
    await firstSeenThen('2026-11-10T00:00:30Z')
    world.now += 6 * HOUR - MIN
    await runner.tick()
    expect(runs('daily').map((r) => r.status)).toEqual(['waiting'])
    world.now += 2 * MIN
    await runner.tick()
    expect(runs('daily').map((r) => [r.status, r.note])).toEqual([['missed', 'found no room within 6 h']])
    expect(world.store.get('daily')).toMatchObject({ failures: 0, pausedReason: null })
  })

  it('a run by hand keeps waiting past six hours', async () => {
    const task = world.task('hand', null)
    world.room = false
    await runner.runNow(MAIN, task)
    await runner.tick()
    world.now += 10 * HOUR
    await runner.tick()
    expect(runs('hand').map((r) => r.status)).toEqual(['waiting'])
  })

  it('the run that waited longest is asked about first', async () => {
    world.task('second', { at: '2026-11-09T01:05:00.000Z' })
    world.task('first', { at: '2026-11-09T01:00:00.000Z' })
    world.room = false
    await firstSeenThen('2026-11-09T01:00:10Z')
    world.now = Date.parse('2026-11-09T01:05:30Z')
    await runner.tick()
    // whichever the store lists last is the one that waited longest
    const [listedFirst, listedLast] = world.store.allRuns()
    world.store.updateRun({ ...listedFirst, dueAt: '2026-11-09T01:05:00.000Z', createdAt: '2026-11-09T01:05:00.000Z' })
    world.store.updateRun({ ...listedLast, dueAt: '2026-11-09T01:00:00.000Z', createdAt: '2026-11-09T01:00:00.000Z' })
    const asked: string[] = []
    await new JobRunner(world.deps({ place: (run) => { asked.push(run.key); return asked.length === 1 ? { done: () => {} } : null } })).tick()
    expect(asked).toEqual([listedLast.id, listedFirst.id])
    expect(world.started.map((s) => s.task.id)).toEqual([listedLast.jobId])
  })

  it('a wait for room uses up no retry after a restart', async () => {
    world.task('once', { at: '2026-11-09T01:00:00.000Z' })
    world.room = false
    await firstSeenThen('2026-11-09T01:00:00Z')
    for (let i = 0; i < 5; i += 1) {
      world.now += 30_000
      await runner.tick()
    }
    const run = runs('once')[0]
    world.store.updateRun({ ...run, status: 'starting', attempts: run.attempts + 1, sessionId: null })
    runner.recover()
    expect(runs('once')[0].status).toBe('waiting')
  })

  it('a busy session for an hour still fails the run, and a wait for room before it does not count', async () => {
    world.task('once', { at: '2026-11-09T01:00:00.000Z' })
    world.room = false
    await firstSeenThen('2026-11-09T01:00:00Z')
    world.now += 3 * HOUR
    await runner.tick()
    world.unreadable.add(null)
    world.now += 30_000
    await runner.tick()
    expect(runs('once')[0]).toMatchObject({ status: 'waiting', note: expect.stringMatching(/could not be read/) })
    world.now += 61 * MIN
    await runner.tick()
    expect(runs('once')[0]).toMatchObject({ status: 'failed', note: expect.stringMatching(/could not start within 1 h/) })
  })

  describe('a run that waited for room', () => {
    const waitAt = async (schedule: ScheduleFields, at = '2026-11-10T00:00:30Z') => {
      world.task('t', schedule)
      world.room = false
      await firstSeenThen(at)
      expect(runs('t').map((r) => r.status)).toEqual(['waiting'])
    }
    const open = async () => {
      world.room = true
      world.now += 30_000
      await runner.tick()
    }

    it('gives its number back when its time is missed', async () => {
      await waitAt(WEEKDAYS_8)
      expect(world.store.get('t')?.runCount).toBe(1)
      world.now += 6 * HOUR + MIN
      await runner.tick()
      expect(world.store.get('t')?.runCount).toBe(0)
    })

    it('that carries a wake-up too goes on for the wake-up alone once its time is missed', async () => {
      await waitAt({ ...WEEKDAYS_8, at: '2026-11-10T00:00:00.000Z', why: 'Check the reply.' })
      world.now += 6 * HOUR + MIN
      await runner.tick()
      expect(runs('t').map((r) => r.status).sort()).toEqual(['missed', 'waiting'])
      await open()
      expect(world.started[0].text).toContain('Check the reply.')
      expect(world.started[0].text).not.toContain('0 8 * * 1-5')
    })

    it('busy, then no room, then busy again: the hour starts anew', async () => {
      await waitAt({ at: '2026-11-10T00:00:00.000Z' })
      const blip = async () => {
        world.unreadable.add(null)
        world.now += 30_000
        await runner.tick()
        world.unreadable.clear()
      }
      await blip()
      world.now += 2 * MIN
      await runner.tick()
      expect(runs('t')[0]).toMatchObject({ attempts: 0, nextAttemptAt: null })
      world.now += 2 * HOUR
      await blip()
      expect(runs('t')[0].status).toBe('waiting')
    })

    it('an obstacle seen once does not fail it when the next look, hours later, finds none', async () => {
      await waitAt({ at: '2026-11-10T00:00:00.000Z' })
      world.unreadable.add(null)
      world.now += 30_000
      await runner.tick()
      world.unreadable.clear()
      world.now += 2 * HOUR
      await open()
      expect(runs('t')[0].status).toBe('started')
    })

    it('does not start for a wake-up taken off the task, nor for one that was moved', async () => {
      await waitAt({ at: '2026-11-10T00:00:00.000Z', why: 'Old reason.' })
      world.setSchedule('t', { at: '2026-11-13T00:00:00.000Z', why: 'New reason.' })
      await open()
      expect(world.started).toEqual([])
      expect(runs('t')).toEqual([])
      expect(world.scheduleOf('t')?.at).toBe('2026-11-13T00:00:00.000Z')
    })

    it('does not start once its schedule is paused: the repeating time is skipped, the wake-up stays due', async () => {
      await waitAt({ ...WEEKDAYS_8, at: '2026-11-10T00:00:00.000Z' })
      world.setSchedule('t', { ...world.scheduleOf('t')!, paused: true })
      await open()
      expect(world.started).toEqual([])
      expect(runs('t').map((r) => [r.status, r.note])).toEqual([['skipped', 'its schedule was paused before it started']])
      expect(world.scheduleOf('t')?.at).toBe('2026-11-10T00:00:00.000Z')
    })

    it('that is ended while the pass reads its task stays ended', async () => {
      await waitAt({ at: '2026-11-10T00:00:00.000Z' })
      const deps = world.deps({ place: () => ({ done: () => {} }) })
      const read = deps.task
      deps.task = async (space, id) => {
        const task = await read(space, id)
        world.store.updateRun({ ...runs('t')[0], status: 'skipped' })
        return task
      }
      world.now += 30_000
      await new JobRunner(deps).tick()
      expect(runs('t').map((r) => r.status)).toEqual(['skipped'])
      expect(world.started).toEqual([])
    })

    it('that is ended while the pass carries out another one is not recorded as missed', async () => {
      world.task('a', WEEKDAYS_8)
      world.task('b', WEEKDAYS_8)
      world.room = false
      await firstSeenThen('2026-11-10T00:00:30Z')
      const waiting = world.store.allRuns()
      expect(waiting).toHaveLength(2)
      world.now += 6 * HOUR + MIN
      const [kept, ended] = waiting
      // the first one's time is not late yet, so its task is read; meanwhile the second one is ended
      world.store.updateRun({ ...kept, fired: { crons: [{ ...kept.fired!.crons![0], dueAt: new Date(world.now).toISOString() }] }, dueAt: '2026-11-09T00:00:00.000Z', createdAt: '2026-11-09T00:00:00.000Z' })
      const deps = world.deps()
      const read = deps.task
      deps.task = async (space, id) => {
        world.store.updateRun({ ...ended, status: 'skipped' })
        world.store.put({ ...world.store.get(ended.jobId)!, pendingApproval: true })
        return read(space, id)
      }
      await new JobRunner(deps).tick()
      expect(runs(ended.jobId).map((r) => [r.id, r.status])).toEqual([[ended.id, 'skipped']])
    })

    it('that is ended and paused while its task is read keeps its place in the history', async () => {
      await waitAt(WEEKDAYS_8)
      const [run] = runs('t')
      const deps = world.deps()
      const read = deps.task
      deps.task = async (space, id) => {
        world.store.updateRun({ ...run, status: 'skipped', note: 'its schedule was ended before it started' })
        world.setSchedule('t', { ...world.scheduleOf('t')!, paused: true })
        return read(space, id)
      }
      world.now += 30_000
      await new JobRunner(deps).tick()
      expect(runs('t').map((r) => [r.id, r.note])).toEqual([[run.id, 'its schedule was ended before it started']])
    })

    it('that is ended while the task\'s sessions are read does not start', async () => {
      await waitAt({ at: '2026-11-10T00:00:00.000Z' })
      const [run] = runs('t')
      world.now += 30_000
      await new JobRunner(world.deps({
        place: () => ({ done: () => {} }),
        workingElsewhere: async () => {
          world.store.updateRun({ ...run, status: 'skipped' })
          return false
        },
      })).tick()
      expect(world.started).toEqual([])
      expect(runs('t').map((r) => r.status)).toEqual(['skipped'])
    })

    it('an hour of obstacle is counted over several looks', async () => {
      await waitAt({ at: '2026-11-10T00:00:00.000Z' })
      world.unreadable.add(null)
      const seen: string[] = []
      for (let i = 0; i < 3; i += 1) {
        world.now += 40 * MIN
        await runner.tick()
        seen.push(runs('t')[0].status)
      }
      expect(seen).toEqual(['waiting', 'waiting', 'failed'])
    })

    it('an obstacle from before a restart does not count after it', async () => {
      await waitAt({ at: '2026-11-10T00:00:00.000Z' })
      world.store.updateRun({ ...runs('t')[0], status: 'starting', attempts: 1, blockedSince: new Date(world.now).toISOString() })
      world.now += 2 * HOUR
      runner.recover()
      world.unreadable.add(null)
      await runner.tick()
      expect(runs('t')[0].status).toBe('waiting')
    })

    it('a pass does not take up a channel run its wake is still starting', async () => {
      world.task('t', HOURLY)
      await runner.tick()
      const record = world.store.get('t')!
      const deps = world.deps()
      const facts = deps.workingElsewhere
      let release = () => {}
      const held = new Promise<void>((resolve) => { release = resolve })
      let calls = 0
      deps.workingElsewhere = async (...args) => { if (calls++ === 0) await held; return facts!(...args) }
      const both = new JobRunner(deps)
      const wake = both.wake(record, 'mail', '1 new mail', 'key-1')
      await both.tick()
      release()
      expect(await wake).toBe('delivered')
      expect(world.started).toHaveLength(1)
    })
  })

  it('needs no room to give a running session a message', async () => {
    world.task('daily', WEEKDAYS_8)
    world.session('daily', 's-asks')
    world.wait('daily', 's-asks', 'question')
    world.room = false
    world.deliveryOutcome = 'delivered'
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(statuses('daily')).toEqual(['started'])
  })

  it('retries while the session it goes to is busy', async () => {
    world.task('once', { at: '2026-11-09T01:00:00.000Z', by_session: 's-set' })
    world.session('once', 's-set')
    world.deliveryOutcome = 'busy'
    await firstSeenThen('2026-11-09T01:00:10Z')
    expect(runs('once')[0]).toMatchObject({ status: 'waiting', attempts: 1, note: expect.stringMatching(/its session was busy/) })
    world.deliveryOutcome = 'delivered'
    world.now += 2 * MIN
    await runner.tick()
    expect(world.delivered.map((d) => d.sessionId)).toEqual(['s-set', 's-set'])
    expect(statuses('once')).toEqual(['started'])
  })

  it('records the session\'s status as the run\'s outcome, and tells when someone is needed', async () => {
    world.task('daily', { crons: ['0 9 * * *'], time_zone: ZONE })
    await firstSeenThen('2026-11-09T01:00:10Z')
    const sessionId = world.started[0].sessionId
    world.states.set(sessionId, 'working')
    world.now += 5 * MIN
    await runner.tick()
    expect(statuses('daily')).toEqual(['started'])
    world.statuses.set(sessionId, 'review')
    world.states.set(sessionId, 'idle')
    await runner.tick()
    expect(runs('daily')[0]).toMatchObject({ status: 'finished', outcome: 'review' })
    expect(world.alerts).toEqual(['review: Task daily: Run 1: Brief written'])
    // Its own session shows the review itself: nothing stands in for it.
    expect(world.flagged).toEqual([])
  })

  it('finishes a run whose session stopped working without a word, quietly when nobody is needed', async () => {
    world.task('daily', WEEKDAYS_8)
    await firstSeenThen('2026-11-10T00:00:30Z')
    world.states.set(world.started[0].sessionId, 'stopped')
    world.now += MIN
    await runner.tick()
    expect(statuses('daily')).toEqual(['started'])
    world.now += MIN
    await runner.tick()
    expect(runs('daily')[0]).toMatchObject({ status: 'finished', outcome: null, finishedAt: '2026-11-10T00:02:30.000Z' })
    expect(world.alerts).toEqual([])
  })

  it('hears of every run when the record says always, and of none when it says never', async () => {
    world.task('loud', WEEKDAYS_8)
    world.task('quiet', WEEKDAYS_8)
    await runner.tick()
    world.store.put({ ...world.store.get('loud')!, notify: 'always' })
    world.store.put({ ...world.store.get('quiet')!, notify: 'never' })
    world.now = Date.parse('2026-11-10T00:00:30Z')
    await runner.tick()
    for (const start of world.started) world.statuses.set(start.sessionId, start.task.id === 'loud' ? 'done' : 'question')
    await runner.tick()
    expect(world.alerts).toEqual(['done: Task loud: Run 1: done'])
  })

  it('fails a run whose session cannot be started, with the reason', async () => {
    world.task('daily', WEEKDAYS_8)
    world.startProblem = 'the task has no project to run in'
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(runs('daily')[0]).toMatchObject({ status: 'failed', note: 'the worker could not start: the task has no project to run in' })
  })

  it('pauses the task\'s schedule after three failures in a row, keeps why on the record, and says so', async () => {
    world.task('hourly', HOURLY)
    world.startProblem = 'no project'
    await runner.tick()
    for (let hour = 1; hour <= 3; hour++) {
      world.now = Date.parse('2026-11-09T00:00:10Z') + hour * HOUR
      await runner.tick()
    }
    expect(world.scheduleOf('hourly')).toEqual({ ...HOURLY, paused: true })
    expect(world.edits.at(-1)).toMatchObject({ taskId: 'hourly', text: expect.stringMatching(/^The cockpit paused its schedule after 3 failed runs in a row; last: run 3 failed/) })
    expect(world.store.get('hourly')).toMatchObject({ failures: 3, pausedReason: expect.stringMatching(/^3 failed runs in a row/) })
    expect(world.alerts.at(-1)).toMatch(/^paused: Task hourly: Paused itself after 3 failed runs in a row.*Resume it on the task once fixed\.$/)
    expect(world.flagged.at(-1)).toMatch(/^The schedule of "Task hourly" paused itself after 3 failed runs/)
    expect(runner.held(world.store.get('hourly')!)).toBe(true)
    world.now += HOUR
    await runner.tick()
    expect(runs('hourly')).toHaveLength(3)
    // the owner resumes it on the task: it runs again from now
    world.setSchedule('hourly', HOURLY)
    runner.resumed('hourly')
    expect(world.store.get('hourly')).toMatchObject({ failures: 0, pausedReason: null, cursor: null })
    world.startProblem = null
    await runner.tick()
    world.now += HOUR
    await runner.tick()
    expect(statuses('hourly').at(-1)).toBe('started')
  })

  it('keeps no pause reason while the pause is not on the task: the write is tried again at the next failure', async () => {
    world.task('hourly', HOURLY)
    world.startProblem = 'no project'
    world.editFails = true
    await runner.tick()
    for (let hour = 1; hour <= 3; hour++) {
      world.now = Date.parse('2026-11-09T00:00:10Z') + hour * HOUR
      await runner.tick()
    }
    expect(world.store.get('hourly')).toMatchObject({ failures: 3, pausedReason: null })
    world.editFails = false
    world.now += HOUR
    await runner.tick()
    expect(world.scheduleOf('hourly')?.paused).toBe(true)
    expect(world.store.get('hourly')?.pausedReason).toMatch(/^4 failed runs in a row/)
  })

  it('a run that ends as failed counts, and a good one starts the count anew', async () => {
    world.task('hourly', HOURLY)
    await runner.tick()
    const hour = async (status: WorkerStatus) => {
      world.now += HOUR
      await runner.tick()
      world.statuses.set(world.started.at(-1)!.sessionId, status)
      world.now += MIN
      await runner.tick()
    }
    await hour('failed')
    await hour('failed')
    expect(world.store.get('hourly')?.failures).toBe(2)
    await hour('done')
    expect(world.store.get('hourly')?.failures).toBe(0)
    expect(world.scheduleOf('hourly')?.paused).toBeUndefined()
  })

  it('starts at most two runs per pass', async () => {
    for (const id of ['a', 'b', 'c']) world.task(id, { at: '2026-11-09T01:00:00.000Z' })
    await firstSeenThen('2026-11-09T01:00:10Z')
    expect(world.started).toHaveLength(2)
    await runner.tick()
    expect(world.started).toHaveLength(3)
  })

  it('skips a run whose task was closed before it started, and counts no failure', async () => {
    world.task('daily', WEEKDAYS_8)
    world.room = false
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(statuses('daily')).toEqual(['waiting'])
    world.patch('daily', { status: 'resolved' })
    world.room = true
    world.now += 2 * MIN
    await runner.tick()
    expect(world.started).toEqual([])
    expect(world.alerts).toEqual([])
    // the record went with its closed task, and its runs with it
    expect(world.store.get('daily')).toBeUndefined()
  })

  it('retries a run a restart cut off while starting, once; a new session that got as far as existing has it', async () => {
    world.task('a', { at: '2026-11-09T01:00:00.000Z', by_session: 's-set' })
    world.session('a', 's-set')
    world.task('b', { at: '2026-11-09T01:00:00.000Z' })
    world.task('c', { at: '2026-11-09T01:00:00.000Z' })
    await firstSeenThen('2026-11-09T01:00:10Z')
    await runner.tick()
    const cut = (id: string, patch: Partial<JobRun>) => world.store.updateRun({ ...runs(id)[0], status: 'starting', startedAt: null, ...patch })
    cut('a', { attempts: 1 })
    cut('b', { attempts: 1 })
    world.states.set(runs('b')[0].sessionId!, 'idle')
    cut('c', { attempts: 2 })
    const after = new JobRunner(world.deps())
    after.recover()
    // a message to a session that existed: nobody knows whether it arrived
    expect(runs('a')[0]).toMatchObject({ status: 'waiting', sessionId: null, note: 'retried after a cockpit restart' })
    expect(runs('b')[0]).toMatchObject({ status: 'started', startedAt: '2026-11-09T01:00:10.000Z' })
    expect(runs('c')[0]).toMatchObject({ status: 'failed', note: 'cut off by a cockpit restart while starting' })
  })

  it('drops a grant once its time is up, and takes lent tools back when the session reports done', async () => {
    world.task('daily', { crons: ['0 9 * * *'], time_zone: ZONE })
    await runner.tick()
    world.store.put({ ...world.store.get('daily')!, limited: true, grants: [{ tool: 'chrome', until: '2026-11-09T00:30:00.000Z', reason: null }, { tool: 'SendMessage', until: '2026-11-09T03:00:00.000Z', reason: null }] })
    world.now = Date.parse('2026-11-09T01:00:10Z')
    await runner.tick()
    expect(world.ended).toEqual(['daily:chrome'])
    expect(world.store.get('daily')?.grants).toEqual([{ tool: 'SendMessage', until: '2026-11-09T03:00:00.000Z', reason: null }])
    world.statuses.set(world.started[0].sessionId, 'done')
    world.now += MIN
    await runner.tick()
    expect(world.ended).toEqual(['daily:chrome', 'daily:SendMessage'])
    expect(world.store.get('daily')?.grants).toEqual([])
  })
})

describe('the log', () => {
  it('names a task and a space by their ids, never by their names: a run, a skipped time, a record that goes, a space that is not read', async () => {
    const logs: string[] = []
    world.spaces = [MAIN, { key: 'team', name: 'Team', shared: null }]
    runner = new JobRunner(world.deps({ log: (line) => logs.push(line) }))
    world.task('aaaa1111-runs', HOURLY)
    world.task('bbbb2222-busy', HOURLY)
    world.task('cccc3333-ends', HOURLY)
    await runner.tick()
    world.session('bbbb2222-busy', 's-busy', true)
    world.setSchedule('cccc3333-ends', null)
    world.now = Date.parse('2026-11-09T01:00:30Z')
    await runner.tick()
    expect(logs).toContain('[jobs] task aaaa1111: run 1 is due')
    expect(logs).toContain('[jobs] task bbbb2222: run 1 waits, a session of the task was working')
    expect(logs).toContain('[jobs] task cccc3333: its record is removed (no schedule, no channel, no open run)')
    expect(logs).toContain('[jobs] space team: the brain server has not said yet whether it is shared: nothing fires here until it has')
    expect(logs.filter((line) => /Task |slug-|Main|Team/.test(line))).toEqual([])
  })
})

describe('where a new session of a task starts', () => {
  it('is the record\'s project, which wins over the task\'s own', () => {
    expect(runProjectOf({ projectId: 'bp-ops' }, { scope: 'mission.sales' })).toBe('bp-ops')
    expect(runProjectOf({ projectId: 'bp-ops' }, {})).toBe('bp-ops')
  })

  it('is the project of the task\'s scope when the record names none', () => {
    expect(runProjectOf({ projectId: null }, { scope: 'mission.sales' })).toBe('bp-sales')
  })

  it('is the space\'s own folder for a task of the space (scope global)', () => {
    expect(runProjectOf({ projectId: null }, { scope: 'global' })).toBe('space')
  })

  it('is nowhere for a task in neither a project nor the space: no session can start for it', () => {
    expect(runProjectOf({ projectId: null }, { scope: 'entity.acme' })).toBeNull()
    expect(runProjectOf({ projectId: null }, { scope: null })).toBeNull()
    expect(runProjectOf({ projectId: null }, {})).toBeNull()
  })
})

describe('a run by hand', () => {
  const task = (id = 'daily') => world.tasks.get(id)!

  it('starts a run now by the four-line order, also on a paused schedule', async () => {
    world.task('daily', { ...WEEKDAYS_8, paused: true })
    const run = await runner.runNow(MAIN, task())
    expect(run).toMatchObject({ trigger: 'manual', number: 1 })
    await runner.tick()
    expect(world.started).toHaveLength(1)
    expect(world.started[0].text.split('\n')[0]).toBe('The task\'s owner (Run now) started you for "Task daily" (task daily).')
    expect(world.started[0].text).toContain('What fired: the owner started it by hand (Run now).')
  })

  it('goes to the session that waits on an answer', async () => {
    world.task('daily', WEEKDAYS_8)
    world.session('daily', 's-asks')
    world.wait('daily', 's-asks', 'go')
    await runner.runNow(MAIN, task())
    await runner.tick()
    expect(world.delivered.map((d) => d.sessionId)).toEqual(['s-asks'])
  })

  it('is refused while the last run is open, while a session of the task works, and while its channel waits for the OK', async () => {
    world.task('daily', WEEKDAYS_8)
    expect(typeof await runner.runNow(MAIN, task())).toBe('object')
    expect(await runner.runNow(MAIN, task())).toBe('run_open')
    world.task('busy', WEEKDAYS_8)
    world.session('busy', 's-work', true)
    expect(await runner.runNow(MAIN, task('busy'))).toBe('task_working')
    expect(world.store.get('busy')).toBeUndefined()
    world.task('mail', null)
    world.store.put({ ...newRecord({ id: 'mail', spaceId: null }, '2026-11-01T00:00:00.000Z'), triggers: [{ type: 'mail', match: [] }], pendingApproval: true })
    expect(await runner.runNow(MAIN, task('mail'))).toBe('needs_approval')
  })

  it('is refused before it starts when a new session would be needed and the task has no project to run in', async () => {
    world.task('daily', WEEKDAYS_8)
    world.noProject.add('daily')
    expect(await runner.runNow(MAIN, task())).toBe('no_project')
    // nothing was written: no record made for it, no run that would fail
    expect(world.store.get('daily')).toBeUndefined()
    expect(world.store.runs('daily')).toEqual([])
    // a session that waits on an answer continues: no new session, so no project is needed
    world.session('daily', 's-asks')
    world.wait('daily', 's-asks', 'go')
    expect(await runner.runNow(MAIN, task())).toMatchObject({ trigger: 'manual' })
    // with a project again it runs
    world.task('other', WEEKDAYS_8)
    expect(await runner.runNow(MAIN, task('other'))).toMatchObject({ trigger: 'manual' })
  })
})

describe('a channel message from the bridge', () => {
  const mail: Job['triggers'] = [{ type: 'mail', match: [{ kind: 'domain', domain: 'customer.example' }] }]
  const listen = (patch: Partial<Job> = {}, schedule: ScheduleFields | null = null) => {
    world.task('mail', schedule)
    world.store.put({ ...newRecord({ id: 'mail', spaceId: null }, '2026-11-01T00:00:00.000Z'), triggers: mail, ...patch })
    return world.store.get('mail')!
  }
  const wake = (key = 'k1') => runner.wake(world.store.get('mail')!, 'mail', '2 new mails from customer.example', key)

  it('d: starts a new session with the task\'s prompt, the line and the message; the same key wakes it once', async () => {
    listen()
    expect(await wake()).toBe('delivered')
    expect(await wake()).toBe('delivered')
    expect(world.started).toHaveLength(1)
    const parts = world.started[0].text.split('\n\n')
    expect(parts[0].split('\n')[0]).toBe('A new message on mail started you for "Task mail" (task mail).')
    expect(parts.at(-2)).toContain('What fired: a new message on mail.')
    expect(parts.at(-1)).toBe('2 new mails from customer.example')
    expect(runs('mail')).toEqual([expect.objectContaining({ status: 'started', trigger: 'mail', number: 1, idempotencyKey: 'k1' })])
    expect(await wake('k2')).toBe('delivered')
    expect(world.started).toHaveLength(2)
  })

  it('a: is never skipped: a working session gets it with its next turn', async () => {
    listen()
    world.session('mail', 's-work', true)
    world.deliveryOutcome = 'delivered'
    expect(await wake()).toBe('delivered')
    expect(world.started).toEqual([])
    expect(world.delivered).toEqual([{ sessionId: 's-work', text: expect.stringMatching(/a new message on mail[^]*\n\n2 new mails from customer\.example$/) }])
    expect(statuses('mail')).toEqual(['started'])
  })

  it('a: asks the bridge to retry when the working session cannot take it, and keeps no run of the try', async () => {
    listen()
    world.session('mail', 's-terminal', true)
    for (const outcome of ['busy', 'refused'] as const) {
      world.deliveryOutcome = outcome
      expect(await wake()).toBe('retry')
    }
    expect(world.started).toEqual([])
    expect(runs('mail')).toEqual([])
    expect(world.store.get('mail')?.runCount).toBe(0)
    // the bridge comes back with the same key once the session is free
    world.deliveryOutcome = 'delivered'
    expect(await wake()).toBe('delivered')
  })

  it('a: while another member\'s session works on the task the message is handled here: that session cannot touch it, so a session starts for it', async () => {
    listen()
    world.elsewhere.add('mail')
    expect(await wake()).toBe('delivered')
    expect(world.started).toHaveLength(1)
  })

  it('b: goes to the session that waits on an answer', async () => {
    listen()
    world.session('mail', 's-asks')
    world.wait('mail', 's-asks', 'question')
    expect(await wake()).toBe('delivered')
    expect(world.delivered.map((d) => d.sessionId)).toEqual(['s-asks'])
    expect(world.started).toEqual([])
  })

  it('never answers delivered unless a session linked to the record got the message, or one was started for it', async () => {
    const mail = () => runner.wake(world.store.get('mail')!, 'mail', '1 new message', `key-${world.now}`)
    world.task('mail', null)
    world.store.put({ ...newRecord({ id: 'mail', spaceId: null }, '2026-11-01T00:00:00.000Z'), triggers: [{ type: 'mail', match: [] }] })
    // the owner's own session on the task: it has no bridge tools, so it could not read or answer the mail
    world.session('mail', 's-own', true, false)
    // the message is handled all the same: a session is started for the record beside it
    expect(await mail()).toBe('delivered')
    expect(world.delivered).toEqual([])
    expect(world.started).toHaveLength(1)
    expect(runs('mail')).toMatchObject([{ trigger: 'mail', status: 'started', sessionId: world.started[0].sessionId }])
    // without room for one more session the bridge keeps the message
    world.room = false
    world.now += MIN
    expect(await mail()).toBe('retry')
    world.room = true
    // it stops and waits on the owner's answer: the message still does not go to it; a session is started for the record
    world.sessions[0].working = false
    world.states.set('s-own', 'idle')
    world.wait('mail', 's-own', 'question')
    world.now += MIN
    expect(await mail()).toBe('delivered')
    expect(world.delivered).toEqual([])
    expect(world.started).toHaveLength(2)
    // that session is the record's: working, it gets the next message; the owner's own never does
    const linked = world.started[1].sessionId
    world.session('mail', linked, true, true)
    world.now += MIN
    expect(await mail()).toBe('delivered')
    expect(world.delivered.map((d) => d.sessionId)).toEqual([linked])
    // a linked session that takes no message, beside the owner's own: a new one starts, never the owner's
    world.sessions[0].working = false
    world.states.set(linked, 'stopped')
    world.wait('mail', linked, 'question')
    world.outcomes.set(linked, 'unknown')
    world.now += MIN
    expect(await mail()).toBe('delivered')
    expect(world.delivered.map((d) => d.sessionId)).toEqual([linked, linked])
    expect(world.started).toHaveLength(3)
    expect(world.delivered.some((d) => d.sessionId === 's-own')).toBe(false)
  })

  it('a time still continues the owner\'s own session that waits on an answer, linked or not', async () => {
    world.task('daily', WEEKDAYS_8)
    world.session('daily', 's-own', false, false)
    world.wait('daily', 's-own', 'question')
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.delivered.map((d) => d.sessionId)).toEqual(['s-own'])
    expect(world.started).toEqual([])
  })

  it('without room the bridge keeps the message and the run keeps its turn; once it started, the next try is answered delivered', async () => {
    listen()
    world.room = false
    expect(await wake()).toBe('retry')
    expect(runs('mail')).toMatchObject([{ status: 'waiting', note: expect.stringMatching(/^no room/) }])
    expect(await wake()).toBe('retry')
    expect(runs('mail')).toHaveLength(1)
    world.room = true
    await runner.tick()
    expect(world.started).toHaveLength(1)
    expect(await wake()).toBe('delivered')
    expect(world.started).toHaveLength(1)
    expect(runs('mail')[0].number).toBe(1)
  })

  it('a newer message does not change the one whose session is being started', async () => {
    listen()
    world.room = false
    await runner.wake(world.store.get('mail')!, 'mail', 'one new message', 'k1')
    world.room = true
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    const deps = world.deps()
    const elsewhere = deps.workingElsewhere!
    deps.workingElsewhere = async (...args) => { await held; return elsewhere(...args) }
    const both = new JobRunner(deps)
    const pass = both.tick()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(await both.wake(world.store.get('mail')!, 'mail', 'two new messages', 'k2')).toBe('retry')
    release()
    await pass
    expect(runs('mail')).toMatchObject([{ status: 'started', message: 'one new message', idempotencyKey: 'k1' }])
  })

  it('a run whose record is gone holds nobody up', async () => {
    listen()
    world.room = false
    await wake()
    const [run] = runs('mail')
    world.store.addRun({ ...run, id: 'orphan', jobId: 'gone' })
    expect(runner.waiting().map((o) => o.key)).toEqual([run.id])
  })

  it('a message that waits for room keeps the turn of the first when the bridge folds a newer one into it', async () => {
    listen()
    world.room = false
    await runner.wake(world.store.get('mail')!, 'mail', 'one new message', 'k1')
    const since = runs('mail')[0].createdAt
    world.now += HOUR
    await runner.wake(world.store.get('mail')!, 'mail', 'two new messages', 'k2')
    expect(runs('mail')).toMatchObject([{ createdAt: since, message: 'two new messages', idempotencyKey: 'k2' }])
    expect(runner.waiting()).toEqual([{ key: runs('mail')[0].id, since: Date.parse(since), kind: 'channel', taskId: 'mail' }])
    world.room = true
    await runner.tick()
    expect(world.started[0].text).toContain('two new messages')
  })

  it('a kept message that meets another obstacle leaves the line, is not lost, and starts once that is over', async () => {
    listen({}, WEEKDAYS_8)
    world.room = false
    expect(await wake()).toBe('retry')
    world.room = true
    const tick = async () => { world.now += 61_000; await runner.tick() }
    // paused, unreadable, a session that cannot take it: each for hours
    world.setSchedule('mail', { ...WEEKDAYS_8, paused: true })
    for (let i = 0; i < 5; i += 1) await tick()
    expect(runner.waiting()).toEqual([])
    world.setSchedule('mail', WEEKDAYS_8)
    world.unreadable.add(null)
    for (let i = 0; i < 200; i += 1) await tick()
    expect(runner.waiting()).toEqual([])
    expect(runs('mail').filter((r) => r.trigger === 'mail')).toMatchObject([{ status: 'waiting', attempts: 0 }])
    expect(world.store.get('mail')?.failures).toBe(0)
    world.unreadable.clear()
    await tick()
    await tick()
    expect(runs('mail').find((r) => r.trigger === 'mail')?.status).toBe('started')
  })

  it('a message in the line that meets an obstacle at its turn does not stay at the front', async () => {
    listen()
    world.room = false
    await wake()
    expect(runner.waiting()).toHaveLength(1)
    world.unreadable.add(null)
    await runner.tick()
    expect(runner.waiting()).toEqual([])
    expect(runs('mail')).toMatchObject([{ status: 'waiting' }])
  })

  it('the bridge asking again for a kept message that meets an obstacle does not drop it; a new one it keeps itself', async () => {
    listen()
    world.session('mail', 's-linked', false, true)
    world.wait('mail', 's-linked', 'question')
    world.deliveryOutcome = 'busy'
    expect(await wake()).toBe('retry')
    expect(runs('mail')).toEqual([])
    world.states.set('s-linked', 'stopped')
    world.room = false
    expect(await wake()).toBe('retry')
    expect(runs('mail')).toHaveLength(1)
    world.room = true
    expect(await wake()).toBe('retry')
    expect(runs('mail')).toMatchObject([{ status: 'waiting', attempts: 0 }])
  })

  it('a kept message does not count as the last run of a schedule with a run limit', async () => {
    listen({}, HOURLY)
    world.room = false
    await wake()
    world.store.put(withRunsLeft(world.store.get('mail')!, 0))
    await runner.tick()
    expect(world.scheduleOf('mail')?.crons ?? []).toEqual([])
  })

  it('messages of two channels wait side by side', async () => {
    listen()
    world.room = false
    await runner.wake(world.store.get('mail')!, 'mail', 'a mail', 'k1')
    await runner.wake(world.store.get('mail')!, 'slack', 'a slack', 'k2')
    expect(runs('mail').map((r) => r.message).sort()).toEqual(['a mail', 'a slack'])
  })

  it('a kept message cut off by a restart while starting waits again, however often', async () => {
    listen()
    world.room = false
    await wake()
    for (let i = 0; i < 3; i += 1) {
      world.store.updateRun({ ...runs('mail')[0], status: 'starting', attempts: 5, sessionId: null })
      runner.recover()
      expect(runs('mail')[0].status).toBe('waiting')
    }
  })

  it('the bridge asking again while the message is being handed over does not deliver it twice', async () => {
    listen()
    world.room = false
    await runner.wake(world.store.get('mail')!, 'mail', 'one new message', 'k1')
    world.room = true
    world.session('mail', 's-linked', false, true)
    world.wait('mail', 's-linked', 'question')
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    const deps = world.deps()
    let calls = 0
    deps.deliver = async () => { calls += 1; await held; return 'resumed' }
    const both = new JobRunner(deps)
    const pass = both.tick()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(await both.wake(world.store.get('mail')!, 'mail', 'one new message', 'k1')).toBe('retry')
    release()
    await pass
    expect(calls).toBe(1)
  })

  it('a kept message is no run of the schedule: nothing is held off for it', async () => {
    listen()
    world.room = false
    await wake()
    expect(scheduleFactsOf(world.store.get('mail'), runs('mail')).waitingRunDueAt).toBeNull()
  })

  it('a delivery that throws is tried again and gives its place back', async () => {
    world.task('once', { at: '2026-11-09T01:00:00.000Z', by_session: 's-set' })
    world.session('once', 's-set')
    world.states.set('s-set', 'stopped')
    const given: Array<boolean | undefined> = []
    const failing = new JobRunner(world.deps({ place: () => ({ done: (ran) => { given.push(ran) } }), deliver: async () => { throw new Error('broken') } }))
    world.now = Date.parse('2026-11-09T01:00:10Z')
    await failing.tick()
    await failing.tick()
    expect(runs('once')[0].status).toBe('waiting')
    expect(given[0]).toBe(false)
  })

  it('a message that waits for room makes no repeating time be skipped, and does not refuse Run now', async () => {
    listen({}, HOURLY)
    await runner.tick()
    world.room = false
    expect(await wake()).toBe('retry')
    world.now += HOUR
    await runner.tick()
    expect(runs('mail').map((r) => [r.trigger, r.status]).sort()).toEqual([['mail', 'waiting'], ['schedule', 'waiting']])
    world.task('hand', null)
    world.store.put({ ...newRecord({ id: 'hand', spaceId: null }, '2026-11-01T00:00:00.000Z'), triggers: [{ type: 'mail', match: [] }] })
    expect(await runner.wake(world.store.get('hand')!, 'mail', 'x', 'k9')).toBe('retry')
    expect(await runner.runNow(MAIN, world.tasks.get('hand')!)).toMatchObject({ trigger: 'manual' })
  })

  it('asks for a retry while the record waits for the user\'s OK, is paused after failures, or the task\'s schedule is paused', async () => {
    listen({ pendingApproval: true })
    expect(await wake()).toBe('retry')
    listen({ pausedReason: '3 failed runs in a row' })
    expect(await wake()).toBe('retry')
    listen({}, { ...WEEKDAYS_8, paused: true })
    expect(await wake()).toBe('retry')
    expect(runner.held(world.store.get('mail')!)).toBe(true)
    expect(world.started).toEqual([])
    expect(runs('mail')).toEqual([])
    listen({}, WEEKDAYS_8)
    expect(await wake()).toBe('delivered')
    expect(runner.held(world.store.get('mail')!)).toBe(false)
  })

  it('refuses a message for a task that is closed or gone, and asks for a retry while the brain cannot say', async () => {
    listen()
    world.patch('mail', { status: 'resolved' })
    expect(await wake()).toBe('refused')
    world.tasks.delete('mail')
    expect(await wake()).toBe('refused')
    world.unreadable.add(null)
    expect(await wake()).toBe('retry')
    expect(runs('mail')).toEqual([])
  })

  it('answers retry when the session could not be started; the failure counts', async () => {
    listen()
    world.startProblem = 'no project'
    expect(await wake()).toBe('retry')
    expect(statuses('mail')).toEqual(['failed'])
    expect(world.store.get('mail')?.failures).toBe(1)
  })
})

describe('what the engine knows of a task', () => {
  it('names a task as its last read had it, and by its id before that', async () => {
    expect(runner.nameOf('11111111-2222')).toBe('task 11111111')
    world.task('daily', WEEKDAYS_8)
    await runner.tick()
    expect(runner.nameOf('daily')).toBe('Task daily')
  })

  it('holds a record for the bridge as soon as the owner pauses the schedule, and no longer once resumed', async () => {
    world.task('daily', WEEKDAYS_8)
    await runner.tick()
    const record = world.store.get('daily')!
    expect(runner.held(record)).toBe(false)
    runner.paused('daily')
    expect(runner.held(record)).toBe(true)
    runner.resumed('daily')
    expect(runner.held(record)).toBe(false)
  })
})

// Brain schema 25: a wake-up names who it is for (schedule.by). An agent's is a run on the task, and the journal says
// which session it went to; a person's is a reminder: a do wait for them, the wake-up used up, no session started.
describe('firing a wake-up by who it is for', () => {
  const reminders: Array<{ taskId: string; at: string; who: string; why: string | null }> = []
  const withRemind = () => new JobRunner(world.deps({
    remind: async (_space, taskId, r) => {
      reminders.push({ taskId, ...r })
      world.setSchedule(taskId, null)
    },
  }))
  beforeEach(() => { reminders.length = 0 })

  it('a person\'s wake-up is a reminder: it calls remind, starts no session, is used up on the record and recorded', async () => {
    runner = withRemind()
    world.now = Date.parse('2026-11-09T05:00:00Z')
    world.task('call', { at: '2026-11-09T02:00:00.000Z', why: 'Call the vendor.', by: 'member' })
    await runner.tick()
    expect(reminders).toEqual([{ taskId: 'call', at: '2026-11-09T02:00:00.000Z', who: 'member', why: 'Call the vendor.' }])
    expect(world.started).toEqual([])
    expect(world.store.get('call')?.firedWake).toBe('2026-11-09T02:00:00.000Z')
    expect(runs('call').map((r) => [r.status, r.note])).toEqual([['finished', 'a reminder for member: it is in their Inbox']])
    expect(world.alerts.some((a) => a.includes('Reminder: Call the vendor.'))).toBe(true)
    // a later pass fires nothing more
    world.now += 60_000
    await runner.tick()
    expect(reminders).toHaveLength(1)
  })

  it('a wake-up for one of the task\'s owners is a reminder too; one for an agent is a run', async () => {
    runner = withRemind()
    world.now = Date.parse('2026-11-09T05:00:00Z')
    world.task('owned', { at: '2026-11-09T02:00:00.000Z', by: 'kim' }, { owner: ['kim'] })
    world.task('agent', { at: '2026-11-09T02:00:00.000Z', by: 'atlas', why: 'Check the reply.' })
    await runner.tick()
    expect(reminders.map((r) => r.taskId)).toEqual(['owned'])
    expect(statuses('agent')).toEqual(['started'])
  })

  it('an agent\'s wake-up journals that it started a new session when the one that set it is gone', async () => {
    world.now = Date.parse('2026-11-09T05:00:00Z')
    world.task('check', { at: '2026-11-09T02:00:00.000Z', by: 'atlas', by_session: 's-gone', why: 'Check the reply.' })
    await runner.tick()
    expect(statuses('check')).toEqual(['started'])
    await Promise.resolve()
    expect(world.edits.find((e) => e.taskId === 'check')?.text).toBe('Wake-up fired: atlas starts in a new session.')
    expect(world.scheduleOf('check')).toBeNull()
  })

  it('an agent\'s wake-up journals that it continues the session that set it', async () => {
    world.now = Date.parse('2026-11-09T05:00:00Z')
    world.task('own', { at: '2026-11-09T02:00:00.000Z', by: 'atlas', by_session: 's-own', why: 'Check the reply.' })
    world.session('own', 's-own')
    await runner.tick()
    await Promise.resolve()
    expect(world.delivered.some((d) => d.sessionId === 's-own')).toBe(true)
    expect(world.edits.find((e) => e.taskId === 'own')?.text).toBe('Wake-up fired: atlas continues the session that set it.')
  })

  it('without a remind port a person\'s wake-up fires as a run: never a silent no-op', async () => {
    world.now = Date.parse('2026-11-09T05:00:00Z')
    world.task('plain', { at: '2026-11-09T02:00:00.000Z', by: 'member' })
    await runner.tick()
    expect(statuses('plain')).toEqual(['started'])
  })
})

describe('every 5 minutes', () => {
  const FIVE: ScheduleFields = { crons: ['*/5 * * * *'], time_zone: 'UTC' }
  const at = async (w: World, r: JobRunner, time: string) => { w.now = Date.parse(`2026-11-09T${time}Z`); await r.tick() }
  const setup = async (sameSession: boolean, tokens: () => number | null = () => null) => {
    const w = new World()
    w.task('five', FIVE)
    w.store.put({ ...newRecord({ id: 'five', spaceId: null }, '2026-11-08T00:00:00.000Z'), sameSession })
    const r = new JobRunner(w.deps({ contextTokensOf: tokens, deriveEveryMs: 0 }))
    await at(w, r, '01:00:30')
    await at(w, r, '01:05:05')
    expect(w.started).toHaveLength(1)
    return { w, r, first: w.started[0].sessionId }
  }
  // The run's session as the ledger has it, and its end.
  const idle = (w: World, id: string) => {
    w.sessions = [...w.sessions.filter((s) => s.sessionId !== id), { taskId: 'five', sessionId: id, working: false, linked: true }]
    w.states.set(id, 'idle')
    w.statuses.set(id, 'done')
  }

  it('starts a new session each time by default', async () => {
    const { w, r, first } = await setup(false)
    idle(w, first)
    await at(w, r, '01:07:00')
    await at(w, r, '01:10:05')
    expect(w.started).toHaveLength(2)
    expect(w.delivered).toEqual([])
  })

  it('continues the session of the last run when the task is set to', async () => {
    const { w, r, first } = await setup(true)
    expect(w.store.get('five')?.runSession).toBe(first)
    idle(w, first)
    await at(w, r, '01:07:00')
    await at(w, r, '01:10:05')
    expect(w.started).toHaveLength(1)
    expect(w.delivered.map((d) => d.sessionId)).toEqual([first])
  })

  it.each([[199_999, 1], [200_000, 2]])('its context at %i tokens: %i sessions', async (tokens, sessions) => {
    const { w, r, first } = await setup(true, () => tokens)
    idle(w, first)
    await at(w, r, '01:07:00')
    await at(w, r, '01:10:05')
    expect(w.started).toHaveLength(sessions)
  })

  it('a run that goes over 5 minutes is never doubled: the time due waits, then is left out before the next', async () => {
    const { w, r, first } = await setup(false)
    w.sessions = [...w.sessions.filter((s) => s.sessionId !== first), { taskId: 'five', sessionId: first, working: true, linked: true }]
    w.states.set(first, 'working')
    await at(w, r, '01:10:05')
    expect(w.started).toHaveLength(1)
    idle(w, first)
    await at(w, r, '01:12:40')
    expect(w.started).toHaveLength(1)
    await at(w, r, '01:15:05')
    expect(w.started).toHaveLength(2)
  })

  it('limits that differ from the record\'s: a new session starts', async () => {
    const { w, r, first } = await setup(true)
    idle(w, first)
    w.store.put({ ...w.store.get('five')!, toolProfile: { deniedTools: ['Bash'] } as never })
    await at(w, r, '01:07:00')
    await at(w, r, '01:10:05')
    expect(w.started).toHaveLength(2)
  })

  it('the session is open in a terminal: a new one starts at once, nothing fails', async () => {
    const { w, r, first } = await setup(true)
    idle(w, first)
    w.outcomes.set(first, 'busy')
    await at(w, r, '01:07:00')
    await at(w, r, '01:10:05')
    expect(w.started).toHaveLength(2)
    expect(w.store.get('five')).toMatchObject({ failures: 0, runSession: w.started[1].sessionId })
  })

  it('a wake-up alone leaves the continued session as it is', async () => {
    const { w, r, first } = await setup(true)
    idle(w, first)
    await at(w, r, '01:07:00')
    w.setSchedule('five', { ...FIVE, at: '2026-11-09T01:08:00.000Z', why: 'look' })
    await at(w, r, '01:08:05')
    expect(w.started).toHaveLength(2)
    expect(w.store.get('five')?.runSession).toBe(first)
  })

  it('names the session it continues, so the run session is not put away', async () => {
    const { w, first } = await setup(true)
    expect(new JobRunner(w.deps()).continues('five')).toBe(first)
    w.store.put({ ...w.store.get('five')!, sameSession: false })
    expect(new JobRunner(w.deps()).continues('five')).toBeNull()
  })
})

describe('the sign-in check before a run', () => {
  it('a run whose server has no working sign-in waits and asks the owner; once the sign-in is back it starts and the ask comes off', async () => {
    const gap = { server: 'mixpanel', plugin: 'Mixpanel', why: 'refused' as const, label: 'Mixpanel' }
    let gaps = [gap]
    const asked: Array<{ task: string; servers: string[] }> = []
    const cleared: string[] = []
    runner = new JobRunner(world.deps({
      signIn: {
        gaps: async (record) => (record.id === 'daily' ? gaps : []),
        ask: async (_space, task, found) => { asked.push({ task: task.id, servers: found.map((g) => g.server) }) },
        clear: async (_space, task) => { cleared.push(task.id) },
      },
    }))
    world.task('daily', WEEKDAYS_8)
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started).toEqual([])
    expect(runs('daily')).toEqual([expect.objectContaining({ status: 'waiting', note: 'no working sign-in for mixpanel' })])
    expect(asked).toEqual([{ task: 'daily', servers: ['mixpanel'] }])
    gaps = []
    world.now = Date.parse('2026-11-10T00:20:00Z')
    await runner.tick()
    expect(world.started).toHaveLength(1)
    expect(statuses('daily')).toEqual(['started'])
    // the task carried no ask (the fake brain keeps none): nothing to take off
    expect(cleared).toEqual([])
  })

  it('a check that fails is no start: the run waits', async () => {
    runner = new JobRunner(world.deps({
      signIn: { gaps: async () => { throw new Error('plugins unreadable') }, ask: async () => {}, clear: async () => {} },
    }))
    world.task('daily', WEEKDAYS_8)
    await firstSeenThen('2026-11-10T00:00:30Z')
    expect(world.started).toEqual([])
    expect(runs('daily')).toEqual([expect.objectContaining({ status: 'waiting', note: 'its sign-ins could not be checked: plugins unreadable' })])
  })
})
