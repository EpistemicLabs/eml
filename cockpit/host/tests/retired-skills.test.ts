import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// paths.ts reads the home at import time — set it before loading the host modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-retired-skills-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

const { installManagedSkills, RETIRED_SKILLS } = await import('../src/infrastructure/providers/shared.js')

describe('retired skills', () => {
  const skill = (configDir: string, name: string, text: string) => {
    mkdirSync(join(configDir, 'skills', name), { recursive: true })
    writeFileSync(join(configDir, 'skills', name, 'SKILL.md'), text)
  }

  it('lists spawn-session: sessions do not start sessions', () => {
    expect(RETIRED_SKILLS).toContain('spawn-session')
  })

  it('removes the installed copy that still carries the managed marker, and installs the shipped ones', () => {
    const configDir = join(home, 'managed')
    skill(configDir, 'spawn-session', '---\nname: spawn-session\n---\n<!-- managed-by: engramprotocol-setup -->\n')
    const source = join(home, 'source')
    mkdirSync(join(source, 'schedule'), { recursive: true })
    writeFileSync(join(source, 'schedule', 'SKILL.md'), '<!-- managed-by: engramprotocol-setup -->\nschedule')
    installManagedSkills([source], join(configDir, 'skills'))
    expect(existsSync(join(configDir, 'skills', 'spawn-session'))).toBe(false)
    expect(readFileSync(join(configDir, 'skills', 'schedule', 'SKILL.md'), 'utf8')).toContain('schedule')
  })

  it('leaves a copy the user took over (no marker) alone', () => {
    const configDir = join(home, 'own')
    skill(configDir, 'spawn-session', 'my own version')
    installManagedSkills([], join(configDir, 'skills'))
    expect(readFileSync(join(configDir, 'skills', 'spawn-session', 'SKILL.md'), 'utf8')).toBe('my own version')
  })
})
