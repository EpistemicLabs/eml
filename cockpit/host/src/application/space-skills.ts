import { carryDisabled, offListFor, setSkill, spaceCreated, type FoundSkill, type SkillOffLists } from '../domain/space-skills.js'
import type { SkillStore } from '../infrastructure/plugins/skill-store.js'

/**
 * The skills per space: the switches (plugins/skills.json) and the off lists that follow from them and from the
 * skills there are (domain/space-skills.ts). A change rewrites the space's session files at once (`rewrite`), so its
 * next session starts with it; a session already running keeps what it started with.
 */
export class SpaceSkillService {
  /** Rewrites one space's session files with its off lists; false when no such space is open. Set once the spaces are. */
  private rewrite: (spaceId: string, off: SkillOffLists) => boolean = () => false

  constructor(
    private readonly store: SkillStore,
    /** The skills there are now (the library, infrastructure/plugins/skill-library.ts foundInLibrary): read at every call. */
    private readonly found: () => FoundSkill[],
  ) {}

  onRewrite(rewrite: (spaceId: string, off: SkillOffLists) => boolean): void {
    this.rewrite = rewrite
  }

  /** What a space's sessions start with switched off. A broken skills.json throws. */
  async filesFor(spaceId: string): Promise<SkillOffLists> {
    return offListFor(await this.store.read(), this.found(), spaceId)
  }

  /**
   * A space made while the cockpit runs: it takes in the skills on in new spaces (domain/space-skills.ts spaceCreated),
   * once, and opens with the off list it has after a restart. A broken skills.json throws.
   */
  async onSpaceCreated(spaceId: string): Promise<SkillOffLists> {
    const state = await this.store.update((current) => spaceCreated(current, spaceId))
    return offListFor(state, this.found(), spaceId)
  }

  /**
   * The skills.disabled a Qwen home kept for every space on it, carried in once per home as skills off everywhere
   * (domain/space-skills.ts carryDisabled); the spaces open now (`spaceIds`) get their files rewritten. Throws when the
   * store cannot be written: the home's list then stays where it is.
   */
  async carryQwenDisabled(qwenHome: string, names: string[], spaceIds: string[]): Promise<void> {
    const state = await this.store.update((current) => carryDisabled(current, `qwen-disabled:${qwenHome}`, names))
    const found = this.found()
    for (const spaceId of spaceIds) this.rewrite(spaceId, offListFor(state, found, spaceId))
  }

  /** Switch a skill on or off in a space (`spaceIds`: every space there is); its next session starts with it. */
  async setSkill(id: string, spaceId: string, on: boolean, spaceIds: string[]): Promise<void> {
    const state = await this.store.update((current) => setSkill(current, id, spaceId, on, spaceIds))
    this.rewrite(spaceId, offListFor(state, this.found(), spaceId))
  }
}
