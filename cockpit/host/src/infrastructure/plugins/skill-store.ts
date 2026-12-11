import { promises as fs } from 'node:fs'
import { writeOwnerOnly, WriteQueue } from './owner-only-file.js'
import { emptySpaceSkills, spaceSkillsSchema, type SpaceSkills } from '../../domain/space-skills.js'

/**
 * Which skills each space has (domain/space-skills.ts), in <home>/plugins/skills.json, owner-only, beside the plugin
 * state (plugin-store.ts). Writes are atomic and one at a time.
 */
export class SkillStore {
  private readonly writes = new WriteQueue()

  constructor(readonly file: string) {}

  /** The state, or the empty one when there is none yet. A broken file throws: switching from nothing would lose what it held. */
  async read(): Promise<SpaceSkills> {
    let text: string
    try {
      text = await fs.readFile(this.file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return emptySpaceSkills()
      throw err
    }
    return spaceSkillsSchema.parse(JSON.parse(text))
  }

  update(change: (state: SpaceSkills) => SpaceSkills | Promise<SpaceSkills>): Promise<SpaceSkills> {
    return this.writes.run(async () => {
      const next = spaceSkillsSchema.parse(await change(await this.read()))
      await writeOwnerOnly(this.file, `${JSON.stringify(next, null, 2)}\n`)
      return next
    })
  }
}
