import { describe, expect, it } from 'vitest'
import { DEFAULT_TEMP_SETTINGS, type TempSettings } from '../src/domain/session-temp.js'
import {
  GB, hasOpenDescendant, judgeFolder, looksLikeData, planPurge, purgeAfter, RESERVE_BYTES, sizeWarning, unsavedDetail,
  type FolderFacts, type OwnerFacts, type TrashItem,
} from '../src/domain/temp-cleanup.js'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const NOW = Date.parse('2026-12-06T12:00:00.000Z')
const S: TempSettings = DEFAULT_TEMP_SETTINGS
const NOTHING = { changes: 0, stashes: 0, unpushed: 0, keptFiles: 0 }

const owner = (over: Partial<OwnerFacts> = {}): OwnerFacts => ({
  running: false, archivedAt: NOW - 25 * HOUR, task: 'closed', scheduledRun: false, openChild: false, ...over,
})
const facts = (over: Partial<FolderFacts> = {}): FolderFacts => ({
  owner: owner(), lastChange: NOW - 30 * DAY, inUse: false, unsaved: NOTHING, ...over,
})

describe('judgeFolder: whether a session\'s folder goes to the trash', () => {
  it('trashes the folder of a session put away past the grace time whose task is closed, or that has none', () => {
    expect(judgeFolder(facts(), S, NOW)).toEqual({ action: 'trash', reason: 'task_closed' })
    expect(judgeFolder(facts({ owner: owner({ task: 'none' }) }), S, NOW)).toEqual({ action: 'trash', reason: 'no_task' })
  })

  it('trashes a finished run of a repeating task, whose task stays open', () => {
    expect(judgeFolder(facts({ owner: owner({ task: 'open', scheduledRun: true }) }), S, NOW)).toEqual({ action: 'trash', reason: 'run_done' })
    // A run whose task closed is a closed task's folder.
    expect(judgeFolder(facts({ owner: owner({ task: 'closed', scheduledRun: true }) }), S, NOW)).toEqual({ action: 'trash', reason: 'task_closed' })
  })

  it('keeps it while its session runs or is still in the lists', () => {
    expect(judgeFolder(facts({ owner: owner({ running: true }) }), S, NOW)).toEqual({ action: 'keep', reason: 'running' })
    expect(judgeFolder(facts({ owner: owner({ archivedAt: null }) }), S, NOW)).toEqual({ action: 'keep', reason: 'listed' })
    // Running wins: a session that runs while put away keeps it as running.
    expect(judgeFolder(facts({ owner: owner({ running: true, archivedAt: null }) }), S, NOW)).toEqual({ action: 'keep', reason: 'running' })
  })

  it('keeps it until the session has been put away for the whole grace time, and trashes it from then on', () => {
    const at = (archivedAt: number) => judgeFolder(facts({ owner: owner({ archivedAt }) }), S, NOW)
    expect(at(NOW - 24 * HOUR + 1)).toEqual({ action: 'keep', reason: 'grace' })
    expect(at(NOW - 24 * HOUR)).toEqual({ action: 'trash', reason: 'task_closed' })
    expect(judgeFolder(facts({ owner: owner({ archivedAt: NOW - 30 * HOUR }) }), { ...S, graceHours: 48 }, NOW)).toEqual({ action: 'keep', reason: 'grace' })
  })

  it('keeps it while its task is open, or when the brain could not say, a run too', () => {
    expect(judgeFolder(facts({ owner: owner({ task: 'open' }) }), S, NOW)).toEqual({ action: 'keep', reason: 'task_open' })
    expect(judgeFolder(facts({ owner: owner({ task: 'unknown' }) }), S, NOW)).toEqual({ action: 'keep', reason: 'task_unknown' })
    expect(judgeFolder(facts({ owner: owner({ task: 'unknown', scheduledRun: true }) }), S, NOW)).toEqual({ action: 'keep', reason: 'task_unknown' })
  })

  it('keeps it while a session it started is still open', () => {
    expect(judgeFolder(facts({ owner: owner({ openChild: true }) }), S, NOW)).toEqual({ action: 'keep', reason: 'child_open' })
  })

  it('keeps it while a program uses it, or when that cannot be told', () => {
    expect(judgeFolder(facts({ inUse: true }), S, NOW)).toEqual({ action: 'keep', reason: 'in_use' })
    expect(judgeFolder(facts({ inUse: null }), S, NOW)).toEqual({ action: 'keep', reason: 'in_use_unknown' })
  })

  it('keeps unsaved work, saying what it is, and keeps it when that could not be checked', () => {
    expect(judgeFolder(facts({ unsaved: { ...NOTHING, changes: 2 } }), S, NOW)).toEqual({ action: 'keep', reason: 'unsaved', detail: '2 changes not uploaded' })
    expect(judgeFolder(facts({ unsaved: { ...NOTHING, stashes: 1 } }), S, NOW)).toMatchObject({ action: 'keep', reason: 'unsaved' })
    expect(judgeFolder(facts({ unsaved: { ...NOTHING, unpushed: 1 } }), S, NOW)).toMatchObject({ action: 'keep', reason: 'unsaved' })
    expect(judgeFolder(facts({ unsaved: { ...NOTHING, keptFiles: 1 } }), S, NOW)).toMatchObject({ action: 'keep', reason: 'unsaved' })
    expect(judgeFolder(facts({ unsaved: null }), S, NOW)).toEqual({ action: 'keep', reason: 'unsaved_unknown' })
  })

  it('judges a folder no session owns by its last change', () => {
    expect(judgeFolder(facts({ owner: null, lastChange: NOW - 24 * HOUR }), S, NOW)).toEqual({ action: 'trash', reason: 'orphan' })
    expect(judgeFolder(facts({ owner: null, lastChange: NOW - 24 * HOUR + 1 }), S, NOW)).toEqual({ action: 'keep', reason: 'orphan_fresh' })
    expect(judgeFolder(facts({ owner: null, lastChange: null }), S, NOW)).toEqual({ action: 'keep', reason: 'orphan_fresh' })
    expect(judgeFolder(facts({ owner: null, inUse: true }), S, NOW)).toEqual({ action: 'keep', reason: 'in_use' })
    expect(judgeFolder(facts({ owner: null, unsaved: null }), S, NOW)).toEqual({ action: 'keep', reason: 'unsaved_unknown' })
  })
})

