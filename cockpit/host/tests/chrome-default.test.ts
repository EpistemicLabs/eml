import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromeByDefault } from '../src/infrastructure/providers/claude/chrome-default.js'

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
