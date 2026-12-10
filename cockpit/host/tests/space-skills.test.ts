import { describe, it, expect } from 'vitest'
import {
  carryDisabled, chooseLibrarySkills, emptySpaceSkills, isSkillName, noSkillsOff, offListFor, parseSkillId, setNewSpaces, setSkill, spaceCreated, spaceSkillsSchema, type SpaceSkills,
} from '../src/domain/space-skills.js'

// Which skills each space's sessions load (domain/space-skills.ts): no record is on everywhere; a record names the
// spaces it is on in, and the off lists follow per agent CLI. The EML skills are never off.

const SPACES = ['space-a', 'space-b']
const state = (skills: SpaceSkills['skills']): SpaceSkills => ({ ...emptySpaceSkills(), skills })
/** A record of a skill on in `on` only. */
const onIn = (on: string[]) => ({ on, newSpaces: true })

describe('the off lists of a space', () => {
  it('are empty everywhere for an empty state', () => {
    expect(offListFor(emptySpaceSkills(), [], 'space-a')).toEqual(noSkillsOff())
    expect(noSkillsOff()).toEqual({ claude: { skillOverrides: {}, enabledPlugins: {} }, codex: [], qwen: [] })
  })

  it('never hold an EML skill, even when a record says it is off', () => {
    expect(offListFor(state({ 'eml:consolidate': onIn(['space-b']) }), [], 'space-a')).toEqual(noSkillsOff())
  })

  it('switch a synced claude.ai skill off by its full name, in Claude Code only', () => {
    const off = offListFor(state({ 'synced:anthropic-skills:pdf': onIn([]) }), [], 'space-a')
    expect(off).toEqual({ claude: { skillOverrides: { 'anthropic-skills:pdf': 'off' }, enabledPlugins: {} }, codex: [], qwen: [] })
  })

  it('switch a Claude Code plugin off in enabledPlugins, and never write it as on', () => {
    const skills = state({ 'ccplugin:stripe@stripe-market': onIn(['space-b']) })
    expect(offListFor(skills, [], 'space-a')).toEqual({ claude: { skillOverrides: {}, enabledPlugins: { 'stripe@stripe-market': false } }, codex: [], qwen: [] })
    expect(offListFor(skills, [], 'space-b')).toEqual(noSkillsOff())
  })

  it('switch a library skill off in all three CLIs', () => {
    const off = offListFor(state({ 'lib:review': onIn(['space-b']) }), [], 'space-a')
    expect(off).toEqual({ claude: { skillOverrides: { review: 'off' }, enabledPlugins: {} }, codex: ['review'], qwen: ['review'] })
  })

  it('switch a project skill off in Claude Code only', () => {
    const off = offListFor(state({ 'project:proj-1:deploy': onIn([]) }), [], 'space-a')
    expect(off).toEqual({ claude: { skillOverrides: { deploy: 'off' }, enabledPlugins: {} }, codex: [], qwen: [] })
  })

  it('name both the folder and the SKILL.md name where they differ', () => {
    const skills = state({ 'lib:review': onIn([]), 'project:proj-1:deploy': onIn([]) })
    const off = offListFor(skills, [{ id: 'lib:review', name: 'code-review' }, { id: 'project:proj-1:deploy', name: 'ship-it' }, { id: 'lib:other', name: 'x' }], 'space-a')
    expect(off).toEqual({
      claude: { skillOverrides: { 'code-review': 'off', deploy: 'off', review: 'off', 'ship-it': 'off' }, enabledPlugins: {} },
      codex: ['code-review', 'review'],
      qwen: ['code-review', 'review'],
    })
  })

  it('leave out a skill that is on in the space', () => {
    expect(offListFor(state({ 'lib:review': onIn(['space-a']) }), [], 'space-a')).toEqual(noSkillsOff())
  })
})

describe('switching a skill', () => {
  it('off in one space makes a record that keeps it on in the others, without touching the state given', () => {
    const before = emptySpaceSkills()
    const after = setSkill(before, 'lib:review', 'space-a', false, SPACES)
    expect(before).toEqual(emptySpaceSkills())
    expect(after.skills).toEqual({ 'lib:review': { on: ['space-b'], newSpaces: true } })
  })

  it('on again everywhere, new spaces too, needs no record', () => {
    const off = setSkill(emptySpaceSkills(), 'lib:review', 'space-a', false, SPACES)
    const on = setSkill(off, 'lib:review', 'space-a', true, SPACES)
    expect(off.skills['lib:review']).toEqual({ on: ['space-b'], newSpaces: true })
    expect(on.skills).toEqual({})
  })

  it('leaves an EML skill on', () => {
    const before = emptySpaceSkills()
    expect(setSkill(before, 'eml:consolidate', 'space-a', false, SPACES)).toBe(before)
    expect(setNewSpaces(before, 'eml:consolidate', false, SPACES)).toBe(before)
  })

  it('refuses what is not a skill id', () => {
    expect(() => setSkill(emptySpaceSkills(), 'nothing', 'space-a', false, SPACES)).toThrow(/skill/)
  })

  it('for new spaces is a record of its own, pure as well', () => {
    const before = emptySpaceSkills()
    const after = setNewSpaces(before, 'synced:anthropic-skills:pdf', false, SPACES)
    expect(before.skills).toEqual({})
    expect(after.skills).toEqual({ 'synced:anthropic-skills:pdf': { on: ['space-a', 'space-b'], newSpaces: false } })
    expect(setNewSpaces(after, 'synced:anthropic-skills:pdf', true, SPACES).skills).toEqual({})
  })
})

