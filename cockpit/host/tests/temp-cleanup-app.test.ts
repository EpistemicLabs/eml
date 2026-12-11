import { describe, expect, it } from 'vitest'
import { DEFAULT_TEMP_SETTINGS, folderName, type TempSettings } from '../src/domain/session-temp.js'
import { GB, type FolderScan, type TempLogEntry, type TrashItem, type Unsaved } from '../src/domain/temp-cleanup.js'
import type { TempCleanupOs } from '../src/domain/platform.js'
import type { NotificationInput } from '../src/notifications.js'
import { createTempCleanup, type TempCleanupDeps, type TempLedgerEntry, type TempStore } from '../src/application/temp-cleanup.js'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const T0 = Date.parse('2026-12-06T12:00:00.000Z')
const ROOT = '/cache/eml-cockpit/1234abcd/s'
const NOTHING: Unsaved = { changes: 0, stashes: 0, unpushed: 0, keptFiles: 0 }

const entry = (over: Partial<TempLedgerEntry> = {}): TempLedgerEntry => ({
  archivedAt: new Date(T0 - 2 * DAY).toISOString(), taskId: null, spaceId: null, jobId: null, parentSessionId: null, ownTemp: true,
  title: null, agentTitle: null, ...over,
})
const scan = (over: Partial<FolderScan> = {}): FolderScan => ({ bytes: 1000, lastChange: T0 - 3 * DAY, looksLikeData: false, gitDirs: [], keptFiles: 0, ...over })
const F = (sessionId: string) => folderName(sessionId)!

/** The trash and the folders in memory, as the store keeps them on disk. */
class FakeStore implements TempStore {
  readonly root = ROOT
  folderScans = new Map<string, FolderScan>()
  trash = new Map<string, TrashItem>()
  freeBytes: number | null = 500 * GB
  calls: string[] = []
  gate: Promise<void> | null = null
  moveRefusal: 'other_volume' | 'not_a_folder' | null = null
  broken = new Set<string>()

  async folders() {
    this.calls.push('folders')
    if (this.gate) await this.gate
    return [...this.folderScans.keys()]
  }
  async scan(folder: string) {
    const found = this.folderScans.get(folder)
    if (!found) throw new Error('ENOENT')
    return found
  }
  async free() { return this.freeBytes }
  async move(folder: string, meta: Pick<TrashItem, 'sessionId' | 'reason' | 'bytes' | 'looksLikeData'>, movedAt: number) {
    if (this.moveRefusal) return this.moveRefusal
    if (!this.folderScans.delete(folder)) throw new Error('ENOENT')
    const item: TrashItem = { id: `${folder}-${movedAt}`, folder, movedAt, kept: false, ...meta }
    this.trash.set(item.id, item)
    return item
  }
  async items() { return [...this.trash.values()] }
  async item(id: string) { return this.trash.get(id) ?? null }
  async restore(id: string) {
    const item = this.trash.get(id)
    if (!item) return 'not_found' as const
    if (this.broken.has(id)) return 'broken' as const
    if (this.folderScans.has(item.folder)) return 'target_exists' as const
    this.trash.delete(id)
    this.folderScans.set(item.folder, scan({ bytes: item.bytes }))
    return 'restored' as const
  }
  async setKept(id: string, kept: boolean) {
    const item = this.trash.get(id)
    if (!item) return null
    const next = { ...item, kept }
    this.trash.set(id, next)
    return next
  }
  restoreNewestSync(folder: string) {
    if (this.folderScans.has(folder)) return null
    const newest = [...this.trash.values()].filter((item) => item.folder === folder).sort((a, b) => b.movedAt - a.movedAt)[0]
    if (!newest) return null
    this.trash.delete(newest.id)
    this.folderScans.set(folder, scan({ bytes: newest.bytes }))
    return newest
  }
  async remove(id: string, remove: (dir: string) => Promise<void>) {
    if (!this.trash.has(id)) return 'not_found' as const
    await remove(`/cache/eml-cockpit/1234abcd/trash/${id}`)
    this.trash.delete(id)
    return 'deleted' as const
  }
}