describe('unsavedDetail', () => {
  it('says briefly what exists only here, or nothing', () => {
    expect(unsavedDetail(NOTHING)).toBeNull()
    expect(unsavedDetail({ ...NOTHING, changes: 1 })).toBe('1 change not uploaded')
    expect(unsavedDetail({ changes: 3, stashes: 2, unpushed: 1, keptFiles: 1 })).toBe('3 changes not uploaded, 2 stashes, commits not uploaded, 1 bundle or patch file')
    expect(unsavedDetail({ ...NOTHING, stashes: 1, keptFiles: 4 })).toBe('1 stash, 4 bundle or patch files')
  })
})

describe('hasOpenDescendant', () => {
  const s = (sessionId: string, parentSessionId: string | null, open: boolean) => ({ sessionId, parentSessionId, open })

  it('finds an open session below, however deep, and ignores its own state and other trees', () => {
    expect(hasOpenDescendant('a', [s('a', null, true), s('b', 'a', false), s('c', 'b', true)])).toBe(true)
    expect(hasOpenDescendant('a', [s('a', null, true), s('b', 'a', false), s('c', 'b', false), s('x', null, true), s('y', 'x', true)])).toBe(false)
    expect(hasOpenDescendant('a', [s('a', 'b', false), s('b', 'a', false)])).toBe(false)
  })
})

