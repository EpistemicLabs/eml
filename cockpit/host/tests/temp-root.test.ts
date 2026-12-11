import { describe, it, expect, vi } from 'vitest'
import { chmodSync, existsSync, lutimesSync, mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { removeStaleRunRoots } from '../../../scripts/vitest-temp-root.js'

// Every test run writes its temp files into one root that goes with the run (scripts/vitest-temp-root.ts).
describe('test temp root', () => {
  it('puts os.tmpdir() and the throwaway cockpit home inside an eml-test-run- folder', () => {
    expect(basename(tmpdir())).toMatch(/^eml-test-run-/)
    expect(dirname(process.env.EML_COCKPIT_HOME ?? '')).toBe(tmpdir())
  })

  it('removes only run roots older than a day, never what a symlink points to', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sweep-'))
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    const aged = (path: string): string => {
      utimesSync(path, twoDaysAgo, twoDaysAgo)
      return path
    }
    const staleRoot = join(dir, 'eml-test-run-stale')
    mkdirSync(join(staleRoot, 'cockpit-test-home-x'), { recursive: true })
    aged(staleRoot)
    const freshRoot = join(dir, 'eml-test-run-fresh')
    mkdirSync(freshRoot)
    const otherDir = join(dir, 'cockpit-test-home-old')
    mkdirSync(otherDir)
    aged(otherDir)
    const rootNamedFile = join(dir, 'eml-test-run-file')
    writeFileSync(rootNamedFile, '')
    aged(rootNamedFile)
    const target = join(dir, 'target')
    mkdirSync(target)
    writeFileSync(join(target, 'keep.txt'), 'keep')
    const link = join(dir, 'eml-test-run-link')
    symlinkSync(target, link, 'junction')
    aged(target)
    lutimesSync(link, twoDaysAgo, twoDaysAgo)

    removeStaleRunRoots(dir, Date.now())

    expect(existsSync(staleRoot)).toBe(false)
    expect(existsSync(freshRoot)).toBe(true)
    expect(existsSync(otherDir)).toBe(true)
    expect(existsSync(rootNamedFile)).toBe(true)
    expect(existsSync(link)).toBe(true)
    expect(existsSync(join(target, 'keep.txt'))).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('keeps a run root it cannot remove and goes on with the next one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sweep-'))
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    const stuckRoot = join(dir, 'eml-test-run-stuck')
    const locked = join(stuckRoot, 'locked')
    mkdirSync(locked, { recursive: true })
    writeFileSync(join(locked, 'file.txt'), '')
    chmodSync(locked, 0o500)
    const staleRoot = join(dir, 'eml-test-run-stale')
    mkdirSync(staleRoot)
    utimesSync(stuckRoot, twoDaysAgo, twoDaysAgo)
    utimesSync(staleRoot, twoDaysAgo, twoDaysAgo)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(() => removeStaleRunRoots(dir, Date.now())).not.toThrow()
      expect(existsSync(staleRoot)).toBe(false)
      expect(existsSync(join(locked, 'file.txt'))).toBe(true)
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/eml-test-run-stuck.*EACCES/))
    } finally {
      warn.mockRestore()
      chmodSync(locked, 0o700)
    }
  })
})
