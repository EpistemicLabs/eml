import { isSkillName, parseSkillId, type SkillRecord, type SpaceSkills } from './space-skills.js'

/**
 * The one-time restore of the skills an older cockpit kept outside the library: the agents' own skills in their old
 * folders (the folders each agent's record names, agents/<agent>/<cli>-config/skills, those of their account folders
 * and of the logins they were made on), copies made in a subscription folder, and the old home folders'
 * (<home>/<cli>-config/skills, and those of the logins no agent names). Each skill found goes into the library once,
 * the first of its name in that order, so an agent's own version wins over a copy; the restore writes in which spaces
 * it is on. Run once for all of RESTORE_STEPS, by infrastructure/plugins/skill-restore.ts. A home that has only the first
 * step runs it again: it adopts only from the folders the first step did not read, and takes away a record the first
 * step left off everywhere because the agents that had the skill run in no space (`earlier` says what it did).
 *
 * Domain layer: rules only, no I/O.
 */

/** The markers in `done` that say the restore ran: a home is restored when it has all of them; one run writes them all. */
export const RESTORE_STEPS = ['restore:0.28', 'restore:0.28.1'] as const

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
  /** Whether it is in a folder the first step read too: the second step never adopts or relinks it. */
  firstStep: boolean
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

/** What earlier runs of the restore left: out of their journals, and the links they made. */
export interface RestoreEarlier {
  /** The names a finished run copied into the library. */
  adopted: string[]
  /** The ids of the records any run wrote. */
  records: string[]
  /** The paths of skills a run could not read or copy. */
  skipped: string[]
  /** The names a subscription folder the first step read links into the library (its relinks, the link sync's). */
  linked: string[]
}

export interface RestorePlan {
  /** The skills to copy into the library: the first of each name the library does not have. */
  adopt: RestoreCandidate[]
  /** Real folders in a subscription folder that hold what the library will have: each gives way to its link. */
  relink: RestoreCandidate[]
  clashes: RestoreClash[]
  /** Paths of skills whose name breaks the rule (SKILL_NAME_RULE). */
  skipped: string[]
  /**
   * Records an earlier run wrote that are still off everywhere, of a skill the first step's folders hold only in agents'
   * folders, whose agents that had it run in no space: each goes, the skill is on everywhere and in new spaces.
   */
  reopen: Array<{ id: string; name: string }>
  /** The state with a record for each skill adopted that has none, and without those of `reopen`. */
  state: SpaceSkills
}

/** Whether a record has a skill on in no space and in no new one. */
export const isOffEverywhere = (record: SkillRecord): boolean => record.on.length === 0 && !record.newSpaces

/** The spaces a skill adopted from `found` (its copies of the content kept) is on in; null: everywhere and in new ones. */
function spacesOf(found: RestoreCandidate[], agents: RestoreAgent[], spaces: RestoreSpaces): string[] | null {
  if (found.some((one) => one.source.kind === 'home')) return null
  const fromAgents = found.flatMap((one) => (one.source.kind === 'agent' ? [one.source.agent] : []))
  if (fromAgents.length > 0) {
    // An agent had it when its list names it, or is 'all'. A copy in a subscription folder then gives no spaces: such
    // copies were made by hand, and the restore brings back each agent's own state. Agents that had it but run in no
    // space leave it on everywhere: off everywhere, no one would have it.
    const had = agents.filter((agent) => fromAgents.includes(agent.id) && (agent.skills === 'all' || agent.skills.includes(found[0].name)))
    if (had.length === 0) return []
    const on = new Set(had.flatMap((agent) => agent.spaces))
    return on.size === 0 ? null : [...on].sort()
  }
  const on = new Set<string>()
  for (const one of found) if (one.source.kind === 'subscription') for (const space of spaces.bySubscription[one.source.subscription] ?? []) on.add(space)
  return [...on].sort()
}

