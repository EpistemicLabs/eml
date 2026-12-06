import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { FsMediaFiles } from '../src/adapters/fs/media-files'

let dir: string
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('FsMediaFiles', () => {
  it('reads and removes no file outside its folder, whatever a stored path says', async () => {
    dir = mkdtempSync(join(tmpdir(), 'media-guard-'))
    const root = join(dir, 'media')
    const media = new FsMediaFiles(root)
    const outside = join(dir, 'secret.txt')
    const sibling = join(`${root}-evil`, 'x')
    mkdirSync(`${root}-evil`)
    mkdirSync(root)
    writeFileSync(outside, 'secret')
    writeFileSync(sibling, 'secret')
    for (const path of [outside, join(root, '..', 'secret.txt'), sibling]) {
      expect(await media.read(path)).toBeNull()
      await media.remove(path)
    }
    expect(existsSync(outside)).toBe(true)
    expect(existsSync(sibling)).toBe(true)
    const kept = await media.save('wa-1', { kind: 'image', mimeType: 'image/png', data: new Uint8Array([1]) })
    expect(Array.from((await media.read(kept.path)) ?? [])).toEqual([1])
  })
})