describe('a space made later', () => {
  it('gets on what is on in new spaces, and not what is not; pure and once only', () => {
    const before = state({ 'lib:review': { on: ['space-a'], newSpaces: true }, 'lib:notes': { on: ['space-a'], newSpaces: false } })
    const after = spaceCreated(before, 'space-new')
    expect(before.skills['lib:review'].on).toEqual(['space-a'])
    expect(after.skills).toEqual({ 'lib:review': { on: ['space-a', 'space-new'], newSpaces: true }, 'lib:notes': { on: ['space-a'], newSpaces: false } })
    expect(offListFor(after, [], 'space-new').codex).toEqual(['notes'])
    expect(spaceCreated(after, 'space-new')).toBe(after)
    // Switched off there afterwards, it stays off: the space is made once.
    const off = setSkill(after, 'lib:review', 'space-new', false, ['space-a', 'space-new'])
    expect(spaceCreated(off, 'space-new')).toBe(off)
  })
})

describe('an off list carried in from elsewhere', () => {
  it('becomes records off everywhere, a record there already and a name outside the rule left as they are; once per step', () => {
    const before = state({ 'lib:notes': { on: ['space-a'], newSpaces: true } })
    const after = carryDisabled(before, 'qwen-disabled:/q', ['review', 'notes', 'bad name'])
    expect(after.skills).toEqual({ 'lib:notes': { on: ['space-a'], newSpaces: true }, 'lib:review': { on: [], newSpaces: false } })
    expect(after.done).toEqual(['qwen-disabled:/q'])
    expect(before.skills).not.toHaveProperty('lib:review')
    expect(carryDisabled(after, 'qwen-disabled:/q', ['other'])).toBe(after)
  })
})

describe('skill ids and names', () => {
  it('reads each kind', () => {
    expect(parseSkillId('eml:consolidate')).toEqual({ kind: 'eml', name: 'consolidate' })
    expect(parseSkillId('lib:review')).toEqual({ kind: 'lib', name: 'review' })
    expect(parseSkillId('synced:anthropic-skills:pdf')).toEqual({ kind: 'synced', name: 'anthropic-skills:pdf' })
    expect(parseSkillId('ccplugin:stripe@stripe-market')).toEqual({ kind: 'ccplugin', plugin: 'stripe@stripe-market' })
    expect(parseSkillId('project:proj-1:deploy')).toEqual({ kind: 'project', projectId: 'proj-1', name: 'deploy' })
    for (const bad of ['', 'lib:', 'lib:../x', 'ccplugin:stripe', 'project:deploy', 'other:x', 'synced:', 'synced:a b']) expect(parseSkillId(bad)).toBeNull()
  })

  it('takes a library name of a letter or digit and up to 63 more of letters, digits, dot, underscore, dash', () => {
    for (const good of ['a', 'Review', 'code-review', 'v1.2_x', 'a'.repeat(64)]) expect(isSkillName(good)).toBe(true)
    for (const bad of ['', '.trash', '-x', 'a b', 'a/b', 'a'.repeat(65), 'ä']) expect(isSkillName(bad)).toBe(false)
  })

  it('reads a stored state tolerantly: an id of a kind it does not know is kept and switches nothing', () => {
    const stored = spaceSkillsSchema.parse({ version: 1, skills: { 'future:x': { on: [], newSpaces: true }, nothing: { on: [], newSpaces: false } }, done: [] })
    expect(Object.keys(stored.skills)).toEqual(['future:x', 'nothing'])
    expect(offListFor(stored, [], 'space-a')).toEqual(noSkillsOff())
    expect(spaceSkillsSchema.parse({ version: 1 })).toEqual(emptySpaceSkills())
    expect(() => spaceSkillsSchema.parse({ version: 2 })).toThrow()
  })
})

describe('a space given exactly some library skills', () => {
  it('has those on and the library\'s others off; every other skill as a new space gets it', () => {
    const before = state({
      'lib:notes': { on: ['space-b'], newSpaces: true },
      'synced:anthropic-skills:pdf': { on: [], newSpaces: true },
      'synced:anthropic-skills:xlsx': { on: ['space-a', 'space-b'], newSpaces: false },
      'eml:consolidate': { on: [], newSpaces: false },
    })
    const after = chooseLibrarySkills(before, 'space-a', ['lib:review'], ['lib:review', 'lib:notes', 'lib:deploy'], SPACES)
    expect(after.skills).toEqual({
      'lib:notes': { on: ['space-b'], newSpaces: true },
      'lib:deploy': { on: ['space-b'], newSpaces: true },
      'synced:anthropic-skills:pdf': { on: ['space-a'], newSpaces: true },
      'synced:anthropic-skills:xlsx': { on: ['space-b'], newSpaces: false },
      'eml:consolidate': { on: [], newSpaces: false },
    })
  })
})