const harness = (opts: {
  sessions?: Record<string, TempLedgerEntry>
  running?: string[]
  settings?: Partial<TempSettings>
  tasks?: Record<string, string | null | Error>
  os?: TempCleanupOs | null
  inUse?: string[] | null
  unsaved?: Record<string, Unsaved | null>
  removeFails?: boolean | Error
  notifyFails?: boolean
} = {}) => {
  const store = new FakeStore()
  const sessions = opts.sessions ?? {}
  const running = new Set(opts.running ?? [])
  let settings: TempSettings = { ...DEFAULT_TEMP_SETTINGS, ...opts.settings }
  let now = T0
  const removed: string[] = []
  const os: TempCleanupOs = {
    inUse: async () => (opts.inUse === null ? null : new Set(opts.inUse ?? [])),
    remove: async (dir) => {
      if (opts.removeFails instanceof Error) throw opts.removeFails
      if (opts.removeFails) throw new Error('rm failed')
      removed.push(dir)
    },
  }
  const notices: NotificationInput[] = []
  const ops: TempLogEntry[] = []
  const lines: string[] = []
  const deps: TempCleanupDeps = {
    settings: () => settings,
    ledger: {
      get: (sessionId) => sessions[sessionId],
      list: () => Object.entries(sessions).map(([sessionId, e]) => ({ sessionId, ...e })),
    },
    isRunning: (sessionId) => running.has(sessionId),
    taskStatus: async (_spaceId, taskId) => {
      const status = opts.tasks?.[taskId]
      if (status instanceof Error) throw status
      return status ?? null
    },
    store,
    os: opts.os === undefined ? os : opts.os,
    unsaved: async (folder) => (opts.unsaved && folder in opts.unsaved ? opts.unsaved[folder] : NOTHING),
    notify: (input) => {
      if (opts.notifyFails) throw new Error('push down')
      notices.push(input)
    },
    log: { op: async (e) => { ops.push(e) }, line: (text) => { lines.push(text) } },
    now: () => now,
  }
  return {
    cleanup: createTempCleanup(deps), store, notices, ops, lines, removed, running,
    at: (ms: number) => { now = ms },
    set: (patch: Partial<TempSettings>) => { settings = { ...settings, ...patch } },
  }
}

