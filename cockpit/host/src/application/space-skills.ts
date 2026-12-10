import { carryDisabled, offListFor, setNewSpaces, setSkill, spaceCreated, type FoundSkill, type SkillOffLists } from '../domain/space-skills.js'
import { claudePluginsOn, skillCatalogue, type ClaudeFolderSkills, type ClaudePluginState, type LibrarySkill, type ProjectSkill, type SkillCatalogueEntry } from '../domain/skill-catalogue.js'
import type { SkillStore } from '../infrastructure/plugins/skill-store.js'

/** A space as the catalogue reads it: the Claude folder its sessions run in (null: none) and its projects. */
export interface SkillSpace {
  id: string
  name: string
  claudeFolder: string | null
  projects: Array<{ projectId: string; name: string; path: string | null }>
}

/** Where the catalogue's skills come from (the host's: index.ts). */
export interface SkillSources {
  /** The open spaces. */
  spaces(): SkillSpace[]
  /** The library's skills with their descriptions (infrastructure/plugins/skill-library.ts). */
  library(): LibrarySkill[]
  /** What a Claude folder has (infrastructure/plugins/claude-plugin-skills.ts). */
  claudeFolder(dir: string): ClaudeFolderSkills
  /** A project's own skills (infrastructure/plugins/project-skills.ts). */
  projectSkills(project: SkillSpace['projects'][number]): ProjectSkill[]
}

export interface SkillCatalogueAnswer {
  spaces: Array<{ id: string; name: string }>
  entries: SkillCatalogueEntry[]
  /** When the Claude folders and the projects were last read (ISO). */
  checkedAt: string
  /** Check again is reading them now. */
  checking: boolean
}

const NO_SOURCES: SkillSources = { spaces: () => [], library: () => [], claudeFolder: () => ({ synced: [], plugins: [] }), projectSkills: () => [] }

/**
 * The skills per space: the switches (plugins/skills.json) and the off lists that follow from them and from the
 * skills there are (domain/space-skills.ts), and the catalogue of them (domain/skill-catalogue.ts). A change rewrites
 * the space's session files at once (`rewrite`), so its next session starts with it; a session already running keeps
 * what it started with. What a Claude folder and a project bring is read once and kept until "Check again"
 * (checkAgain); the catalogue says when that was and whether Check again is reading.
 */
export class SpaceSkillService {
  /** Rewrites one space's session files with its off lists; false when no such space is open. Set once the spaces are. */
  private rewrite: (spaceId: string, off: SkillOffLists) => boolean = () => false
  private readonly folders = new Map<string, ClaudeFolderSkills>()
  /** A project's id and folder → its skills. */
  private readonly projects = new Map<string, ProjectSkill[]>()
  /** When what is kept was read: null until it is. */
  private checkedAt: Date | null = null
  private checking = false

  constructor(
    private readonly store: SkillStore,
    /** The skills there are now (the library, infrastructure/plugins/skill-library.ts foundInLibrary): read at every call. */
    private readonly found: () => FoundSkill[],
    private readonly sources: SkillSources = NO_SOURCES,
    private readonly now: () => Date = () => new Date(),
  ) {}

  onRewrite(rewrite: (spaceId: string, off: SkillOffLists) => boolean): void {
    this.rewrite = rewrite
  }

  /** The library's skills and the project skills read so far, each with the name its SKILL.md gives. */
  private foundNow(): FoundSkill[] {
    const projects = [...this.projects.values()].flat().map((skill) => ({ id: `project:${skill.projectId}:${skill.name}`, name: skill.skillName }))
    return [...this.found(), ...projects]
  }

  private folderSkills(dir: string): ClaudeFolderSkills {
    const kept = this.folders.get(dir)
    if (kept) return kept
    const read = this.sources.claudeFolder(dir)
    this.folders.set(dir, read)
    return read
  }

  private projectSkills(project: SkillSpace['projects'][number]): ProjectSkill[] {
    const key = `${project.projectId}\n${project.path ?? ''}`
    const kept = this.projects.get(key)
    if (kept) return kept
    const read = this.sources.projectSkills(project)
    this.projects.set(key, read)
    return read
  }

  /** What a space's sessions start with switched off. A broken skills.json throws. */
  async filesFor(spaceId: string): Promise<SkillOffLists> {
    return offListFor(await this.store.read(), this.foundNow(), spaceId)
  }

