import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readClaudeFolderSkills } from '../src/infrastructure/plugins/claude-plugin-skills.js'
import { MAX_PROJECT_SKILLS, MAX_SKILL_MD_BYTES, foundProjectSkills, readProjectSkills } from '../src/infrastructure/plugins/project-skills.js'

// What the skill catalogue reads from disk: per Claude folder the Claude Code plugins installed there with their
// skills and the skills claude.ai synced into it (infrastructure/plugins/claude-plugin-skills.ts), and a project's own
// .claude/skills, read as untrusted input (infrastructure/plugins/project-skills.ts). Nothing broken throws.

let root: string
beforeEach(() => { root = fs.mkdtempSync(join(tmpdir(), 'cockpit-skill-readers-')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const write = (file: string, text: string) => { fs.mkdirSync(join(file, '..'), { recursive: true }); fs.writeFileSync(file, text) }
const skillMd = (name: string, description?: string) => `---\nname: ${name}\n${description ? `description: ${description}\n` : ''}---\nBody\n`
const posix = process.platform !== 'win32'

describe('a Claude folder\'s plugins and synced skills', () => {
  it('names each installed plugin with the skills of its install path, and the synced skills by their full name', () => {
    const folder = join(root, 'claude-config')
    const install = join(root, 'cache', 'stripe', '1.0.0')
    write(join(install, 'skills', 'refunds', 'SKILL.md'), skillMd('refunds'))
    write(join(install, 'skills', 'charges', 'SKILL.md'), skillMd('charges'))
    fs.mkdirSync(join(install, 'skills', 'empty'), { recursive: true })
    write(join(folder, 'plugins', 'installed_plugins.json'), JSON.stringify({
      version: 2,
      plugins: {
        'stripe@market': [{ scope: 'user', installPath: install, version: '1.0.0' }],
        'slack@market': [{ scope: 'user', installPath: join(root, 'cache', 'gone') }],
      },
    }))
    write(join(folder, 'settings.json'), JSON.stringify({ enabledPlugins: { 'stripe@market': true, 'slack@market': false } }))
    write(join(folder, 'skills', 'synced', 'acct_org', 'manifest.json'), JSON.stringify({ skills: [{ skillId: 'pdf', name: 'pdf' }, { skillId: 'xlsx', name: 'xlsx' }, { name: 7 }] }))
    expect(readClaudeFolderSkills(folder)).toEqual({
      synced: ['anthropic-skills:pdf', 'anthropic-skills:xlsx'],
      plugins: [{ id: 'slack@market', skills: [], enabled: false }, { id: 'stripe@market', skills: ['charges', 'refunds'], enabled: true }],
    })
  })

  it('reads a broken or missing file as nothing', () => {
    const folder = join(root, 'broken')
    write(join(folder, 'plugins', 'installed_plugins.json'), '{ not json')
    write(join(folder, 'skills', 'synced', 'acct', 'manifest.json'), '[')
    expect(readClaudeFolderSkills(folder)).toEqual({ synced: [], plugins: [] })
    expect(readClaudeFolderSkills(join(root, 'none'))).toEqual({ synced: [], plugins: [] })
  })

  it('leaves out a plugin of another shape or a name that is no plugin id', () => {
    const folder = join(root, 'odd')
    write(join(folder, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'no-market': [{}], 'a@b': 'x', 'c@d': [{ installPath: 7 }] } }))
    expect(readClaudeFolderSkills(folder).plugins).toEqual([{ id: 'c@d', skills: [], enabled: false }])
  })
})

describe('a project\'s own skills', () => {
  it('reads the name and description of each SKILL.md', () => {
    write(join(root, '.claude', 'skills', 'deploy', 'SKILL.md'), skillMd('deploy-shop', 'Deploy the shop'))
    write(join(root, '.claude', 'skills', 'lint', 'SKILL.md'), '# no front matter')
    fs.mkdirSync(join(root, '.claude', 'skills', 'nothing'))
    expect(readProjectSkills(root)).toEqual([
      { name: 'deploy', skillName: 'deploy-shop', description: 'Deploy the shop' },
      { name: 'lint', skillName: 'lint', description: null },
    ])
    expect(foundProjectSkills({ projectId: 'shop', name: 'Shop', path: root })).toEqual([
      { projectId: 'shop', projectName: 'Shop', name: 'deploy', skillName: 'deploy-shop', description: 'Deploy the shop' },
      { projectId: 'shop', projectName: 'Shop', name: 'lint', skillName: 'lint', description: null },
    ])
    expect(foundProjectSkills({ projectId: 'shop', name: 'Shop', path: null })).toEqual([])
  })

  it.runIf(posix)('follows no link: not .claude, not skills, not a skill folder, not its SKILL.md', () => {
    const outside = join(root, 'outside')
    write(join(outside, 'skills', 'stolen', 'SKILL.md'), skillMd('stolen'))
    write(join(outside, 'secret.md'), skillMd('secret'))
    const project = join(root, 'p1')
    fs.mkdirSync(join(project, '.claude', 'skills', 'byfile'), { recursive: true })
    fs.symlinkSync(join(outside, 'skills', 'stolen'), join(project, '.claude', 'skills', 'linked'))
    fs.symlinkSync(join(outside, 'secret.md'), join(project, '.claude', 'skills', 'byfile', 'SKILL.md'))
    expect(readProjectSkills(project)).toEqual([])
    const second = join(root, 'p2')
    fs.mkdirSync(join(second, '.claude'), { recursive: true })
    fs.symlinkSync(join(outside, 'skills'), join(second, '.claude', 'skills'))
    expect(readProjectSkills(second)).toEqual([])
    const third = join(root, 'p3')
    fs.mkdirSync(third)
    fs.symlinkSync(outside, join(third, '.claude'))
    expect(readProjectSkills(third)).toEqual([])
  })

  it('reads no SKILL.md over the size cap, and no more skills than the count cap', () => {
    write(join(root, '.claude', 'skills', 'big', 'SKILL.md'), skillMd('big') + 'x'.repeat(MAX_SKILL_MD_BYTES))
    expect(readProjectSkills(root)).toEqual([])
    fs.rmSync(join(root, '.claude', 'skills', 'big'), { recursive: true })
    for (let n = 0; n < MAX_PROJECT_SKILLS + 5; n++) write(join(root, '.claude', 'skills', `s${String(n).padStart(3, '0')}`, 'SKILL.md'), skillMd(`s${n}`))
    expect(readProjectSkills(root)).toHaveLength(MAX_PROJECT_SKILLS)
  })

  it('leaves out a folder whose name cannot be a skill id, and reads a missing folder as none', () => {
    write(join(root, '.claude', 'skills', 'two words', 'SKILL.md'), skillMd('two'))
    if (posix) write(join(root, '.claude', 'skills', 'a:b', 'SKILL.md'), skillMd('ab'))
    expect(readProjectSkills(root)).toEqual([])
    expect(readProjectSkills(join(root, 'none'))).toEqual([])
  })
})
