import * as path from 'node:path'
import { z } from 'zod'

/**
 * Which skills each space's sessions load. A skill is known by its id, of one of these kinds:
 *
 *   eml:<name>                       an EML skill the cockpit ships (consolidate, schedule, …): always on
 *   lib:<name>                       a skill of the library (<home>/library/skills/<name>), linked into every CLI folder
 *   synced:<full name>               a skill claude.ai syncs into Claude Code (anthropic-skills:pdf)
 *   ccplugin:<name>@<marketplace>    a Claude Code plugin, with the skills it brings
 *   project:<project id>:<name>      a skill of a project's own .claude/skills
 *
 * A skill without a record is on in every space and in new ones. A record names the spaces it is on in, and whether a
 * new space gets it; in every other space it is off. What is off reaches each agent CLI as its off lists (offListFor):
 * Claude Code's skillOverrides and enabledPlugins in the space's settings.json, Codex's skills.config overrides,
 * Qwen Code's skills.disabled in the space's own system settings file.
 */

/** The name a library skill's folder may have: a letter or digit, then up to 63 of letters, digits, dot, underscore, dash. */
export const SKILL_NAME_RULE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export const isSkillName = (name: string): boolean => SKILL_NAME_RULE.test(name)

/** The skill library of a cockpit home: one folder per skill, linked into each CLI folder (infrastructure/plugins/skill-library.ts). */
export const libraryDirOf = (home: string): string => path.join(home, 'library', 'skills')

export type ParsedSkill =
  | { kind: 'eml' | 'lib'; name: string }
  | { kind: 'synced'; name: string }
  | { kind: 'ccplugin'; plugin: string }
  | { kind: 'project'; projectId: string; name: string }

/** A name from elsewhere (claude.ai, a plugin, a project): no blank, and nothing that splits an id. */
const OUTSIDE_PART = /^[^\s:@]+$/

/** Whether a name from elsewhere (a plugin's skill, a project's) can stand in a skill id. */
export const isOutsideName = (name: string): boolean => OUTSIDE_PART.test(name)

/** What an id names, or null for anything that is not a skill id. */
export function parseSkillId(id: string): ParsedSkill | null {
  const colon = id.indexOf(':')
  if (colon < 0) return null
  const kind = id.slice(0, colon)
  const rest = id.slice(colon + 1)
  switch (kind) {
    case 'eml':
    case 'lib':
      return isSkillName(rest) ? { kind, name: rest } : null
    case 'synced':
      return /^[^\s]+$/.test(rest) ? { kind, name: rest } : null
    case 'ccplugin': {
      const [name, marketplace, ...more] = rest.split('@')
      return more.length === 0 && OUTSIDE_PART.test(name) && marketplace !== undefined && OUTSIDE_PART.test(marketplace) ? { kind, plugin: rest } : null
    }
    case 'project': {
      const last = rest.lastIndexOf(':')
      if (last < 0) return null
      const projectId = rest.slice(0, last)
      const name = rest.slice(last + 1)
      return projectId && /^[^\s]+$/.test(projectId) && OUTSIDE_PART.test(name) ? { kind, projectId, name } : null
    }
    default:
      return null
  }
}

const skillRecordSchema = z.object({
  /** The spaces it is on in; off in every other one. */
  on: z.array(z.string()),
  /** A space made later gets it on. */
  newSpaces: z.boolean(),
})
export type SkillRecord = z.infer<typeof skillRecordSchema>

/**
 * Read tolerantly, written strictly: an id of a kind this cockpit does not know (a later one's) is kept and switches
 * nothing (offListFor skips it), and so is a field it does not know; a switch takes only a valid id (setSkill).
 */
export const spaceSkillsSchema = z.looseObject({
  version: z.literal(1),
  /** Skill id → where it is on; a skill without one is on everywhere. */
  skills: z.record(z.string(), skillRecordSchema).default({}),
  /** One-time steps already taken, so none runs twice. */
  done: z.array(z.string()).default([]),
})
export type SpaceSkills = z.infer<typeof spaceSkillsSchema>

export const emptySpaceSkills = (): SpaceSkills => ({ version: 1, skills: {}, done: [] })

/**
 * A skill that is there, as the caller found it: its id, and the `name` its SKILL.md gives it. Where that differs from
 * the folder name in the id, an agent CLI may know it by either, so both go into the off lists.
 */
export interface FoundSkill {
  id: string
  name: string
}

/** What a space's sessions start with switched off, per agent CLI. */
export interface SkillOffLists {
  claude: {
    /** settings.json skillOverrides: a skill by its name (a synced one by its full name), off. */
    skillOverrides: Record<string, 'off'>
    /** settings.json enabledPlugins: a Claude Code plugin with its skills, off; never written as on. */
    enabledPlugins: Record<string, false>
  }
  /** Codex's skills.config entries, enabled = false. */
  codex: string[]
  /** Qwen Code's skills.disabled. */
  qwen: string[]
}

export const noSkillsOff = (): SkillOffLists => ({ claude: { skillOverrides: {}, enabledPlugins: {} }, codex: [], qwen: [] })

