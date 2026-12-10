import { isOnIn, parseSkillId, type SpaceSkills } from './space-skills.js'

/**
 * The skill catalogue: every skill a space's sessions may load is one row, in its group, with a state in each space.
 * The page reads it as it is; the rules for why a skill is on, off or cannot load there are here.
 *
 *   eml       the EML skills the cockpit ships: always on
 *   library   the skills of the library, linked into every CLI folder: on or off per space, in all three CLIs
 *   synced    the skills claude.ai syncs into a Claude folder: Claude Code only, and only in a space whose Claude folder
 *             has them (its account's)
 *   ccplugin  the Claude Code plugins installed in a Claude folder, each switched on or off per space, followed by its
 *             skills as rows of their own, which go with the plugin (Claude Code cannot switch one skill of a plugin);
 *             off, a plugin takes its skills, commands, hooks and MCP servers with it
 *   project   a project's own .claude/skills, in the spaces it is registered in; Claude Code knows a skill by its name,
 *             so one named like a library skill switches with it there (sameNameAs)
 *
 * Domain layer: rules only, no I/O.
 */

export type SkillGroup = 'eml' | 'library' | 'synced' | 'ccplugin' | 'project'

/**
 * A skill's state in a space: `on` / `off` its switch; `always-on` an EML skill; `with-plugin` / `plugin-off` a
 * plugin's skill, by its plugin's switch; `plugin-off` a plugin its space's Claude folder does not enable too, and its
 * skills: the cockpit never switches on what the folder leaves off; `claude-only` a skill only Claude Code loads, in a
 * space without a Claude folder; `not-in-account` a synced skill the space's Claude folder does not have;
 * `not-installed` a plugin (or its skill) not installed in the space's Claude folder.
 */
export type CellState = 'on' | 'off' | 'always-on' | 'with-plugin' | 'plugin-off' | 'claude-only' | 'not-in-account' | 'not-installed'

/** Why a row cannot be switched: an EML skill, a plugin's skill (its plugin's switch). */
export type SkillLock = 'always-on' | 'follows-plugin'

/** A skill of the library, as infrastructure/plugins/skill-library.ts reads it: `eml:` or `lib:` by the managed marker. */
export interface LibrarySkill {
  id: string
  /** The name its SKILL.md gives, else its folder's. */
  name: string
  description: string | null
}

/**
 * What a Claude folder has: the synced skills by full name, each installed plugin (name@marketplace) with its skills
 * and where Claude Code enables it, which it loads it only then: `enabled` in every session (the folder's own
 * settings), `projects` in sessions working in those project folders (a project or local install their settings enable).
 */
export interface ClaudeFolderSkills {
  synced: string[]
  plugins: ClaudeFolderPlugin[]
}

export interface ClaudeFolderPlugin {
  id: string
  skills: string[]
  enabled: boolean
  projects: string[]
}

/** Whether Claude Code enables a plugin anywhere: in every session of its folder, or in one of its projects. */
export const enabledSomewhere = (plugin: ClaudeFolderPlugin): boolean => plugin.enabled || plugin.projects.length > 0

/** A skill of a project's .claude/skills. */
export interface ProjectSkill {
  projectId: string
  projectName: string
  /** Its folder's name: the id's. */
  name: string
  /** The name its SKILL.md gives, else its folder's. */
  skillName: string
  description: string | null
}

export interface CatalogueSkillSpace {
  id: string
  /** The Claude folder its sessions run in; null: it runs no Claude Code. */
  claudeFolder: string | null
  /** The projects registered in it. */
  projects: string[]
}

export interface CatalogueInput {
  state: SpaceSkills
  library: LibrarySkill[]
  spaces: CatalogueSkillSpace[]
  /** Claude folder → what it has. */
  folders: Record<string, ClaudeFolderSkills>
  projects: ProjectSkill[]
  /** A project folder → the name its project has in a space; a folder without one is named by its last part. */
  projectNames: Record<string, string>
}

export interface SkillCatalogueEntry {
  /** The skill id (domain/space-skills.ts); a plugin's skill: `ccplugin:<plugin>:<skill>`. */
  id: string
  name: string
  description: string | null
  group: SkillGroup
  /** A plugin's skill: the plugin's row. */
  parent: string | null
  locked: SkillLock | null
  /** A space made later gets it on. */
  newSpaces: boolean
  project: { id: string; name: string } | null
  /** A project skill named like a library skill: that skill's id. */
  sameNameAs: string | null
  /**
   * A Claude Code plugin no space's Claude folder enables in every session: the projects whose own settings enable it,
   * by name, where it loads; empty for every other row.
   */
  onlyInProjects: string[]
  /** Per space it is in scope in (a project's: the spaces it is registered in). */
  spaces: Record<string, CellState>
}

/**
 * Whether a Claude Code plugin loads in a space: `on` it does; `switched-off` its switch in Settings › Skills is off
 * there; `not-enabled` the space's Claude folder enables it nowhere, whatever its switch.
 */
export type ClaudePluginState = 'on' | 'switched-off' | 'not-enabled'

/** The Claude Code plugins a space's Claude folder installed, by name@marketplace, each with whether it loads there. */
export function claudePluginsOn(state: SpaceSkills, folder: ClaudeFolderSkills, spaceId: string): Record<string, ClaudePluginState> {
  return Object.fromEntries(folder.plugins.map((plugin): [string, ClaudePluginState] => {
    if (!enabledSomewhere(plugin)) return [plugin.id, 'not-enabled']
    return [plugin.id, isOnIn(state, `ccplugin:${plugin.id}`, spaceId) ? 'on' : 'switched-off']
  }))
}