describe('looksLikeData', () => {
  it.each([
    'app.db', 'data/app.sqlite', 'x.sqlite3', 'app.db-wal', 'app.db-shm', '.env', 'api/.env.local', 'report.csv', 'a.tsv', 'sheet.xlsx', 'old.XLS',
    'mail/inbox.eml', 'box.mbox', 'note.msg', 'certs/server.pem', 'id.key', 'store.p12',
    'customer-export.json', 'mail_attachments.zip', 'db_dump.sql', 'Backup 2026.tar', 'my.secret', 'aws-credentials', 'passwords.txt', 'invoice-114.html',
    'exports.js',
  ])('%s looks like data', (file) => {
    expect(looksLikeData(file)).toBe(true)
  })

  it.each([
    'node_modules/x/exports.js', 'node_modules/pkg/data.db', '.git/objects/pack/dump.pack', 'repo/.git/config.csv', 'tokenizer.json', 'report.pdf', 'letter.docx',
    'exporter.ts', 'dumpling.md', 'passwordless.ts', 'src/main.ts', 'debug.log', 'environment.ts', 'monkey.ts',
  ])('%s does not', (file) => {
    expect(looksLikeData(file)).toBe(false)
  })
})

const item = (over: Partial<TrashItem> & { id: string }): TrashItem => ({
  sessionId: null, folder: 'abc', movedAt: NOW - DAY, bytes: 100, looksLikeData: false, kept: false, reason: 'task_closed', ...over,
})

describe('purgeAfter', () => {
  it('keeps a folder trashDays in the trash, one that holds data dataDays', () => {
    expect(purgeAfter(item({ id: 'a', movedAt: NOW }), S)).toBe(NOW + 7 * DAY)
    expect(purgeAfter(item({ id: 'a', movedAt: NOW, looksLikeData: true }), S)).toBe(NOW + 3 * DAY)
  })
})

