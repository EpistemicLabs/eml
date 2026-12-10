import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The newest Claude Code a home has run (claude/runtime.ts claudeFloorVersion): read from every Claude Code folder's
// .claude.json, the subscriptions' folders too, so the first install never goes below it.

const home = mkdtempSync(join(tmpdir(), 'cockpit-claude-floor-test-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

const ran = (dir: string, version: string) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.claude.json'), JSON.stringify({ lastOnboardingVersion: version }))
}

describe('the floor of the first Claude Code install', () => {
  it('is the newest version any folder ran, a subscription folder\'s among them', async () => {
    const { claudeFloorVersion } = await import('../src/infrastructure/providers/claude/runtime.js')
    expect(claudeFloorVersion()).toBeNull()
    ran(join(home, 'agents', 'ada', 'claude-config'), '2.1.3')
    ran(join(home, 'agents', 'ada', 'accounts', 'sub-aaaaaaaaaaaa', 'claude-config'), '2.1.4')
    expect(claudeFloorVersion()).toBe('2.1.4')
    ran(join(home, 'subscriptions', 'sub-bbbbbbbbbbbb', 'claude-config'), '2.1.9')
    expect(claudeFloorVersion()).toBe('2.1.9')
  })
})
