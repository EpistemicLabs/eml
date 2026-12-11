import { describe, it, expect } from 'vitest'
import { RESTORE_STEPS, isOffEverywhere, restorePending, restorePlan, restoreDone, type RestoreAgent, type RestoreCandidate, type RestoreEarlier, type RestoreSpaces } from '../src/domain/skill-restore.js'
import { emptySpaceSkills, type SpaceSkills } from '../src/domain/space-skills.js'

// The one-time restore of the skills an older cockpit kept in other folders (domain/skill-restore.ts): which of the
// skills found go into the library (the first of each name; an identical copy is no clash), which copies in a
// subscription folder give way to their link, and in which spaces each adopted skill is on. A skill the library has
// already, and a record there is already, stay as they are. A second step adopts only from folders the first never
// read, and takes away a record the first run left off everywhere though the agents that had it run in no space;
// never a switch the user made, never a skill the user removed.

const spaces: RestoreSpaces = { bySubscription: { 'sub-a': ['main', 'work'], 'sub-b': ['other'] } }
const atlas = (skills: RestoreAgent['skills']): RestoreAgent => ({ id: 'atlas', skills, spaces: ['main', 'work'] })
const sachi = (skills: RestoreAgent['skills']): RestoreAgent => ({ id: 'sachi', skills, spaces: ['life'] })
const fromAgent = (agent: string, name: string, content = `c-${name}`): RestoreCandidate =>
  ({ name, path: `/home/agents/${agent}/claude-config/skills/${name}`, source: { kind: 'agent', agent }, content, firstStep: true })
const fromSub = (subscription: string, name: string, content = `c-${name}`): RestoreCandidate =>
  ({ name, path: `/home/subscriptions/${subscription}/claude-config/skills/${name}`, source: { kind: 'subscription', subscription }, content, firstStep: true })
const fromHome = (name: string, content = `c-${name}`): RestoreCandidate =>
  ({ name, path: `/home/claude-config/skills/${name}`, source: { kind: 'home' }, content, firstStep: true })
const fromLogin = (agent: string, name: string, content = `c-${name}`): RestoreCandidate =>
  ({ name, path: `/home/logins/work/claude-config/skills/${name}`, source: { kind: 'agent', agent }, content, firstStep: false })
const fromCodex = (agent: string, name: string, content = `c-${name}`): RestoreCandidate =>
  ({ name, path: `/home/agents/${agent}/codex-config/skills/${name}`, source: { kind: 'agent', agent }, content, firstStep: false })
const ranFirstStep: SpaceSkills = { ...emptySpaceSkills(), done: ['restore:0.28'] }
const nothingEarlier: RestoreEarlier = { adopted: [], records: [], skipped: [], linked: [] }
const plan = (found: RestoreCandidate[], agents: RestoreAgent[], library: Record<string, string> = {}, state: SpaceSkills = emptySpaceSkills(), earlier = nothingEarlier) =>
  restorePlan(found, agents, spaces, library, state, earlier)
const ebisu = (skills: RestoreAgent['skills'], ebisuSpaces: string[] = []): RestoreAgent => ({ id: 'ebisu', skills, spaces: ebisuSpaces })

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

  it('"all" of an agent in no space: adopted, on everywhere and in new spaces (no record)', () => {
    const result = plan([fromAgent('ebisu', 'deploy')], [ebisu('all')])
    expect(result.adopt.map((one) => one.name)).toEqual(['deploy'])
    expect(result.state.skills).toEqual({})
  })

  it('a list of an agent in no space that leaves the skill out: on nowhere', () => {
    const result = plan([fromAgent('ebisu', 'deploy')], [ebisu(['review'])])
    expect(result.adopt.map((one) => one.name)).toEqual(['deploy'])
    expect(result.state.skills).toEqual({ 'lib:deploy': { on: [], newSpaces: false } })
  })

  it('two agents had it, one of them in no space: on in the other\'s spaces', () => {
    const result = plan([fromAgent('ebisu', 'invoice'), fromAgent('sachi', 'invoice')], [ebisu('all'), sachi('all')])
    expect(result.state.skills).toEqual({ 'lib:invoice': { on: ['life'], newSpaces: false } })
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

  it('is on everywhere even when an agent that has it too leaves it out of its list', () => {
    const result = plan([fromAgent('atlas', 'handy', 'same'), fromHome('handy', 'same')], [atlas([])])
    expect(result.adopt.map((one) => one.source.kind)).toEqual(['agent'])
    expect(result.state.skills).toEqual({})
  })
})