/**
 * What the restore does with the skills found (`found`, in adoption order) on a library that holds `library` (name →
 * content). The first of a name is adopted; a later one of the same content is the same skill, one of another content
 * a clash (reported, its source gets nothing). A skill the library holds already keeps its switches; one an earlier
 * run adopted that the library no longer holds was removed and is not adopted again. On a home that ran the first
 * step (`state`), nothing is adopted or relinked from a folder that step read, and no skill of a name such a folder
 * holds or links into the library that the library lacks: the user removed it (unless that step could not read or copy
 * it). An adopted skill is on in the spaces of the agents that had it,
 * else in the spaces on the subscriptions whose folder had it, newly made spaces not; one of the old home folder, or
 * whose agents run in no space, is on everywhere. A record there is already stays, but one an earlier run wrote that
 * is still off everywhere goes when the first step's folders hold the skill only in agents' folders and the agents
 * that had it run in no space: that step's mistake, which no switch of the user's leaves. Two switches look the same
 * and go too: a skill the user turned off in every space whose agents have lost all their spaces since, and a Qwen
 * Code skills.disabled entry carried into such a record. Pure.
 */
export function restorePlan(found: RestoreCandidate[], agents: RestoreAgent[], spaces: RestoreSpaces, library: Record<string, string>, state: SpaceSkills, earlier: RestoreEarlier): RestorePlan {
  const plan: RestorePlan = { adopt: [], relink: [], clashes: [], skipped: [], reopen: [], state }
  const kept = new Map<string, { content: string; path: string; adopted: boolean }>(Object.entries(library).map(([name, content]) => [name, { content, path: 'the library', adopted: false }]))
  const same = new Map<string, RestoreCandidate[]>()
  const secondStep = state.done.includes(RESTORE_STEPS[0])
  const removed = new Set(secondStep
    ? [...found.filter((one) => one.firstStep && !earlier.skipped.includes(one.path)).map((one) => one.name), ...earlier.linked].filter((name) => !Object.hasOwn(library, name))
    : [])
  for (const one of found) {
    if (!isSkillName(one.name)) { plan.skipped.push(one.path); continue }
    const first = kept.get(one.name)
    if (!first && (earlier.adopted.includes(one.name) || removed.has(one.name) || (secondStep && one.firstStep))) continue
    if (!first) {
      kept.set(one.name, { content: one.content, path: one.path, adopted: true })
      plan.adopt.push(one)
    } else if (first.content !== one.content) {
      plan.clashes.push({ name: one.name, kept: first.path, left: one.path })
      continue
    }
    same.set(one.name, [...(same.get(one.name) ?? []), one])
    if (one.source.kind === 'subscription' && !(secondStep && one.firstStep)) plan.relink.push(one)
  }
  const records: Record<string, SkillRecord> = {}
  for (const { name } of plan.adopt) {
    const id = `lib:${name}`
    const on = spacesOf(same.get(name) ?? [], agents, spaces)
    if (on && !state.skills[id]) records[id] = { on, newSpaces: false }
  }
  for (const id of earlier.records) {
    const record = state.skills[id]
    const skill = parseSkillId(id)
    if (!record || !isOffEverywhere(record) || skill?.kind !== 'lib' || !Object.hasOwn(library, skill.name)) continue
    const seen = found.filter((one) => one.name === skill.name && one.firstStep)
    if (seen.length > 0 && seen.every((one) => one.source.kind === 'agent') && spacesOf(seen, agents, spaces) === null) plan.reopen.push({ id, name: skill.name })
  }
  const skills = { ...state.skills, ...records }
  for (const { id } of plan.reopen) delete skills[id]
  plan.state = { ...state, skills }
  return plan
}

/** Whether a step of the restore is not done yet. */
export const restorePending = (state: SpaceSkills): boolean => RESTORE_STEPS.some((step) => !state.done.includes(step))

/** The restore marked done, every step. Pure: the same state when it was. */
export function restoreDone(state: SpaceSkills): SpaceSkills {
  const missing = RESTORE_STEPS.filter((step) => !state.done.includes(step))
  return missing.length === 0 ? state : { ...state, done: [...state.done, ...missing] }
}
