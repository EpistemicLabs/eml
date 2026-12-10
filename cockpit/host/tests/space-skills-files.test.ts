import { describe, it, expect, afterAll } from 'vitest'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The EML skills of a CLI folder (shared.ts linkManagedSkills): installed into the skill library and linked into the
// folder. paths.ts reads the home at import time.
const home = mkdtempSync(join(tmpdir(), 'cockpit-space-skills-files-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

describe('the EML skills of a CLI folder', () => {
  it('are links into the library, a copy an older cockpit made there gives way, the user\'s own stays', async () => {
    const { linkManagedSkills } = await import('../src/infrastructure/providers/shared.js')
    const { LIBRARY_DIR } = await import('../src/paths.js')
    const configDir = join(home, 'subscriptions', 'sub-aaaaaaaaaaaa', 'codex-config')
    mkdirSync(join(configDir, 'skills', 'consolidate'), { recursive: true })
    writeFileSync(join(configDir, 'skills', 'consolidate', 'SKILL.md'), 'old copy\n<!-- managed-by: engramprotocol-setup -->\n')
    mkdirSync(join(configDir, 'skills', 'schedule'), { recursive: true })
    writeFileSync(join(configDir, 'skills', 'schedule', 'SKILL.md'), 'my own schedule')
    linkManagedSkills(configDir)
    expect(lstatSync(join(configDir, 'skills', 'consolidate')).isSymbolicLink()).toBe(true)
    expect(realpathSync(join(configDir, 'skills', 'consolidate'))).toBe(realpathSync(join(LIBRARY_DIR, 'consolidate')))
    expect(readFileSync(join(LIBRARY_DIR, 'consolidate', 'SKILL.md'), 'utf8')).toContain('managed-by: engramprotocol-setup')
    expect(readFileSync(join(configDir, 'skills', 'schedule', 'SKILL.md'), 'utf8')).toBe('my own schedule')
    expect(readdirSync(join(configDir, 'skills')).sort()).toEqual(['brain-hygiene', 'checkpoint', 'consolidate', 'getting-started', 'report-issue', 'schedule', 'task-run'])
  })
})