/** A project folder's name: the one its project has, else the folder's last part. */
const projectNameOf = (folder: string, names: Record<string, string>): string => names[folder] ?? folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder

/** A plugin's skill's row id. */
export const pluginSkillId = (plugin: string, skill: string): string => `ccplugin:${plugin}:${skill}`

export function skillCatalogue(input: CatalogueInput): SkillCatalogueEntry[] {
  const { state, spaces } = input
  const newSpacesOf = (id: string) => state.skills[id]?.newSpaces ?? true
  const cells = (state: (space: CatalogueSkillSpace) => CellState, among: CatalogueSkillSpace[] = spaces) =>
    Object.fromEntries(among.map((space) => [space.id, state(space)]))
  const switched = (id: string) => (space: CatalogueSkillSpace): CellState => (isOnIn(state, id, space.id) ? 'on' : 'off')
  const row = (entry: Omit<SkillCatalogueEntry, 'parent' | 'locked' | 'newSpaces' | 'project' | 'sameNameAs' | 'onlyInProjects'> & Partial<SkillCatalogueEntry>): SkillCatalogueEntry =>
    ({ parent: null, locked: null, newSpaces: newSpacesOf(entry.id), project: null, sameNameAs: null, onlyInProjects: [], ...entry })
  const folderOf = (space: CatalogueSkillSpace) => (space.claudeFolder ? input.folders[space.claudeFolder] ?? { synced: [], plugins: [] } : null)

  const library = input.library.flatMap((skill) => {
    const kind = parseSkillId(skill.id)?.kind
    if (kind === 'eml') return [row({ ...skill, group: 'eml', locked: 'always-on', newSpaces: true, spaces: cells(() => 'always-on') })]
    return kind === 'lib' ? [row({ ...skill, group: 'library', spaces: cells(switched(skill.id)) })] : []
  })
  const emlRows = library.filter((entry) => entry.group === 'eml')
  const libRows = library.filter((entry) => entry.group === 'library')

  const folders = Object.values(input.folders)
  const synced = [...new Set(folders.flatMap((folder) => folder.synced))].sort().map((name) => {
    const id = `synced:${name}`
    return row({ id, name, description: null, group: 'synced', spaces: cells((space) => {
      const folder = folderOf(space)
      if (!folder) return 'claude-only'
      return folder.synced.includes(name) ? switched(id)(space) : 'not-in-account'
    }) })
  })

  const pluginSkills = new Map<string, Set<string>>()
  for (const folder of folders) for (const plugin of folder.plugins) {
    const skills = pluginSkills.get(plugin.id) ?? new Set<string>()
    for (const skill of plugin.skills) skills.add(skill)
    pluginSkills.set(plugin.id, skills)
  }
  const pluginCell = (space: CatalogueSkillSpace, plugin: string): CellState => {
    const folder = folderOf(space)
    if (!folder) return 'claude-only'
    const installed = folder.plugins.find((one) => one.id === plugin)
    if (!installed) return 'not-installed'
    return enabledSomewhere(installed) ? switched(`ccplugin:${plugin}`)(space) : 'plugin-off'
  }
  const onlyInProjects = (plugin: string): string[] => {
    const installs = folders.flatMap((folder) => folder.plugins.filter((one) => one.id === plugin))
    if (installs.some((one) => one.enabled)) return []
    return [...new Set(installs.flatMap((one) => one.projects).map((folder) => projectNameOf(folder, input.projectNames)))].sort((a, b) => a.localeCompare(b))
  }
  const childCell = (pluginState: CellState): CellState => (pluginState === 'on' ? 'with-plugin' : pluginState === 'off' ? 'plugin-off' : pluginState)
  const plugins = [...pluginSkills.keys()].sort().flatMap((plugin) => {
    const id = `ccplugin:${plugin}`
    const pluginRow = row({ id, name: plugin, description: null, group: 'ccplugin', onlyInProjects: onlyInProjects(plugin), spaces: cells((space) => pluginCell(space, plugin)) })
    const children = [...(pluginSkills.get(plugin) ?? [])].sort().map((skill) => row({
      id: pluginSkillId(plugin, skill), name: skill, description: null, group: 'ccplugin', parent: id, locked: 'follows-plugin', newSpaces: newSpacesOf(id),
      spaces: cells((space) => childCell(pluginCell(space, plugin))),
    }))
    return [pluginRow, ...children]
  })

  const projects = input.projects.map((skill) => {
    const id = `project:${skill.projectId}:${skill.name}`
    const names = new Set([skill.name, skill.skillName])
    const twin = input.library.find((lib) => parseSkillId(lib.id)?.kind === 'lib' && (names.has(lib.name) || names.has(lib.id.slice('lib:'.length))))
    const inScope = spaces.filter((space) => space.projects.includes(skill.projectId))
    return row({
      id, name: skill.skillName, description: skill.description, group: 'project', project: { id: skill.projectId, name: skill.projectName }, sameNameAs: twin?.id ?? null,
      spaces: cells((space) => (space.claudeFolder ? switched(id)(space) : 'claude-only'), inScope),
    })
  })

  return [...emlRows, ...libRows, ...synced, ...plugins, ...projects]
}
