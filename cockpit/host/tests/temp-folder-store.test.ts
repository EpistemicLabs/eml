import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanFolder } from '../src/infrastructure/temp-scan.js'
import { assertRemovable, TempFolderStore } from '../src/infrastructure/temp-folder-store.js'
import { appendTempLog } from '../src/infrastructure/temp-log.js'
import type { TempLogEntry, TrashItem } from '../src/domain/temp-cleanup.js'

/** Moves a folder that is there to the trash: its item, or the test fails with why it was not moved. */
async function moved(s: TempFolderStore, ...args: Parameters<TempFolderStore['move']>): Promise<TrashItem> {
  const item = await s.move(...args)
  if (typeof item === 'string') throw new Error(`not moved: ${item}`)
  return item
}

// The sessions' temp folders on disk (infrastructure/temp-scan.ts, temp-folder-store.ts, temp-log.ts), with real
// files under the run's temp root.

const MB = 1024 * 1024
const asRoot = process.getuid?.() === 0

let base: string
let outside: string
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'cockpit-temp-store-test-'))
  outside = mkdtempSync(join(tmpdir(), 'cockpit-temp-store-outside-'))
})
afterEach(() => {
  for (const dir of [base, outside]) {
    // A test may leave a folder without permissions behind; give them back before removing it.
    for (const sub of [join(dir, 'f', 'locked'), join(dir, 's', 'a1', 'locked')]) if (existsSync(sub)) chmodSync(sub, 0o700)
    rmSync(dir, { recursive: true, force: true })
  }
})

const folder = (...parts: string[]) => {
  const dir = join(base, ...parts)
  mkdirSync(dir, { recursive: true })
  return dir
}

describe('scanFolder', () => {
  it('adds up the bytes on disk, the newest change, and finds data files, git folders and kept patches', async () => {
    const dir = folder('f')
    writeFileSync(join(dir, 'a.txt'), Buffer.alloc(MB, 1))
    mkdirSync(join(dir, 'repo', '.git'), { recursive: true })
    mkdirSync(join(dir, 'node_modules', 'x', '.git'), { recursive: true })
    writeFileSync(join(dir, 'node_modules', 'x', 'fix.patch'), 'x')
    writeFileSync(join(dir, 'fix.patch'), 'x')
    writeFileSync(join(dir, 'repo', 'all.bundle'), 'x')
    const scan = await scanFolder(dir)
    expect(scan.bytes).toBeGreaterThanOrEqual(MB)
    expect(scan.bytes).toBeLessThan(MB + 200 * 1024)
    expect(scan.lastChange).toBeGreaterThan(Date.now() - 60_000)
    expect(scan.looksLikeData).toBe(false)
    expect(scan.gitDirs).toEqual(['repo'])
    expect(scan.keptFiles).toBe(2)
    writeFileSync(join(dir, 'customers.csv'), 'a,b')
    expect((await scanFolder(dir)).looksLikeData).toBe(true)
  })

  it('finds a git folder up to six levels down, and a worktree\'s .git file', async () => {
    const dir = folder('f')
    mkdirSync(join(dir, '1', '2', '3', '4', '5', '6', '.git'), { recursive: true })
    mkdirSync(join(dir, '1', '2', '3', '4', '5', '6', '7', '.git'), { recursive: true })
    mkdirSync(join(dir, 'wt'), { recursive: true })
    writeFileSync(join(dir, 'wt', '.git'), 'gitdir: /elsewhere')
    expect((await scanFolder(dir)).gitDirs.sort()).toEqual([join('1', '2', '3', '4', '5', '6'), 'wt'])
  })

  it('counts a hard-linked file once', async () => {
    const dir = folder('f')
    writeFileSync(join(dir, 'one'), Buffer.alloc(MB, 1))
    linkSync(join(dir, 'one'), join(dir, 'two'))
    const scan = await scanFolder(dir)
    expect(scan.bytes).toBeLessThan(MB + 100 * 1024)
  })

  it.skipIf(process.platform === 'win32')('never follows a link: a link to a big file or a folder outside adds nothing', async () => {
    writeFileSync(join(outside, 'big'), Buffer.alloc(4 * MB, 1))
    mkdirSync(join(outside, 'dir', '.git'), { recursive: true })
    writeFileSync(join(outside, 'dir', 'dump.sql'), 'x')
    const dir = folder('f')
    symlinkSync(join(outside, 'big'), join(dir, 'big'))
    symlinkSync(join(outside, 'dir'), join(dir, 'dir'))
    const scan = await scanFolder(dir)
    expect(scan.bytes).toBeLessThan(MB)
    expect(scan.gitDirs).toEqual([])
    expect(scan.looksLikeData).toBe(false)
  })

  it.skipIf(process.platform === 'win32' || asRoot)('says "could not determine" for a folder with a part it cannot read, never 0', async () => {
    const dir = folder('f')
    writeFileSync(join(dir, 'a'), 'x')
    mkdirSync(join(dir, 'locked'))
    writeFileSync(join(dir, 'locked', 'b'), Buffer.alloc(MB, 1))
    chmodSync(join(dir, 'locked'), 0)
    expect((await scanFolder(dir)).bytes).toBeNull()
  })
})

