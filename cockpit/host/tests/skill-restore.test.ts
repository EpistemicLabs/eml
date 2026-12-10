import { describe, it, expect } from 'vitest'
import { RESTORE_STEP, restorePlan, restoreDone, type RestoreAgent, type RestoreCandidate, type RestoreSpaces } from '../src/domain/skill-restore.js'
import { emptySpaceSkills, type SpaceSkills } from '../src/domain/space-skills.js'

// The one-time restore of the skills an older cockpit kept in other folders (domain/skill-restore.ts): which of the
// skills found go into the library (the first of each name; an identical copy is no clash), which copies in a
// subscription folder give way to their link, and in which spaces each adopted skill is on. A skill the library has
// already, and a record there is already, stay as they are.

const spaces: RestoreSpaces = { bySubscription: { 'sub-a': ['main', 'work'], 'sub-b': ['other'] } }
const atlas = (skills: RestoreAgent['skills']): RestoreAgent => ({ id: 'atlas', skills, spaces: ['main', 'work'] })
const sachi = (skills: RestoreAgent['skills']): RestoreAgent => ({ id: 'sachi', skills, spaces: ['life'] })
const fromAgent = (agent: string, name: string, content = `c-${name}`): RestoreCandidate =>
  ({ name, path: `/home/agents/${agent}/claude-config/skills/${name}`, source: { kind: 'agent', agent }, content })
const fromSub = (subscription: string, name: string, content = `c-${name}`): RestoreCandidate =>
  ({ name, path: `/home/subscriptions/${subscription}/claude-config/skills/${name}`, source: { kind: 'subscription', subscription }, content })
const fromHome = (name: string, content = `c-${name}`): RestoreCandidate =>
  ({ name, path: `/home/claude-config/skills/${name}`, source: { kind: 'home' }, content })
const plan = (found: RestoreCandidate[], agents: RestoreAgent[], library: Record<string, string> = {}, state: SpaceSkills = emptySpaceSkills()) =>
  restorePlan(found, agents, spaces, library, state)

describe('the switches of an agent\'s skills', () => {
  it('"all": every skill in its folder is on in its spaces, not in new ones', () => {
    const result = plan([fromAgent('atlas', 'deploy'), fromAgent('atlas', 'review')], [atlas('all')])
    expect(result.adopt.map((one) => one.name)).toEqual(['deploy', 'review'])
    expect(result.state.skills).toEqual({
      'lib:deploy': { on: ['main', 'work'], newSpaces: false },
      'lib:review': { on: ['main', 'work'], newSpaces: false },
    })
  })

  it('a list: the skills it names are on in its spaces, the others in its folder on nowhere', () => {
    const result = plan([fromAgent('atlas', 'deploy'), fromAgent('atlas', 'review')], [atlas(['review'])])
    expect(result.state.skills).toEqual({
      'lib:deploy': { on: [], newSpaces: false },
      'lib:review': { on: ['main', 'work'], newSpaces: false },
    })
  })

  it('an empty list: none of its skills is on', () => {
    const result = plan([fromAgent('atlas', 'deploy')], [atlas([])])
    expect(result.adopt.map((one) => one.name)).toEqual(['deploy'])
    expect(result.state.skills).toEqual({ 'lib:deploy': { on: [], newSpaces: false } })
  })

  it('two agents with the same skill: one copy, on in the spaces of both', () => {
    const result = plan([fromAgent('atlas', 'invoice'), fromAgent('sachi', 'invoice')], [atlas('all'), sachi(['invoice'])])
    expect(result.adopt.map((one) => one.path)).toEqual(['/home/agents/atlas/claude-config/skills/invoice'])
    expect(result.clashes).toEqual([])
    expect(result.state.skills).toEqual({ 'lib:invoice': { on: ['life', 'main', 'work'], newSpaces: false } })
  })
})