  /**
   * The Claude Code plugins installed in the Claude folder of an open space, by name@marketplace: whether each loads
   * there (domain/skill-catalogue.ts claudePluginsOn); none for a space without a Claude folder or not open. A broken
   * skills.json throws.
   */
  async claudePluginsIn(spaceId: string): Promise<Record<string, ClaudePluginState>> {
    const folder = this.sources.spaces().find((space) => space.id === spaceId)?.claudeFolder
    if (!folder) return {}
    return claudePluginsOn(await this.store.read(), this.folderSkills(folder), spaceId)
  }

  /** Every skill with its state per open space. A broken skills.json throws. */
  async catalogue(): Promise<SkillCatalogueAnswer> {
    const spaces = this.sources.spaces()
    const folders: Record<string, ClaudeFolderSkills> = {}
    for (const space of spaces) if (space.claudeFolder) folders[space.claudeFolder] = this.folderSkills(space.claudeFolder)
    const projects = new Map<string, ProjectSkill>()
    for (const space of spaces) {
      for (const project of space.projects) for (const skill of this.projectSkills(project)) projects.set(`${skill.projectId}:${skill.name}`, skill)
    }
    this.checkedAt ??= this.now()
    return {
      spaces: spaces.map(({ id, name }) => ({ id, name })),
      checkedAt: this.checkedAt.toISOString(),
      checking: this.checking,
      entries: skillCatalogue({
        state: await this.store.read(),
        library: this.sources.library(),
        spaces: spaces.map((space) => ({ id: space.id, claudeFolder: space.claudeFolder, projects: space.projects.map((project) => project.projectId) })),
        folders,
        projects: [...projects.values()],
        projectNames: Object.fromEntries(spaces.flatMap((space) => space.projects.flatMap((project) => (project.path ? [[project.path, project.name]] : [])))),
      }),
    }
  }

  /**
   * A space made while the cockpit runs: it takes in the skills on in new spaces (domain/space-skills.ts spaceCreated),
   * once, and opens with the off list it has after a restart. A broken skills.json throws.
   */
  async onSpaceCreated(spaceId: string): Promise<SkillOffLists> {
    const state = await this.store.update((current) => spaceCreated(current, spaceId))
    return offListFor(state, this.foundNow(), spaceId)
  }

  /**
   * The skills.disabled a Qwen home kept for every space on it, carried in once per home as skills off everywhere
   * (domain/space-skills.ts carryDisabled); the spaces open now (`spaceIds`) get their files rewritten. Throws when the
   * store cannot be written: the home's list then stays where it is.
   */
  async carryQwenDisabled(qwenHome: string, names: string[], spaceIds: string[]): Promise<void> {
    const state = await this.store.update((current) => carryDisabled(current, `qwen-disabled:${qwenHome}`, names))
    const found = this.foundNow()
    for (const spaceId of spaceIds) this.rewrite(spaceId, offListFor(state, found, spaceId))
  }

  /** Switch a skill on or off in a space (`spaceIds`: every space there is); its next session starts with it. */
  async setSkill(id: string, spaceId: string, on: boolean, spaceIds: string[]): Promise<void> {
    const state = await this.store.update((current) => setSkill(current, id, spaceId, on, spaceIds))
    this.rewrite(spaceId, offListFor(state, this.foundNow(), spaceId))
  }

  /** Switch a skill on or off in one of the open spaces; its next session starts with it. */
  async set(spaceId: string, id: string, on: boolean): Promise<void> {
    await this.setSkill(id, spaceId, on, this.sources.spaces().map((space) => space.id))
  }

  /** Whether a space made later gets the skill on; the open spaces keep theirs, so no file changes. */
  async setNewSpaces(id: string, on: boolean): Promise<void> {
    const spaceIds = this.sources.spaces().map((space) => space.id)
    await this.store.update((current) => setNewSpaces(current, id, on, spaceIds))
  }

  /**
   * The spaces opened at boot: their projects' skills are read, so an off list names a project skill by the name its
   * SKILL.md gives too, and every open space's files are written again with it before its first session.
   */
  async spacesOpened(): Promise<void> {
    await this.readAndRewrite()
  }

  /** "Check again": what the Claude folders and the projects bring is read anew, and every open space's files rewritten. */
  async checkAgain(): Promise<void> {
    this.checking = true
    try {
      this.folders.clear()
      this.projects.clear()
      await this.readAndRewrite()
    } finally {
      this.checking = false
    }
  }

  private async readAndRewrite(): Promise<void> {
    const spaces = this.sources.spaces()
    for (const space of spaces) {
      if (space.claudeFolder) this.folderSkills(space.claudeFolder)
      for (const project of space.projects) this.projectSkills(project)
    }
    this.checkedAt = this.now()
    const state = await this.store.read()
    const found = this.foundNow()
    for (const space of spaces) this.rewrite(space.id, offListFor(state, found, space.id))
  }
}