describe('TempFolderStore', () => {
  const NOW = Date.parse('2026-12-06T12:00:00.000Z')
  const store = () => new TempFolderStore(join(base, 's'))
  const session = (name: string) => {
    const dir = folder('s', name)
    writeFileSync(join(dir, 'note.txt'), 'scratch')
    return dir
  }
  const meta = { sessionId: 's1', reason: 'task_closed' as const, bytes: 4096, looksLikeData: false }

  it('lists the sessions\' folders, real folders only', async () => {
    session('a1')
    session('b2')
    writeFileSync(join(base, 's', 'stray'), 'x')
    if (process.platform !== 'win32') symlinkSync(outside, join(base, 's', 'link'))
    expect((await store().folders()).sort()).toEqual(['a1', 'b2'])
    expect(await new TempFolderStore(join(base, 'none', 's')).folders()).toEqual([])
  })

  it('moves a folder to the trash beside the root and back, with what it was', async () => {
    session('a1')
    const s = store()
    const item = await moved(s, 'a1', meta, NOW)
    expect(item).toEqual({ id: `a1-${NOW}`, folder: 'a1', movedAt: NOW, kept: false, ...meta })
    expect(existsSync(join(base, 's', 'a1'))).toBe(false)
    expect(readFileSync(join(base, 'trash', item.id, 'folder', 'note.txt'), 'utf8')).toBe('scratch')
    expect(JSON.parse(readFileSync(join(base, 'trash', item.id, 'item.json'), 'utf8'))).toEqual(item)
    if (process.platform !== 'win32') expect(statSync(join(base, 'trash')).mode & 0o777).toBe(0o700)
    expect(await s.items()).toEqual([item])
    expect(await s.item(item.id)).toEqual(item)

    expect(await s.setKept(item.id, true)).toEqual({ ...item, kept: true })
    expect((await s.items())[0].kept).toBe(true)

    expect(await s.restore(item.id)).toBe('restored')
    expect(readFileSync(join(base, 's', 'a1', 'note.txt'), 'utf8')).toBe('scratch')
    expect(readdirSync(join(base, 'trash'))).toEqual([])
    expect(await s.restore(item.id)).toBe('not_found')
  })

  it('reads an item a newer version wrote, with a reason it does not know, and keeps what it does not know when it writes', async () => {
    const s = store()
    const write = (id: string, item: object) => {
      folder('trash', id, 'folder')
      writeFileSync(join(base, 'trash', id, 'item.json'), JSON.stringify(item))
    }
    const newer = { id: 'a1-1', sessionId: 's1', folder: 'a1', movedAt: 1, bytes: 10, looksLikeData: false, kept: false, reason: 'some_new_reason', extra: 1 }
    write('a1-1', newer)
    write('b2-1', { ...newer, id: 'b2-1', folder: 'b2', bytes: 'ten' })
    write('c3-1', { id: 'c3-1', folder: 'c3', movedAt: 1, bytes: 10 })
    expect((await s.items()).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'a1-1', sessionId: 's1', folder: 'a1', movedAt: 1, bytes: 10, looksLikeData: false, kept: false, reason: null },
      { id: 'c3-1', sessionId: null, folder: 'c3', movedAt: 1, bytes: 10, looksLikeData: false, kept: false, reason: null },
    ])
    expect(await s.setKept('a1-1', true)).toMatchObject({ kept: true, reason: null })
    expect(JSON.parse(readFileSync(join(base, 'trash', 'a1-1', 'item.json'), 'utf8'))).toEqual({ ...newer, kept: true })
  })

  it('does not restore over a folder that exists again', async () => {
    session('a1')
    const s = store()
    const item = await moved(s, 'a1', meta, NOW)
    session('a1')
    expect(await s.restore(item.id)).toBe('target_exists')
    expect(existsSync(join(base, 'trash', item.id, 'folder', 'note.txt'))).toBe(true)
  })

  it('refuses an id or a folder name that could leave its folder', async () => {
    const s = store()
    for (const id of ['..', '.', '../s', 'a/b', '', 'x'.repeat(121), 'a b']) {
      await expect(s.restore(id), id).rejects.toThrow(/invalid/)
      await expect(s.setKept(id, true), id).rejects.toThrow(/invalid/)
      await expect(s.remove(id, async () => {}), id).rejects.toThrow(/invalid/)
    }
    await expect(s.move('..', meta, NOW)).rejects.toThrow(/invalid/)
  })

  const shm = '/dev/shm'
  const otherVolume = existsSync(shm) && statSync(shm).dev !== statSync(tmpdir()).dev
  it.runIf(otherVolume)('refuses to move a folder to a trash on another volume, where a move is a copy', async () => {
    session('a1')
    const away = mkdtempSync(join(shm, 'cockpit-temp-store-test-'))
    try {
      symlinkSync(away, join(base, 'trash'))
      expect(await store().move('a1', meta, NOW)).toBe('other_volume')
      expect(existsSync(join(base, 's', 'a1', 'note.txt'))).toBe(true)
      expect(readdirSync(away)).toEqual([])
    } finally {
      rmSync(away, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('does not move what is not a real folder, and says so', async () => {
    mkdirSync(join(base, 's'), { recursive: true })
    symlinkSync(outside, join(base, 's', 'a1'))
    expect(await store().move('a1', meta, NOW)).toBe('not_a_folder')
    expect(existsSync(outside)).toBe(true)
  })

  it('skips an item a crash left without its folder: not listed, not restored at a start, broken when asked for', async () => {
    session('a1')
    const s = store()
    const good = await moved(s, 'a1', meta, NOW)
    // A crash between writing item.json and the rename: the folder stayed where it was.
    folder('trash', `a1-${NOW + 1000}`)
    writeFileSync(join(base, 'trash', `a1-${NOW + 1000}`, 'item.json'), JSON.stringify({ ...good, id: `a1-${NOW + 1000}`, movedAt: NOW + 1000 }))
    expect((await s.items()).map((i) => i.id)).toEqual([good.id])
    expect(await s.restore(`a1-${NOW + 1000}`)).toBe('broken')
    expect(s.restoreNewestSync('a1')).toEqual(good)
  })

  it('answers not_found for an id it does not have', async () => {
    const s = store()
    expect(await s.item('a1-1')).toBeNull()
    expect(await s.setKept('a1-1', true)).toBeNull()
    expect(await s.remove('a1-1', async () => {})).toBe('not_found')
  })

  it('removes an item with the remover it is given, after the guards', async () => {
    session('a1')
    const s = store()
    const item = await moved(s, 'a1', meta, NOW)
    const removed: string[] = []
    expect(await s.remove(item.id, async (dir) => { removed.push(dir); rmSync(dir, { recursive: true }) })).toBe('deleted')
    expect(removed).toEqual([join(base, 'trash', item.id)])
    expect(await s.items()).toEqual([])
  })

  it('leaves an item the remover failed on in the trash', async () => {
    session('a1')
    const s = store()
    const item = await moved(s, 'a1', meta, NOW)
    await expect(s.remove(item.id, async () => { throw new Error('rm failed') })).rejects.toThrow('rm failed')
    expect(await s.items()).toEqual([item])
  })

  it('restores the newest item of a folder at a session\'s start, and nothing while the folder is there', async () => {
    session('a1')
    const s = store()
    const older = await moved(s, 'a1', meta, NOW)
    session('a1')
    writeFileSync(join(base, 's', 'a1', 'note.txt'), 'newer')
    const newer = await moved(s, 'a1', meta, NOW + 1000)
    session('b2')
    await s.move('b2', meta, NOW + 2000)
    expect(s.restoreNewestSync('a1')).toEqual(newer)
    expect(readFileSync(join(base, 's', 'a1', 'note.txt'), 'utf8')).toBe('newer')
    expect(s.restoreNewestSync('a1')).toBeNull()
    expect((await s.items()).map((i) => i.id).sort()).toEqual([older.id, `b2-${NOW + 2000}`])
    expect(s.restoreNewestSync('c3')).toBeNull()
  })

  it('reports the free space of the disk the folders are on, or will be on before the first one is made', async () => {
    session('a1')
    expect(await store().free()).toBeGreaterThan(0)
    expect(await new TempFolderStore(join(base, 'not', 'yet', 's')).free()).toBeGreaterThan(0)
  })
})

describe.skipIf(process.platform === 'win32')('assertRemovable', () => {
  it('passes a real folder inside the trash', async () => {
    const trash = folder('trash')
    folder('trash', 'a1-1')
    await expect(assertRemovable(join(trash, 'a1-1'), trash)).resolves.toBeUndefined()
  })

  it('refuses an item that is a link, a path outside the trash, and the trash itself', async () => {
    const trash = folder('trash')
    symlinkSync(outside, join(trash, 'a1-1'))
    await expect(assertRemovable(join(trash, 'a1-1'), trash)).rejects.toThrow(/not a folder/)
    await expect(assertRemovable(outside, trash)).rejects.toThrow(/outside the trash/)
    await expect(assertRemovable(trash, trash)).rejects.toThrow(/outside the trash/)
  })
})

describe('appendTempLog', () => {
  it('appends one owner-only JSON line per entry, ids and sizes only', async () => {
    const file = join(base, 'agent-temp-log.jsonl')
    const entry: TempLogEntry = { at: '2026-12-06T12:00:00.000Z', op: 'trash', id: 'a1-1', sessionId: 's1', bytes: 10, reason: 'task_closed', by: 'cleanup' }
    await appendTempLog(file, entry)
    await appendTempLog(file, { ...entry, op: 'delete' })
    expect(readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as unknown)).toEqual([entry, { ...entry, op: 'delete' }])
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })
})