describe('TempCleanup.tick', () => {
  it('moves the folders whose verdict is trash, and only those, and logs each move', async () => {
    const h = harness({
      sessions: { done: entry(), listed: entry({ archivedAt: null }), runs: entry(), young: entry({ archivedAt: new Date(T0 - HOUR).toISOString() }) },
      running: ['runs'],
    })
    for (const id of ['done', 'listed', 'runs', 'young']) h.store.folderScans.set(F(id), scan())
    h.store.folderScans.set('orphan0old01', scan({ lastChange: T0 - 2 * DAY }))
    h.store.folderScans.set('orphan0new01', scan({ lastChange: T0 - HOUR }))
    await h.cleanup.tick()
    expect([...h.store.folderScans.keys()].sort()).toEqual([F('listed'), F('runs'), F('young'), 'orphan0new01'].sort())
    expect(h.ops).toEqual([
      { at: new Date(T0).toISOString(), op: 'trash', id: `${F('done')}-${T0}`, sessionId: 'done', bytes: 1000, reason: 'no_task', by: 'cleanup' },
      { at: new Date(T0).toISOString(), op: 'trash', id: `orphan0old01-${T0}`, sessionId: null, bytes: 1000, reason: 'orphan', by: 'cleanup' },
    ])
  })

  it('asks the task\'s status: closed goes, open stays, a finished run of a scheduled task goes', async () => {
    const h = harness({
      sessions: {
        closed: entry({ taskId: 't-closed' }), open: entry({ taskId: 't-open' }), run: entry({ taskId: 't-open', jobId: 'job-1' }), gone: entry({ taskId: 't-gone' }),
      },
      tasks: { 't-closed': 'superseded', 't-open': 'active' },
    })
    for (const id of ['closed', 'open', 'run', 'gone']) h.store.folderScans.set(F(id), scan())
    await h.cleanup.tick()
    expect(h.ops.map((o) => [o.sessionId, o.reason])).toEqual([['closed', 'task_closed'], ['run', 'run_done']])
    expect((await h.cleanup.report()).kept.map((k) => [k.sessionId, k.reason])).toEqual([['gone', 'task_unknown']])
  })

  it('keeps a folder whose task status could not be read', async () => {
    const h = harness({ sessions: { a: entry({ taskId: 't1' }) }, tasks: { t1: new Error('brain down') } })
    h.store.folderScans.set(F('a'), scan())
    await h.cleanup.tick()
    expect(h.store.trash.size).toBe(0)
    expect((await h.cleanup.report()).kept).toEqual([{ sessionId: 'a', folder: null, title: null, taskId: 't1', bytes: 1000, reason: 'task_unknown', detail: null }])
  })

  it('keeps a folder while a session it started is open, a program uses it, or it holds unsaved work', async () => {
    const h = harness({
      sessions: { parent: entry(), child: entry({ parentSessionId: 'parent', archivedAt: null, ownTemp: undefined }), used: entry(), work: entry(), unknown: entry() },
      inUse: [F('used')],
      unsaved: { [F('work')]: { ...NOTHING, changes: 2 }, [F('unknown')]: null },
    })
    for (const id of ['parent', 'used', 'work', 'unknown']) h.store.folderScans.set(F(id), scan({ bytes: id === 'work' ? 5000 : 1000 }))
    await h.cleanup.tick()
    expect(h.store.trash.size).toBe(0)
    expect((await h.cleanup.report()).kept.map((k) => [k.sessionId, k.reason, k.detail])).toEqual([
      ['work', 'unsaved', '2 changes not uploaded'], ['parent', 'child_open', null], ['used', 'in_use', null], ['unknown', 'unsaved_unknown', null],
    ])
  })

  it('keeps everything when the OS cannot say what is in use', async () => {
    const h = harness({ sessions: { a: entry() }, inUse: null })
    h.store.folderScans.set(F('a'), scan())
    await h.cleanup.tick()
    expect(h.store.trash.size).toBe(0)
    expect((await h.cleanup.report()).kept[0].reason).toBe('in_use_unknown')
  })

  it('keeps a folder it could not fully read: unsaved work cannot be ruled out', async () => {
    const h = harness({ sessions: { a: entry() } })
    h.store.folderScans.set(F('a'), scan({ bytes: null }))
    await h.cleanup.tick()
    expect(h.store.trash.size).toBe(0)
    expect((await h.cleanup.report()).kept[0].reason).toBe('unsaved_unknown')
  })

  it('moves and deletes nothing where the OS cleans the folders, and says why', async () => {
    const h = harness({ sessions: { a: entry() }, os: null })
    h.store.folderScans.set(F('a'), scan())
    await h.cleanup.tick()
    expect(h.store.trash.size).toBe(0)
    const report = await h.cleanup.report()
    expect(report.cleanup).toEqual({ moves: false, why: 'os_unsupported' })
    expect(report.usage.sessionsBytes).toBe(1000)
  })

  it('moves and deletes nothing while switched off, and says so', async () => {
    const h = harness({ sessions: { a: entry() }, settings: { enabled: false, confirmDeletes: false } })
    h.store.folderScans.set(F('a'), scan())
    h.store.trash.set('x-1', { id: 'x-1', sessionId: null, folder: 'x', movedAt: T0 - 30 * DAY, bytes: 10, looksLikeData: false, kept: false, reason: 'orphan' })
    await h.cleanup.tick()
    expect(h.store.folderScans.has(F('a'))).toBe(true)
    expect(h.store.trash.has('x-1')).toBe(true)
    expect((await h.cleanup.report()).cleanup).toEqual({ moves: false, why: 'disabled' })
  })

  it('runs one tick at a time: a tick while one runs does nothing', async () => {
    const h = harness()
    let open: () => void = () => {}
    h.store.gate = new Promise((resolve) => { open = resolve })
    const first = h.cleanup.tick()
    await h.cleanup.tick()
    open()
    await first
    expect(h.store.calls).toEqual(['folders'])
  })

  it('deletes what is past its time when deletes need no OK, and keeps an item rm failed on', async () => {
    const old: TrashItem = { id: 'x-1', sessionId: 's', folder: 'x', movedAt: T0 - 8 * DAY, bytes: 10, looksLikeData: false, kept: false, reason: 'no_task' }
    const ok = harness({ settings: { confirmDeletes: false } })
    ok.store.trash.set(old.id, old)
    await ok.cleanup.tick()
    expect(ok.store.trash.size).toBe(0)
    expect(ok.removed).toEqual(['/cache/eml-cockpit/1234abcd/trash/x-1'])
    expect(ok.ops).toEqual([{ at: new Date(T0).toISOString(), op: 'delete', id: 'x-1', sessionId: 's', bytes: 10, reason: 'no_task', by: 'cleanup' }])

    const failing = harness({ settings: { confirmDeletes: false }, removeFails: true })
    failing.store.trash.set(old.id, old)
    await failing.cleanup.tick()
    expect(failing.store.trash.has('x-1')).toBe(true)
    expect(failing.ops).toEqual([{ at: new Date(T0).toISOString(), op: 'delete_failed', id: 'x-1', sessionId: 's', bytes: 10, reason: 'no_task', by: 'cleanup' }])
  })

  it('logs what went wrong by its code, never with the file it names', async () => {
    const denied = Object.assign(new Error("EACCES: permission denied, unlink '/cache/eml-cockpit/1234abcd/trash/x-1/folder/customers.csv'"), { code: 'EACCES' })
    const h = harness({ settings: { confirmDeletes: false }, removeFails: denied })
    h.store.trash.set('x-1', { id: 'x-1', sessionId: 's', folder: 'x', movedAt: T0 - 8 * DAY, bytes: 10, looksLikeData: false, kept: false, reason: 'no_task' })
    await h.cleanup.tick()
    expect(h.lines).toEqual(['temp: x-1 not deleted: EACCES'])
  })

  it('makes room with the oldest trash when the folders take too much, logged as the budget\'s', async () => {
    const h = harness({ settings: { confirmDeletes: false, budgetGb: 1 } })
    h.store.folderScans.set('orphan0new01', scan({ bytes: 0.5 * GB, lastChange: T0 }))
    h.store.trash.set('a-1', { id: 'a-1', sessionId: null, folder: 'a', movedAt: T0 - DAY, bytes: 0.4 * GB, looksLikeData: false, kept: false, reason: 'orphan' })
    await h.cleanup.tick()
    expect(h.ops.map((o) => [o.op, o.id, o.by])).toEqual([['delete', 'a-1', 'budget']])
  })

  it('with deletes waiting for the user, deletes nothing and tells once, not at every tick', async () => {
    const h = harness()
    h.store.trash.set('x-1', { id: 'x-1', sessionId: null, folder: 'x', movedAt: T0 - 8 * DAY, bytes: 10, looksLikeData: false, kept: false, reason: 'orphan' })
    await h.cleanup.tick()
    h.at(T0 + HOUR)
    await h.cleanup.tick()
    expect(h.store.trash.has('x-1')).toBe(true)
    expect(h.notices).toEqual([{ kind: 'storage', title: 'Temporary files', body: '1 folder waits for your OK to be deleted', jobId: null, sessionId: null, spaceId: null, key: 'storage:waiting' }])
    h.at(T0 + DAY + HOUR)
    await h.cleanup.tick()
    expect(h.notices).toHaveLength(2)
  })

  it('tells about the space budget at most once a day', async () => {
    const h = harness({ settings: { budgetGb: 1 } })
    h.store.folderScans.set('orphan0new01', scan({ bytes: 2 * GB, lastChange: T0 }))
    await h.cleanup.tick()
    h.at(T0 + HOUR)
    await h.cleanup.tick()
    expect(h.notices).toEqual([{ kind: 'storage', title: 'Temporary files', body: 'Temporary files take 2.0 GB, more than the 1 GB set for them', jobId: null, sessionId: null, spaceId: null, key: 'storage:space' }])
    h.at(T0 + DAY)
    await h.cleanup.tick()
    expect(h.notices).toHaveLength(2)
  })

  it('tells about the space and about the folders waiting in one tick, each under its own key', async () => {
    const h = harness({ settings: { budgetGb: 1 } })
    h.store.folderScans.set('orphan0new01', scan({ bytes: 2 * GB, lastChange: T0 }))
    h.store.trash.set('x-1', { id: 'x-1', sessionId: null, folder: 'x', movedAt: T0 - 8 * DAY, bytes: 10, looksLikeData: false, kept: false, reason: 'orphan' })
    await h.cleanup.tick()
    expect(h.notices.map((n) => n.key)).toEqual(['storage:space', 'storage:waiting'])
  })

  it('tells when the disk runs low', async () => {
    const h = harness()
    h.store.freeBytes = 1 * GB
    await h.cleanup.tick()
    expect(h.notices.map((n) => n.body)).toEqual(['Less than 5 GB free on the disk of the temporary files'])
  })

  it('logs a notice that failed and goes on', async () => {
    const h = harness({ notifyFails: true, settings: { confirmDeletes: true } })
    h.store.trash.set('x-1', { id: 'x-1', sessionId: null, folder: 'x', movedAt: T0 - 8 * DAY, bytes: 10, looksLikeData: false, kept: false, reason: 'orphan' })
    await expect(h.cleanup.tick()).resolves.toBeUndefined()
    expect(h.lines).toEqual(['temp: a storage notice failed: push down'])
  })
})

