import { isSkillName, type SkillRecord, type SpaceSkills } from './space-skills.js'

/**
 * The one-time restore of the skills an older cockpit kept outside the library: the agents' own skills in their old
 * folders (agents/<agent>/claude-config/skills, and of their account folders), copies made in a subscription folder,
 * and the old home folders' (<home>/<cli>-config/skills). Each skill found goes into the library once, the first of
 * its name in that order, so an agent's own version wins over a copy; the restore writes in which spaces it is on. Run once (RESTORE_STEP in done), by
 * infrastructure/plugins/skill-restore.ts.
 *
 * Domain layer: rules only, no I/O.
 */

export const RESTORE_STEP = 'restore:0.28'

/** Where a skill was found. */
export type RestoreSource =
  | { kind: 'subscription'; subscription: string }
  | { kind: 'agent'; agent: string }
  | { kind: 'home' }

/** A skill folder found, in the order the restore adopts them: agents' folders, subscription folders, the old home's. */
export interface RestoreCandidate {
  /** Its folder name: the library entry's name. */
  name: string
  path: string
  source: RestoreSource
  /** What it holds, to tell an identical copy from a clash: a link's target, or a digest of its files. */
  content: string
}

export interface RestoreAgent {
  id: string
  /** Its agent.json `skills`: the skills of its folder it had. */
  skills: 'all' | string[]
  /** The spaces bound to it. */
  spaces: string[]
}

export interface RestoreSpaces {
  /** Subscription id → the spaces on it, for any CLI. */
  bySubscription: Record<string, string[]>
}

/** Two skills of one name with different content: the first is kept (`kept`: its path, or 'the library'). */
export interface RestoreClash {
  name: string
  kept: string
  left: string
}

export interface RestorePlan {
  /** The skills to copy into the library: the first of each name the library does not have. */
  adopt: RestoreCandidate[]
  /** Real folders in a subscription folder that hold what the library will have: each gives way to its link. */
  relink: RestoreCandidate[]
  clashes: RestoreClash[]
  /** Paths of skills whose name breaks the rule (SKILL_NAME_RULE). */
  skipped: string[]
  /** The state with a record for each skill adopted that has none. */
  state: SpaceSkills
}

/** The spaces a skill adopted from `found` (its copies of the content kept) is on in; null: everywhere and in new ones. */
function spacesOf(found: RestoreCandidate[], agents: RestoreAgent[], spaces: RestoreSpaces): string[] | null {
  if (found.some((one) => one.source.kind === 'home')) return null
  const fromAgents = found.flatMap((one) => (one.source.kind === 'agent' ? [one.source.agent] : []))
  const on = new Set<string>()
  if (fromAgents.length > 0) {
    // An agent had it when its list names it, or is 'all'. A copy in a subscription folder then gives no spaces: such
    // copies were made by hand, and the restore brings back each agent's own state.
    for (const agent of agents) {
      if (!fromAgents.includes(agent.id)) continue
      if (agent.skills === 'all' || agent.skills.includes(found[0].name)) for (const space of agent.spaces) on.add(space)
    }
  } else {
    for (const one of found) if (one.source.kind === 'subscription') for (const space of spaces.bySubscription[one.source.subscription] ?? []) on.add(space)
  }
  return [...on].sort()
}

/**
 * What the restore does with the skills found (`found`, in adoption order) on a library that holds `library` (name →
 * content). The first of a name is adopted; a later one of the same content is the same skill, one of another content
 * a clash (reported, its source gets nothing). A skill the library holds already keeps its switches. An adopted skill
 * is on in the spaces of the agents that had it, else in the spaces on the subscriptions whose folder had it, newly
 * made spaces not; one of the old home folder is on everywhere. A record there is already stays. Pure.
 */
export function restorePlan(found: RestoreCandidate[], agents: RestoreAgent[], spaces: RestoreSpaces, library: Record<string, string>, state: SpaceSkills): RestorePlan {
  const plan: RestorePlan = { adopt: [], relink: [], clashes: [], skipped: [], state }
  const kept = new Map<string, { content: string; path: string; adopted: boolean }>(Object.entries(library).map(([name, content]) => [name, { content, path: 'the library', adopted: false }]))
  const same = new Map<string, RestoreCandidate[]>()
  for (const one of found) {
    if (!isSkillName(one.name)) { plan.skipped.push(one.path); continue }
    const first = kept.get(one.name)
    if (!first) {
      kept.set(one.name, { content: one.content, path: one.path, adopted: true })
      plan.adopt.push(one)
    } else if (first.content !== one.content) {
      plan.clashes.push({ name: one.name, kept: first.path, left: one.path })
      continue
    }
    same.set(one.name, [...(same.get(one.name) ?? []), one])
    if (one.source.kind === 'subscription') plan.relink.push(one)
  }
  const records: Record<string, SkillRecord> = {}
  for (const { name } of plan.adopt) {
    const id = `lib:${name}`
    const on = spacesOf(same.get(name) ?? [], agents, spaces)
    if (on && !state.skills[id]) records[id] = { on, newSpaces: false }
  }
  plan.state = { ...state, skills: { ...state.skills, ...records } }
  return plan
}

/** The restore marked done. Pure: the same state when it was. */
export function restoreDone(state: SpaceSkills): SpaceSkills {
  return state.done.includes(RESTORE_STEP) ? state : { ...state, done: [...state.done, RESTORE_STEP] }
}