describe('the second step, on a home that ran the first', () => {
  it('adopts from a folder the first step never read', () => {
    const result = plan([fromLogin('atlas', 'report')], [atlas('all')], {}, ranFirstStep)
    expect(result.adopt.map((one) => one.name)).toEqual(['report'])
    expect(result.state.skills['lib:report']).toEqual({ on: ['main', 'work'], newSpaces: false })
  })

  it('never adopts nor relinks from a folder the first step read: the library lacks it because the user removed it', () => {
    const result = plan([fromAgent('atlas', 'notes'), fromSub('sub-a', 'mine'), fromHome('handy')], [atlas('all')], {}, ranFirstStep)
    expect(result.adopt).toEqual([])
    expect(result.relink).toEqual([])
    expect(result.state.skills).toEqual({})
  })

  it('takes a name the first step\'s folders hold as removed, though a new folder holds it too', () => {
    const result = plan([fromLogin('atlas', 'notes', 'new'), fromAgent('atlas', 'notes', 'old')], [atlas('all')], {}, ranFirstStep)
    expect(result.adopt).toEqual([])
    expect(result.clashes).toEqual([])
  })

  it('takes a name a subscription folder links into the library as removed when the library lacks it', () => {
    const result = plan([fromLogin('atlas', 'notes')], [atlas('all')], {}, ranFirstStep, { ...nothingEarlier, linked: ['notes'] })
    expect(result.adopt).toEqual([])
  })

  it('adopts a name the first step could not read or copy from a folder it never read', () => {
    const skipped = fromAgent('atlas', 'notes', 'one')
    const result = plan([skipped, fromCodex('atlas', 'notes', 'one')], [atlas('all')], {}, ranFirstStep, { ...nothingEarlier, skipped: [skipped.path] })
    expect(result.adopt.map((one) => one.path)).toEqual(['/home/agents/atlas/codex-config/skills/notes'])
    expect(result.state.skills['lib:notes']).toEqual({ on: ['main', 'work'], newSpaces: false })
  })

  it('still reads the first step\'s folders for clashes', () => {
    const result = plan([fromAgent('atlas', 'deploy', 'mine')], [atlas('all')], { deploy: 'theirs' }, ranFirstStep)
    expect(result.clashes).toEqual([{ name: 'deploy', kept: 'the library', left: '/home/agents/atlas/claude-config/skills/deploy' }])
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

  it('a name an earlier run adopted that the library no longer has: the user removed it, it is not adopted again', () => {
    const result = plan([fromAgent('atlas', 'deploy'), fromSub('sub-a', 'deploy'), fromAgent('atlas', 'review')], [atlas('all')], {}, emptySpaceSkills(), { ...nothingEarlier, adopted: ['deploy'], records: ['lib:deploy'] })
    expect(result.adopt.map((one) => one.name)).toEqual(['review'])
    expect(result.relink).toEqual([])
    expect(result.clashes).toEqual([])
    expect(result.state.skills).toEqual({ 'lib:review': { on: ['main', 'work'], newSpaces: false } })
  })
})

describe('a record an earlier run left off everywhere', () => {
  const offEverywhere = { on: [], newSpaces: false }
  const earlier: RestoreEarlier = { ...nothingEarlier, adopted: ['deploy'], records: ['lib:deploy'] }
  const before: SpaceSkills = { ...ranFirstStep, skills: { 'lib:deploy': offEverywhere } }
  const reopened = (agents: RestoreAgent[], state = before, given = earlier, more: RestoreCandidate[] = []) =>
    plan([fromAgent('ebisu', 'deploy', 'same'), ...more], agents, { deploy: 'same' }, state, given)

  it('of an agent with "all" in no space (the first run\'s mistake): the record goes, the skill is on everywhere', () => {
    const result = reopened([ebisu('all')])
    expect(result.adopt).toEqual([])
    expect(result.reopen).toEqual([{ id: 'lib:deploy', name: 'deploy' }])
    expect(result.state.skills).toEqual({})
  })

  it('decided from the first step\'s folders alone: a copy in a folder it never read by an agent in no space opens nothing', () => {
    const result = plan([fromCodex('ebisu', 'deploy', 'same')], [ebisu('all')], { deploy: 'same' }, before, earlier)
    expect(result.reopen).toEqual([])
    expect(result.state.skills).toEqual({ 'lib:deploy': offEverywhere })
  })

  it('of an agent that has spaces: the user turned it off in the last one, it stays off', () => {
    const result = reopened([ebisu('all', ['main'])])
    expect(result.reopen).toEqual([])
    expect(result.state.skills).toEqual({ 'lib:deploy': offEverywhere })
  })

  it('of a skill the old home folder or a login no agent names has too: stays off', () => {
    for (const copy of [fromHome('deploy', 'same'), fromHome('deploy', 'other'), fromSub('sub-a', 'deploy', 'same')]) {
      const result = reopened([ebisu('all')], before, earlier, [copy])
      expect(result.reopen).toEqual([])
      expect(result.state.skills).toEqual({ 'lib:deploy': offEverywhere })
    }
  })

  it('of an agent whose list leaves it out: stays off', () => {
    const result = reopened([ebisu(['review'])])
    expect(result.reopen).toEqual([])
    expect(result.state.skills).toEqual({ 'lib:deploy': offEverywhere })
  })

  it('switched by the user since: stays as the user set it', () => {
    for (const record of [{ on: ['life'], newSpaces: false }, { on: [], newSpaces: true }]) {
      const result = reopened([ebisu('all')], { ...ranFirstStep, skills: { 'lib:deploy': record } })
      expect(result.reopen).toEqual([])
      expect(result.state.skills).toEqual({ 'lib:deploy': record })
    }
  })

  it('that no restore run wrote: stays off', () => {
    const result = reopened([ebisu('all')], before, { ...nothingEarlier, adopted: ['deploy'] })
    expect(result.reopen).toEqual([])
    expect(result.state.skills).toEqual({ 'lib:deploy': offEverywhere })
  })

  it('is off everywhere only with no space and no new spaces', () => {
    expect(isOffEverywhere(offEverywhere)).toBe(true)
    expect(isOffEverywhere({ on: ['life'], newSpaces: false })).toBe(false)
    expect(isOffEverywhere({ on: [], newSpaces: true })).toBe(false)
  })
})

describe('the restore\'s steps', () => {
  it('a home that never ran it gets both steps at once', () => {
    expect(restorePending(emptySpaceSkills())).toBe(true)
    expect(restoreDone(emptySpaceSkills()).done).toEqual(['restore:0.28', 'restore:0.28.1'])
    expect(RESTORE_STEPS).toEqual(['restore:0.28', 'restore:0.28.1'])
  })

  it('a home that ran the first step gets the second', () => {
    const first: SpaceSkills = { ...emptySpaceSkills(), done: ['restore:0.28'] }
    expect(restorePending(first)).toBe(true)
    expect(restoreDone(first).done).toEqual(['restore:0.28', 'restore:0.28.1'])
  })

  it('a home that ran both: nothing pending, the same state', () => {
    const done = restoreDone(emptySpaceSkills())
    expect(restorePending(done)).toBe(false)
    expect(restoreDone(done)).toBe(done)
  })
})