describe('TempCleanup.watch', () => {
  it('tells once when a running session\'s folder passes the notice size, again after it fell well below', async () => {
    const h = harness({ sessions: { a: entry({ archivedAt: null, title: 'Big build' }), b: entry({ archivedAt: null }) }, running: ['a'] })
    h.store.folderScans.set(F('a'), scan({ bytes: 1.5 * GB }))
    h.store.folderScans.set(F('b'), scan({ bytes: 5 * GB }))
    await h.cleanup.watch()
    await h.cleanup.watch()
    expect(h.notices).toEqual([{ kind: 'storage', title: 'Big build', body: 'Its temporary files take 1.5 GB', jobId: null, sessionId: 'a', spaceId: null }])
    h.store.folderScans.set(F('a'), scan({ bytes: 0.5 * GB }))
    await h.cleanup.watch()
    h.store.folderScans.set(F('a'), scan({ bytes: 1.2 * GB }))
    await h.cleanup.watch()
    expect(h.notices).toHaveLength(2)
  })
})

describe('TempCleanup: the user\'s actions', () => {
  const trashed = (id: string, over: Partial<TrashItem> = {}): TrashItem => ({
    id, sessionId: null, folder: id.split('-')[0], movedAt: T0 - DAY, bytes: 10, looksLikeData: false, kept: false, reason: 'orphan', ...over,
  })

  it('reports usage, the trash with when each goes and whether it waits, newest first', async () => {
    const h = harness({ sessions: { s1: entry({ title: 'Mail export' }) } })
    h.store.folderScans.set('orphan0new01', scan({ bytes: 300, lastChange: T0 }))
    h.store.trash.set('a-1', trashed('a-1', { movedAt: T0 - 8 * DAY, sessionId: 's1', bytes: 20 }))
    h.store.trash.set('b-2', trashed('b-2', { movedAt: T0 - DAY, looksLikeData: true, kept: true }))
    await h.cleanup.tick()
    const report = await h.cleanup.report()
    expect(report.usage).toEqual({ sessionsBytes: 300, trashBytes: 30, budgetBytes: 3 * GB, freeBytes: 500 * GB, measuredAt: new Date(T0).toISOString() })
    expect(report.trash).toEqual([
      { id: 'b-2', sessionId: null, title: null, bytes: 10, movedAt: new Date(T0 - DAY).toISOString(), purgeAt: new Date(T0 + 2 * DAY).toISOString(), looksLikeData: true, kept: true, awaiting: false },
      { id: 'a-1', sessionId: 's1', title: 'Mail export', bytes: 20, movedAt: new Date(T0 - 8 * DAY).toISOString(), purgeAt: new Date(T0 - DAY).toISOString(), looksLikeData: false, kept: false, awaiting: true },
    ])
    expect(report.cleanup).toEqual({ moves: true, why: null })
  })

  it('measures the folders for a report before the first tick', async () => {
    const h = harness()
    h.store.folderScans.set('orphan0new01', scan({ bytes: 300, lastChange: T0 }))
    expect((await h.cleanup.report()).usage.sessionsBytes).toBe(300)
    h.store.folderScans.set('orphan0new02', scan({ bytes: null, lastChange: T0 }))
    await h.cleanup.tick()
    expect((await h.cleanup.report()).usage.sessionsBytes).toBeNull()
  })

  it('restores an item, never over a folder that is there again, and logs it', async () => {
    const h = harness()
    h.store.trash.set('a-1', trashed('a-1'))
    expect(await h.cleanup.restore('a-1')).toBe('restored')
    expect(h.ops.map((o) => [o.op, o.id, o.by])).toEqual([['restore', 'a-1', 'user']])
    h.store.trash.set('a-2', trashed('a-2'))
    expect(await h.cleanup.restore('a-2')).toBe('target_exists')
    expect(await h.cleanup.restore('zz-1')).toBe('not_found')
  })

  it('puts a session\'s newest folder back from the trash when it starts again, logged as the resume\'s', async () => {
    const h = harness()
    h.store.trash.set('f1-1', trashed('f1-1', { folder: 'f1', movedAt: T0 - 2 * DAY, sessionId: 's1' }))
    h.store.trash.set('f1-2', trashed('f1-2', { folder: 'f1', movedAt: T0 - DAY, sessionId: 's1', bytes: 20 }))
    h.at(T0 + HOUR)
    h.cleanup.restoreAtStart('s1', 'f1')
    await Promise.resolve()
    expect(h.store.folderScans.has('f1')).toBe(true)
    expect([...h.store.trash.keys()]).toEqual(['f1-1'])
    expect(h.ops).toEqual([{ at: new Date(T0 + HOUR).toISOString(), op: 'restore', id: 'f1-2', sessionId: 's1', bytes: 20, reason: 'orphan', by: 'resume' }])
    expect(h.lines).toEqual(['temp: folder of s1 restored from the trash (f1-2)'])
    h.cleanup.restoreAtStart('s1', 'f1')
    await Promise.resolve()
    expect(h.ops).toHaveLength(1)
  })

  it('answers what stands in the way instead of failing: a broken item, a trash on another volume, not a folder', async () => {
    const h = harness({ sessions: { work: entry() }, unsaved: { [F('work')]: { ...NOTHING, changes: 1 } } })
    h.store.trash.set('a-1', trashed('a-1'))
    h.store.broken.add('a-1')
    expect(await h.cleanup.restore('a-1')).toBe('broken')
    h.store.folderScans.set(F('work'), scan())
    for (const refusal of ['other_volume', 'not_a_folder'] as const) {
      h.store.moveRefusal = refusal
      expect(await h.cleanup.moveAnyway('work')).toEqual({ refused: refusal })
    }
    expect(h.ops).toEqual([])
  })

  it('logs a folder the tick could not move, and moves on', async () => {
    const h = harness({ sessions: { a: entry() } })
    h.store.folderScans.set(F('a'), scan())
    h.store.moveRefusal = 'other_volume'
    await h.cleanup.tick()
    expect(h.lines).toEqual([`temp: ${F('a')} not moved to the trash: other_volume`])
    expect(h.ops).toEqual([])
  })

  it('answers a retry with the state already reached: restored when the folder is back, moved when it is in the trash', async () => {
    const h = harness({ sessions: { work: entry() }, unsaved: { [F('work')]: { ...NOTHING, changes: 1 } } })
    h.store.trash.set(`${F('work')}-1`, trashed(`${F('work')}-1`, { folder: F('work'), sessionId: 'work' }))
    expect(await h.cleanup.restore(`${F('work')}-1`)).toBe('restored')
    expect(await h.cleanup.restore(`${F('work')}-1`)).toBe('restored')
    expect(h.ops.filter((o) => o.op === 'restore')).toHaveLength(1)

    const first = await h.cleanup.moveAnyway('work')
    expect(first).toEqual({ moved: expect.objectContaining({ sessionId: 'work', folder: F('work') }) })
    expect(await h.cleanup.moveAnyway('work')).toEqual(first)
    expect(h.ops.filter((o) => o.op === 'trash')).toHaveLength(1)
    expect(await h.cleanup.moveAnyway('nobody')).toEqual({ refused: 'not_found' })
  })

  it('lists the folder name of a kept folder no session owns, and none for a session\'s', async () => {
    const h = harness({ sessions: { work: entry() }, unsaved: { [F('work')]: { ...NOTHING, changes: 1 }, orphan0aaa01: { ...NOTHING, stashes: 1 } } })
    h.store.folderScans.set(F('work'), scan())
    h.store.folderScans.set('orphan0aaa01', scan())
    await h.cleanup.tick()
    expect((await h.cleanup.report()).kept.map((k) => [k.sessionId, k.folder])).toEqual([['work', null], [null, 'orphan0aaa01']])
  })

  it('moves a folder no session owns that is kept for unsaved work on the user\'s word, and nothing else', async () => {
    const h = harness({
      sessions: { work: entry() },
      inUse: ['orphan0use01'],
      unsaved: { orphan0aaa01: { ...NOTHING, changes: 1 }, orphan0unk01: null, [F('work')]: { ...NOTHING, changes: 1 } },
    })
    for (const name of ['orphan0aaa01', 'orphan0use01', 'orphan0unk01', F('work')]) h.store.folderScans.set(name, scan())
    h.store.folderScans.set('orphan0new01', scan({ lastChange: T0 }))
    expect(await h.cleanup.moveFolderAnyway(F('work'))).toEqual({ refused: 'owned' })
    expect(await h.cleanup.moveFolderAnyway('orphan0use01')).toEqual({ refused: 'in_use' })
    expect(await h.cleanup.moveFolderAnyway('orphan0unk01')).toEqual({ refused: 'unsaved_unknown' })
    expect(await h.cleanup.moveFolderAnyway('orphan0new01')).toEqual({ refused: 'orphan_fresh' })
    expect(await h.cleanup.moveFolderAnyway('orphan0none')).toEqual({ refused: 'not_found' })
    const first = await h.cleanup.moveFolderAnyway('orphan0aaa01')
    expect(first).toEqual({ moved: expect.objectContaining({ sessionId: null, folder: 'orphan0aaa01', reason: 'orphan' }) })
    expect(h.ops.map((o) => [o.op, o.sessionId, o.reason, o.by])).toEqual([['trash', null, 'orphan', 'user']])
    // Sent again after its answer got lost: the item it already made.
    expect(await h.cleanup.moveFolderAnyway('orphan0aaa01')).toEqual(first)
    expect(h.ops).toHaveLength(1)
  })

  it('keeps an item and stops keeping it', async () => {
    const h = harness()
    h.store.trash.set('a-1', trashed('a-1'))
    expect(await h.cleanup.setKept('a-1', true)).toMatchObject({ id: 'a-1', kept: true })
    expect(await h.cleanup.setKept('zz-1', true)).toBeNull()
  })

  it('deletes exactly the items the user approved, once', async () => {
    const h = harness()
    for (const id of ['a-1', 'b-1', 'c-1']) h.store.trash.set(id, trashed(id))
    expect(await h.cleanup.approve(['a-1', 'c-1', 'zz-1', 'a-1'])).toEqual({ 'a-1': 'deleted', 'c-1': 'deleted', 'zz-1': 'not_found' })
    expect([...h.store.trash.keys()]).toEqual(['b-1'])
    expect(h.ops.map((o) => [o.op, o.id, o.by])).toEqual([['delete', 'a-1', 'user'], ['delete', 'c-1', 'user']])
    expect(await h.cleanup.approve(['a-1'])).toEqual({ 'a-1': 'not_found' })
  })

  it('says a delete failed (a retry may help), and that this system cannot delete at all, and keeps the item', async () => {
    const h = harness({ removeFails: true })
    h.store.trash.set('a-1', trashed('a-1'))
    expect(await h.cleanup.approve(['a-1'])).toEqual({ 'a-1': 'failed' })
    expect(h.store.trash.has('a-1')).toBe(true)
    const none = harness({ os: null })
    none.store.trash.set('a-1', trashed('a-1'))
    expect(await none.cleanup.approve(['a-1'])).toBe('unsupported')
    expect(none.store.trash.has('a-1')).toBe(true)
  })

  it('moves a folder kept for unsaved work to the trash on the user\'s word, and nothing kept for another reason', async () => {
    const h = harness({
      sessions: { work: entry({ taskId: 't1' }), used: entry(), listed: entry({ archivedAt: null }) },
      tasks: { t1: 'resolved' },
      inUse: [F('used')],
      unsaved: { [F('work')]: { ...NOTHING, unpushed: 1 } },
    })
    for (const id of ['work', 'used', 'listed']) h.store.folderScans.set(F(id), scan())
    await h.cleanup.tick()
    expect(await h.cleanup.moveAnyway('used')).toEqual({ refused: 'in_use' })
    expect(await h.cleanup.moveAnyway('listed')).toEqual({ refused: 'listed' })
    expect(await h.cleanup.moveAnyway('nobody')).toEqual({ refused: 'not_found' })
    const moved = await h.cleanup.moveAnyway('work')
    expect(moved).toEqual({ moved: expect.objectContaining({ sessionId: 'work', reason: 'task_closed', folder: F('work') }) })
    expect(h.ops.map((o) => [o.op, o.sessionId, o.by])).toEqual([['trash', 'work', 'user']])
    expect((await h.cleanup.report()).kept.map((k) => k.sessionId)).toEqual(['used'])
  })
})
