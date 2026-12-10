import { describe, it, expect, afterAll } from 'vitest'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromeByDefault, replaceFile, writeClaudeJson } from '../src/infrastructure/providers/claude/chrome-default.js'

// Claude in Chrome as a login folder of 0.26/0.27 held it (claude/chrome-default.ts), which the migration carries into
// the agent's record once: no choice made is on; a file that cannot be read is off, since it may hold an off.

const dir = mkdtempSync(join(tmpdir(), 'cockpit-chrome-default-test-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('chromeByDefault', () => {
  it.each<[string, string | null, boolean]>([
    ['no file', null, true],
    ['no choice in the file', JSON.stringify({ theme: 'auto' }), true],
    ['switched on', JSON.stringify({ claudeInChromeDefaultEnabled: true }), true],
    ['switched off', JSON.stringify({ claudeInChromeDefaultEnabled: false }), false],
    ['an empty file', '', false],
    ['a file that is no object', '[]', false],
    ['a file that is not JSON', '{"claudeInChromeDefaultEnabled":false,', false],
  ])('%s', (_name, text, on) => {
    const folder = mkdtempSync(join(dir, 'folder-'))
    if (text !== null) writeFileSync(join(folder, '.claude.json'), text)
    expect(chromeByDefault(folder)).toBe(on)
  })
})

describe('writing .claude.json', () => {
  it('writes through a symlinked .claude.json: the link stays, its target gets the new content', () => {
    const root = mkdtempSync(join(tmpdir(), 'cockpit-claude-json-'))
    try {
      const real = join(root, 'dotfiles', 'claude.json')
      mkdirSync(join(root, 'dotfiles'))
      writeFileSync(real, '{}')
      const dir = join(root, 'claude-config')
      mkdirSync(dir)
      symlinkSync(real, join(dir, '.claude.json'))
      writeClaudeJson(dir, { a: 1 })
      expect(lstatSync(join(dir, '.claude.json')).isSymbolicLink()).toBe(true)
      expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ a: 1 })
      expect(readdirSync(join(root, 'dotfiles'))).toEqual(['claude.json'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('on Windows, a rename another process blocks is tried again briefly, then the file is written in place', () => {
    const root = mkdtempSync(join(tmpdir(), 'cockpit-claude-json-'))
    try {
      const file = join(root, '.claude.json')
      writeFileSync(file, '{}')
      let tries = 0
      const busy = () => { tries += 1; throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' }) }
      replaceFile(file, '{"a":1}', { rename: busy, os: 'win32' })
      expect(tries).toBeGreaterThan(1)
      expect(readFileSync(file, 'utf8')).toBe('{"a":1}')
      expect(readdirSync(root)).toEqual(['.claude.json'])
      // Elsewhere a failed rename is a failure: the file stays as it was.
      expect(() => replaceFile(file, '{"b":2}', { rename: busy, os: 'linux' })).toThrow(/busy/)
      expect(readFileSync(file, 'utf8')).toBe('{"a":1}')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