/** The off lists of one space: each skill with a record that leaves the space out, by kind; an EML skill never. */
export function offListFor(state: SpaceSkills, found: FoundSkill[], spaceId: string): SkillOffLists {
  const claudeNames = new Set<string>()
  const plugins = new Set<string>()
  const libNames = new Set<string>()
  for (const [id, record] of Object.entries(state.skills)) {
    if (record.on.includes(spaceId)) continue
    const skill = parseSkillId(id)
    if (!skill) continue
    const names = () => [skill.kind === 'ccplugin' ? skill.plugin : skill.name, ...found.filter((one) => one.id === id).map((one) => one.name)]
    switch (skill.kind) {
      case 'eml': break
      case 'synced': claudeNames.add(skill.name); break
      case 'ccplugin': plugins.add(skill.plugin); break
      case 'lib': for (const name of names()) { claudeNames.add(name); libNames.add(name) } break
      case 'project': for (const name of names()) claudeNames.add(name); break
    }
  }
  const sorted = (names: Set<string>) => [...names].sort()
  return {
    claude: {
      skillOverrides: Object.fromEntries(sorted(claudeNames).map((name) => [name, 'off' as const])),
      enabledPlugins: Object.fromEntries(sorted(plugins).map((plugin) => [plugin, false as const])),
    },
    codex: sorted(libNames),
    qwen: sorted(libNames),
  }
}

/** Whether a skill is on in a space: it has no record, or its record names the space. */
export const isOnIn = (state: SpaceSkills, id: string, spaceId: string): boolean => {
  const record = state.skills[id]
  return !record || record.on.includes(spaceId)
}

/** A skill's record, or the one it has without: on in every space there is and in new ones. */
function recordOf(state: SpaceSkills, id: string, spaceIds: string[]): SkillRecord {
  if (!parseSkillId(id)) throw new Error(`"${id}" is not a skill id`)
  return state.skills[id] ?? { on: [...spaceIds], newSpaces: true }
}

/** The state with `record` for the skill; a record that is on in every space and in new ones is the same as none. */
function withRecord(state: SpaceSkills, id: string, record: SkillRecord, spaceIds: string[]): SpaceSkills {
  const { [id]: _old, ...others } = state.skills
  const everywhere = record.newSpaces && spaceIds.every((spaceId) => record.on.includes(spaceId))
  return { ...state, skills: everywhere ? others : { ...others, [id]: record } }
}

/**
 * Switch a skill on or off in one space, the others (`spaceIds`: every space there is) as they were. An EML skill stays
 * on. Pure: returns the new state.
 */
export function setSkill(state: SpaceSkills, id: string, spaceId: string, on: boolean, spaceIds: string[]): SpaceSkills {
  if (parseSkillId(id)?.kind === 'eml') return state
  const record = recordOf(state, id, spaceIds)
  const spaces = on ? [...new Set([...record.on, spaceId])] : record.on.filter((one) => one !== spaceId)
  return withRecord(state, id, { ...record, on: spaces }, spaceIds)
}

/** Whether a space made later gets the skill on; the spaces there are keep theirs. An EML skill stays on. Pure. */
export function setNewSpaces(state: SpaceSkills, id: string, newSpaces: boolean, spaceIds: string[]): SpaceSkills {
  if (parseSkillId(id)?.kind === 'eml') return state
  return withRecord(state, id, { ...recordOf(state, id, spaceIds), newSpaces }, spaceIds)
}

/** The step a space made later takes once (spaceCreated). */
const createdStep = (spaceId: string) => `space-created:${spaceId}`

/**
 * A space made after the switches: on in it what a new space gets (newSpaces), off what it does not; a skill without a
 * record is on anyway. Once per space, so a switch made in it later stays. Pure: returns the new state, the same one
 * when the space was taken in before.
 */
export function spaceCreated(state: SpaceSkills, spaceId: string): SpaceSkills {
  const step = createdStep(spaceId)
  if (state.done.includes(step)) return state
  const skills = Object.fromEntries(Object.entries(state.skills).map(([id, record]) => [
    id,
    record.newSpaces && !record.on.includes(spaceId) ? { ...record, on: [...record.on, spaceId] } : record,
  ]))
  return { ...state, skills, done: [...state.done, step] }
}

/**
 * An off list an agent CLI kept for every space (Qwen Code's shared skills.disabled) carried in once (`step` in done):
 * each name of the rule becomes a library skill off everywhere and in new spaces, unless it has a record already.
 * Pure: returns the new state, the same one when the step was taken before.
 */
export function carryDisabled(state: SpaceSkills, step: string, names: string[]): SpaceSkills {
  if (state.done.includes(step)) return state
  const skills = { ...state.skills }
  for (const name of names) {
    const id = `lib:${name}`
    if (isSkillName(name) && !skills[id]) skills[id] = { on: [], newSpaces: false }
  }
  return { ...state, skills, done: [...state.done, step] }
}

/**
 * A space given exactly the library skills `chosen` (ids) of those there are (`libraryIds`): those on in it, the
 * library's others off; every other skill with a record (synced, a plugin, a project's) on in it as a new space gets
 * it. An EML skill stays on. Pure.
 */
export function chooseLibrarySkills(state: SpaceSkills, spaceId: string, chosen: string[], libraryIds: string[], spaceIds: string[]): SpaceSkills {
  let next = state
  for (const [id, record] of Object.entries(state.skills)) {
    const kind = parseSkillId(id)?.kind
    if (kind && kind !== 'lib' && kind !== 'eml') next = setSkill(next, id, spaceId, record.newSpaces, spaceIds)
  }
  for (const id of libraryIds) next = setSkill(next, id, spaceId, chosen.includes(id), spaceIds)
  return next
}
