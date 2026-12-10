import { describe, it, expect } from 'vitest'
import { skillCatalogue, type CatalogueInput } from '../src/domain/skill-catalogue.js'
import { emptySpaceSkills, type SpaceSkills } from '../src/domain/space-skills.js'

// The skill catalogue (domain/skill-catalogue.ts): every skill a space's sessions may load as one row in its group,
// with a state per space. What claude.ai syncs and what Claude Code plugins bring is per Claude folder: a space whose
// folder lacks it has it not, and a space without a Claude folder never loads it.

const state = (skills: SpaceSkills['skills']): SpaceSkills => ({ ...emptySpaceSkills(), skills })

const input = (skills: SpaceSkills['skills'] = {}): CatalogueInput => ({
  state: state(skills),
  library: [
    { id: 'eml:consolidate', name: 'consolidate', description: 'Consolidate the session' },
    { id: 'lib:review', name: 'code-review', description: 'Review the diff' },
    { id: 'lib:deploy', name: 'deploy', description: null },
  ],
  spaces: [
    { id: 'a', claudeFolder: '/subs/one/claude-config', projects: ['shop'] },
    { id: 'b', claudeFolder: '/subs/two/claude-config', projects: [] },
    { id: 'c', claudeFolder: null, projects: [] },
  ],
  folders: {
    '/subs/one/claude-config': { synced: ['anthropic-skills:pdf'], plugins: [{ id: 'stripe@market', skills: ['refunds'], enabled: true, projects: [] }] },
    '/subs/two/claude-config': { synced: [], plugins: [] },
  },
  projects: [
    { projectId: 'shop', projectName: 'Shop', name: 'deploy', skillName: 'deploy', description: 'Deploy the shop' },
    { projectId: 'shop', projectName: 'Shop', name: 'lint', skillName: 'lint', description: null },
  ],
  projectNames: { '/work/shop': 'Shop' },
})

const row = (id: string, skills?: SpaceSkills['skills']) => {
  const found = skillCatalogue(input(skills)).find((entry) => entry.id === id)
  if (!found) throw new Error(`no row ${id}`)
  return found
}

describe('the rows of the catalogue', () => {
  it('come grouped: EML, library, claude.ai, Claude Code plugins with their skills after them, projects', () => {
    expect(skillCatalogue(input()).map((entry) => [entry.group, entry.id])).toEqual([
      ['eml', 'eml:consolidate'],
      ['library', 'lib:review'],
      ['library', 'lib:deploy'],
      ['synced', 'synced:anthropic-skills:pdf'],
      ['ccplugin', 'ccplugin:stripe@market'],
      ['ccplugin', 'ccplugin:stripe@market:refunds'],
      ['project', 'project:shop:deploy'],
      ['project', 'project:shop:lint'],
    ])
  })

  it('name and describe a skill, and whether new spaces get it', () => {
    expect(row('lib:review')).toMatchObject({ name: 'code-review', description: 'Review the diff', newSpaces: true, locked: null })
    expect(row('lib:review', { 'lib:review': { on: ['a'], newSpaces: false } }).newSpaces).toBe(false)
  })
})

describe('the state per space', () => {
  it('an EML skill is always on, and locked', () => {
    expect(row('eml:consolidate')).toMatchObject({ locked: 'always-on', spaces: { a: 'always-on', b: 'always-on', c: 'always-on' } })
  })

  it('a library skill follows its record', () => {
    expect(row('lib:review').spaces).toEqual({ a: 'on', b: 'on', c: 'on' })
    expect(row('lib:review', { 'lib:review': { on: ['b'], newSpaces: true } }).spaces).toEqual({ a: 'off', b: 'on', c: 'off' })
  })

  it('a synced skill: in the account of the space\'s Claude folder or not, and Claude Code only', () => {
    expect(row('synced:anthropic-skills:pdf').spaces).toEqual({ a: 'on', b: 'not-in-account', c: 'claude-only' })
    expect(row('synced:anthropic-skills:pdf', { 'synced:anthropic-skills:pdf': { on: [], newSpaces: false } }).spaces).toEqual({ a: 'off', b: 'not-in-account', c: 'claude-only' })
  })

  it('a Claude Code plugin: installed in the space\'s Claude folder or not, and switched per space where it is', () => {
    expect(row('ccplugin:stripe@market')).toMatchObject({ locked: null, newSpaces: true, spaces: { a: 'on', b: 'not-installed', c: 'claude-only' } })
    expect(row('ccplugin:stripe@market', { 'ccplugin:stripe@market': { on: [], newSpaces: false } })).toMatchObject({ newSpaces: false, spaces: { a: 'off' } })
  })

  it('a plugin\'s skill follows the plugin', () => {
    expect(row('ccplugin:stripe@market:refunds')).toMatchObject({ parent: 'ccplugin:stripe@market', locked: 'follows-plugin', spaces: { a: 'with-plugin', b: 'not-installed', c: 'claude-only' } })
    expect(row('ccplugin:stripe@market:refunds', { 'ccplugin:stripe@market': { on: [], newSpaces: false } }).spaces.a).toBe('plugin-off')
  })

  it('a plugin its Claude folder does not enable is off there with its skills, whatever its switch', () => {
    const disabled = input()
    disabled.folders['/subs/one/claude-config'] = { synced: [], plugins: [{ id: 'stripe@market', skills: ['refunds'], enabled: false, projects: [] }] }
    const rows = skillCatalogue(disabled)
    expect(rows.find((entry) => entry.id === 'ccplugin:stripe@market')?.spaces.a).toBe('plugin-off')
    expect(rows.find((entry) => entry.id === 'ccplugin:stripe@market:refunds')?.spaces.a).toBe('plugin-off')
  })

  it('a plugin its Claude folder enables only in a project is switched per space, and names that project', () => {
    const inProject = input()
    inProject.folders['/subs/one/claude-config'] = { synced: [], plugins: [{ id: 'stripe@market', skills: ['refunds'], enabled: false, projects: ['/work/shop', '/work/notes'] }] }
    const rows = skillCatalogue(inProject)
    expect(rows.find((entry) => entry.id === 'ccplugin:stripe@market')).toMatchObject({ locked: null, onlyInProjects: ['notes', 'Shop'], spaces: { a: 'on' } })
    expect(rows.find((entry) => entry.id === 'ccplugin:stripe@market:refunds')?.spaces.a).toBe('with-plugin')
    expect(row('ccplugin:stripe@market').onlyInProjects).toEqual([])
    expect(row('lib:review').onlyInProjects).toEqual([])
  })

  it('a project\'s skill is in the spaces the project is registered in only', () => {
    expect(row('project:shop:lint')).toMatchObject({ project: { id: 'shop', name: 'Shop' }, spaces: { a: 'on' } })
    expect(row('project:shop:lint', { 'project:shop:lint': { on: [], newSpaces: true } }).spaces).toEqual({ a: 'off' })
  })
})

describe('a project skill with the name of a library skill', () => {
  it('is flagged: in Claude Code the two switch together', () => {
    expect(row('project:shop:deploy').sameNameAs).toBe('lib:deploy')
    expect(row('project:shop:lint').sameNameAs).toBeNull()
  })

  it('is flagged by the name its SKILL.md gives too', () => {
    const entries = skillCatalogue({ ...input(), projects: [{ projectId: 'shop', projectName: 'Shop', name: 'cr', skillName: 'code-review', description: null }] })
    expect(entries.find((entry) => entry.id === 'project:shop:cr')?.sameNameAs).toBe('lib:review')
  })
})
