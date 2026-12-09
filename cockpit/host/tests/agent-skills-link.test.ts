import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// An agent's account folders (agents/<id>/accounts/<sub>/claude-config) see the skills of its main folder through a
// link of their whole skills folder, so a skill added in any of them shows in all at once.

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-skills-link-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

let n = 0
function agent() {
  n += 1
  const root = join(home, 'agents', `a${n}`)
  const main = join(root, 'claude-config')
  const account = (sub: string) => join(root, 'accounts', sub, 'claude-config')
  mkdirSync(join(main, 'skills'), { recursive: true })
  return { main, account }
}
const skill = (dir: string, name: string, text = name) => {
  mkdirSync(join(dir, 'skills', name), { recursive: true })
  writeFileSync(join(dir, 'skills', name, 'SKILL.md'), text)
}

describe('the skills link of an account folder', () => {
  it('shows a skill added in main in two account folders at once', async () => {
    const { linkAgentSkills } = await import('../src/infrastructure/providers/claude/isolation.js')
    const { main, account } = agent()
    for (const sub of ['sub-a', 'sub-b']) {
      mkdirSync(account(sub), { recursive: true })
      linkAgentSkills(main, account(sub))
    }
    skill(main, 'review')
    expect(readFileSync(join(account('sub-a'), 'skills/review/SKILL.md'), 'utf8')).toBe('review')
    expect(readFileSync(join(account('sub-b'), 'skills/review/SKILL.md'), 'utf8')).toBe('review')
    // Added in one account folder, it is the main folder's, and the other sees it.
    skill(account('sub-a'), 'draft')
    expect(existsSync(join(main, 'skills/draft/SKILL.md'))).toBe(true)
    expect(existsSync(join(account('sub-b'), 'skills/draft/SKILL.md'))).toBe(true)
    expect(lstatSync(join(account('sub-a'), 'skills')).isSymbolicLink()).toBe(true)
  })

  it('merges a real folder: a skill main lacks moves into main, the rest is set aside, never deleted', async () => {
    const { linkAgentSkills } = await import('../src/infrastructure/providers/claude/isolation.js')
    const { main, account } = agent()
    skill(main, 'review', 'main')
    skill(account('sub-a'), 'review', 'copy')
    skill(account('sub-a'), 'extra')
    linkAgentSkills(main, account('sub-a'))
    expect(readFileSync(join(main, 'skills/extra/SKILL.md'), 'utf8')).toBe('extra')
    expect(readFileSync(join(main, 'skills/review/SKILL.md'), 'utf8')).toBe('main')
    expect(readFileSync(join(account('sub-a'), 'skills.before-link/review/SKILL.md'), 'utf8')).toBe('copy')
    expect(realpathSync(join(account('sub-a'), 'skills'))).toBe(realpathSync(join(main, 'skills')))
  })

  it('is idempotent, and the link survives syncAgentSkills', async () => {
    const { linkAgentSkills, syncAgentSkills } = await import('../src/infrastructure/providers/claude/isolation.js')
    const { main, account } = agent()
    skill(main, 'review')
    mkdirSync(account('sub-a'), { recursive: true })
    linkAgentSkills(main, account('sub-a'))
    const link = readlinkSync(join(account('sub-a'), 'skills'))
    linkAgentSkills(main, account('sub-a'))
    expect(readlinkSync(join(account('sub-a'), 'skills'))).toBe(link)
    expect(existsSync(join(account('sub-a'), 'skills.before-link'))).toBe(false)
    syncAgentSkills('all', main)
    syncAgentSkills('all', account('sub-a'))
    expect(lstatSync(join(account('sub-a'), 'skills')).isSymbolicLink()).toBe(true)
    expect(existsSync(join(account('sub-a'), 'skills/review/SKILL.md'))).toBe(true)
  })
})