describe('a skill found only in a subscription folder', () => {
  it('is on in the spaces on that subscription, and its copy there gives way to the link', () => {
    const copy = fromSub('sub-b', 'notes')
    const result = plan([copy], [])
    expect(result.adopt).toEqual([copy])
    expect(result.relink).toEqual([copy])
    expect(result.state.skills).toEqual({ 'lib:notes': { on: ['other'], newSpaces: false } })
  })

  it('found in an agent\'s folder too, follows the agent: the copy gives no spaces of its own and gives way to the link', () => {
    const own = fromAgent('atlas', 'deploy')
    const copy = fromSub('sub-b', 'deploy')
    const result = plan([own, copy], [atlas('all')])
    expect(result.adopt).toEqual([own])
    expect(result.relink).toEqual([copy])
    expect(result.state.skills).toEqual({ 'lib:deploy': { on: ['main', 'work'], newSpaces: false } })
  })

  it('found in an agent\'s folder that does not have it on: on nowhere, the copy\'s subscription gives nothing', () => {
    const result = plan([fromAgent('atlas', 'deploy'), fromSub('sub-b', 'deploy')], [atlas([])])
    expect(result.state.skills).toEqual({ 'lib:deploy': { on: [], newSpaces: false } })
  })

  it('different from an agent\'s: the agent\'s version is kept, the copy is a clash and stays', () => {
    const own = fromAgent('atlas', 'deploy', 'atlas')
    const copy = fromSub('sub-b', 'deploy', 'stopgap')
    const result = plan([own, copy], [atlas('all')])
    expect(result.adopt).toEqual([own])
    expect(result.relink).toEqual([])
    expect(result.clashes).toEqual([{ name: 'deploy', kept: own.path, left: copy.path }])
    expect(result.state.skills).toEqual({ 'lib:deploy': { on: ['main', 'work'], newSpaces: false } })
  })
})

describe('a skill of the old home folder', () => {
  it('is on everywhere and in new spaces: no record', () => {
    const result = plan([fromHome('handy')], [])
    expect(result.adopt.map((one) => one.name)).toEqual(['handy'])
    expect(result.relink).toEqual([])
    expect(result.state.skills).toEqual({})
  })
})

describe('a clash', () => {
  it('keeps the first of a name and reports the other, whose agent does not get it on', () => {
    const result = plan([fromAgent('atlas', 'invoice', 'one'), fromAgent('sachi', 'invoice', 'two')], [atlas('all'), sachi('all')])
    expect(result.adopt.map((one) => one.path)).toEqual(['/home/agents/atlas/claude-config/skills/invoice'])
    expect(result.clashes).toEqual([{ name: 'invoice', kept: '/home/agents/atlas/claude-config/skills/invoice', left: '/home/agents/sachi/claude-config/skills/invoice' }])
    expect(result.state.skills).toEqual({ 'lib:invoice': { on: ['main', 'work'], newSpaces: false } })
  })

  it('with what the library holds: the library keeps its skill, the copy in a subscription folder stays', () => {
    const result = plan([fromSub('sub-a', 'review', 'mine')], [], { review: 'theirs' })
    expect(result.adopt).toEqual([])
    expect(result.relink).toEqual([])
    expect(result.clashes).toEqual([{ name: 'review', kept: 'the library', left: '/home/subscriptions/sub-a/claude-config/skills/review' }])
    expect(result.state.skills).toEqual({})
  })

  it('is none for a copy identical to the library\'s: it gives way to its link, and the skill keeps its switches', () => {
    const result = plan([fromSub('sub-a', 'review', 'same')], [], { review: 'same' })
    expect(result.adopt).toEqual([])
    expect(result.clashes).toEqual([])
    expect(result.relink.map((one) => one.name)).toEqual(['review'])
    expect(result.state.skills).toEqual({})
  })
})

describe('what stays', () => {
  it('a record there is already', () => {
    const before: SpaceSkills = { ...emptySpaceSkills(), skills: { 'lib:deploy': { on: ['life'], newSpaces: true } } }
    const result = plan([fromAgent('atlas', 'deploy')], [atlas('all')], {}, before)
    expect(result.state.skills).toEqual({ 'lib:deploy': { on: ['life'], newSpaces: true } })
  })

  it('a name outside the rule: skipped, never adopted', () => {
    const result = plan([fromAgent('atlas', 'bad name'), fromAgent('atlas', 'ok')], [atlas('all')])
    expect(result.adopt.map((one) => one.name)).toEqual(['ok'])
    expect(result.skipped).toEqual(['/home/agents/atlas/claude-config/skills/bad name'])
  })

  it('marks the step done once', () => {
    const done = restoreDone(emptySpaceSkills())
    expect(done.done).toEqual([RESTORE_STEP])
    expect(restoreDone(done)).toBe(done)
  })
})