describe('planPurge', () => {
  const AUTO = { ...S, confirmDeletes: false }
  const PLENTY = 500 * GB

  it('deletes every item past its time, and nothing else while there is room', () => {
    const items = [item({ id: 'old', movedAt: NOW - 8 * DAY }), item({ id: 'data', movedAt: NOW - 4 * DAY, looksLikeData: true }), item({ id: 'new', movedAt: NOW - DAY })]
    expect(planPurge(items, 300, PLENTY, AUTO, NOW)).toEqual({ purge: [{ id: 'old', by: 'cleanup' }, { id: 'data', by: 'cleanup' }], awaiting: [], over: null })
  })

  it('never deletes a kept item on its own', () => {
    const items = [item({ id: 'kept', movedAt: NOW - 80 * DAY, kept: true, bytes: 3 * GB })]
    expect(planPurge(items, 3 * GB, PLENTY, AUTO, NOW)).toEqual({ purge: [], awaiting: [], over: 'budget' })
  })

  it('with confirmDeletes on, deletes nothing: everything due waits for the user', () => {
    const items = [item({ id: 'old', movedAt: NOW - 8 * DAY }), item({ id: 'new', movedAt: NOW - DAY })]
    expect(planPurge(items, 200, PLENTY, S, NOW)).toEqual({ purge: [], awaiting: [{ id: 'old', by: 'cleanup' }], over: null })
  })

  it('above 85 % of the budget, also deletes the oldest further items until it is at 75 %', () => {
    // Budget 10 GB: 9 GB used is above the high mark; 1.5 GB more must go to reach 7.5 GB.
    const items = [
      item({ id: 'newest', movedAt: NOW - 1 * HOUR, bytes: 1 * GB }),
      item({ id: 'oldest', movedAt: NOW - 3 * DAY, bytes: 1 * GB }),
      item({ id: 'middle', movedAt: NOW - 2 * DAY, bytes: 1 * GB }),
      item({ id: 'kept', movedAt: NOW - 6 * DAY, bytes: 1 * GB, kept: true }),
    ]
    const plan = planPurge(items, 9 * GB, PLENTY, { ...AUTO, budgetGb: 10 }, NOW)
    expect(plan).toEqual({ purge: [{ id: 'oldest', by: 'budget' }, { id: 'middle', by: 'budget' }], awaiting: [], over: null })
  })

  it('stays below the high mark without deleting anything early', () => {
    const items = [item({ id: 'a', movedAt: NOW - DAY, bytes: 1 * GB })]
    expect(planPurge(items, 8.5 * GB, PLENTY, { ...AUTO, budgetGb: 10 }, NOW).purge).toEqual([])
  })

  it('does not count what is due anyway twice: past-due items first, then only what is still needed', () => {
    const items = [item({ id: 'due', movedAt: NOW - 8 * DAY, bytes: 2 * GB }), item({ id: 'young', movedAt: NOW - DAY, bytes: 1 * GB })]
    expect(planPurge(items, 9 * GB, PLENTY, { ...AUTO, budgetGb: 10 }, NOW).purge).toEqual([{ id: 'due', by: 'cleanup' }])
  })

  it('keeps the free-disk reserve as far as the trash allows', () => {
    const items = [item({ id: 'a', movedAt: NOW - 2 * DAY, bytes: 2 * GB }), item({ id: 'b', movedAt: NOW - DAY, bytes: 2 * GB })]
    expect(planPurge(items, 4 * GB, RESERVE_BYTES - 1 * GB, { ...AUTO, budgetGb: 100 }, NOW))
      .toEqual({ purge: [{ id: 'a', by: 'budget' }], awaiting: [], over: null })
  })

  it('says what is still past its mark when the trash cannot free enough', () => {
    const items = [item({ id: 'a', movedAt: NOW - DAY, bytes: 1 * GB })]
    expect(planPurge(items, 4 * GB, PLENTY, AUTO, NOW)).toEqual({ purge: [{ id: 'a', by: 'budget' }], awaiting: [], over: 'budget' })
    expect(planPurge(items, 1 * GB, 1 * GB, { ...AUTO, budgetGb: 100 }, NOW)).toEqual({ purge: [{ id: 'a', by: 'budget' }], awaiting: [], over: 'disk' })
  })

  it('ignores the reserve when the free space is not known', () => {
    expect(planPurge([item({ id: 'a' })], 100, null, AUTO, NOW)).toEqual({ purge: [], awaiting: [], over: null })
  })

  it('with confirmDeletes on, the budget\'s items wait for the user too', () => {
    const items = [item({ id: 'a', movedAt: NOW - DAY, bytes: 1 * GB })]
    expect(planPurge(items, 4 * GB, PLENTY, S, NOW)).toEqual({ purge: [], awaiting: [{ id: 'a', by: 'budget' }], over: 'budget' })
    expect(planPurge(items, 3 * GB, PLENTY, S, NOW)).toEqual({ purge: [], awaiting: [{ id: 'a', by: 'budget' }], over: null })
  })
})

describe('sizeWarning', () => {
  it('warns once when a running session\'s folder passes the threshold, and again only after it fell below 80 %', () => {
    let warned = false
    const step = (bytes: number) => {
      const result = sizeWarning(bytes, S, warned)
      warned = result.warned
      return result.warn
    }
    expect(step(0.9 * GB)).toBe(false)
    expect(step(1.1 * GB)).toBe(true)
    expect(step(1.5 * GB)).toBe(false)
    expect(step(0.85 * GB)).toBe(false)
    expect(step(1.2 * GB)).toBe(false)
    expect(step(0.79 * GB)).toBe(false)
    expect(step(1.01 * GB)).toBe(true)
  })

  it('never warns with the threshold at 0', () => {
    expect(sizeWarning(100 * GB, { ...S, sessionWarnGb: 0 }, false)).toEqual({ warn: false, warned: false })
  })
})
