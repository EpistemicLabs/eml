import type * as http from 'node:http'
import type { SpaceSkillService } from './application/space-skills.js'
import type { SkillCatalogueEntry, SkillLock } from './domain/skill-catalogue.js'

/**
 * The skills per space (application/space-skills.ts) for Settings › Skills:
 *
 *   GET   /api/v1/skills/catalogue            → { spaces: [{ id, name }], entries, checkedAt, checking }: every skill as
 *         one entry with its group and, per space, its state (domain/skill-catalogue.ts). What the Claude folders and
 *         the projects bring is answered from what was read at checkedAt; Check again reads it anew, `checking` while
 *         it runs.
 *   PATCH /api/v1/skills/catalogue  { space, skill, enabled } → the same answer: the skill on or off in that space, its
 *         next session starts with it
 *   PATCH /api/v1/skills/new-spaces { skill, enabled } → the same answer: whether a space made later gets it on
 *   POST  /api/v1/skills/check                 → 202: the Claude folders and the projects read again in the background,
 *         and every open space's files written again
 *
 * Refusals carry a code: BAD_REQUEST 400, SPACE_UNKNOWN 404, SKILL_UNKNOWN 404 (no such entry, or a project's skill in
 * a space the project is not in), LOCKED 409 (an EML skill, a plugin's skill, a Claude Code plugin).
 */

type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>

export interface SkillsApiDeps {
  skills: Pick<SpaceSkillService, 'catalogue' | 'set' | 'setNewSpaces' | 'checkAgain'>
}

const LOCKED: Record<SkillLock, string> = {
  'always-on': 'An EML skill is always on.',
  'follows-plugin': 'A plugin\'s skill goes with its plugin.',
  later: 'Claude Code plugins are switched per space in a later release.',
}

export async function handleSkillsApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: SkillsApiDeps,
  url: URL,
  method: string,
  json: Json,
  readJson: ReadJson,
): Promise<boolean> {
  const { pathname } = url
  if (!pathname.startsWith('/api/v1/skills/')) return false
  const refuse = (status: number, code: string, message: string) => { json(res, status, { error: { code, message } }); return true }
  /** The catalogue's entry for a switch, or the refusal sent. */
  const switchable = (entries: SkillCatalogueEntry[], skill: string): SkillCatalogueEntry | null => {
    const entry = entries.find((one) => one.id === skill)
    if (!entry) { refuse(404, 'SKILL_UNKNOWN', 'no such skill in the catalogue'); return null }
    if (entry.locked) { refuse(409, 'LOCKED', LOCKED[entry.locked]); return null }
    return entry
  }

  if (pathname === '/api/v1/skills/catalogue' && method === 'GET') {
    json(res, 200, await deps.skills.catalogue())
    return true
  }
  if (pathname === '/api/v1/skills/catalogue' && method === 'PATCH') {
    const body = await readJson(req)
    const { space, skill, enabled } = body
    if (typeof space !== 'string' || typeof skill !== 'string' || typeof enabled !== 'boolean') return refuse(400, 'BAD_REQUEST', 'space and skill are strings, enabled a boolean')
    const before = await deps.skills.catalogue()
    if (!before.spaces.some((one) => one.id === space)) return refuse(404, 'SPACE_UNKNOWN', 'no such space')
    const entry = switchable(before.entries, skill)
    if (!entry) return true
    if (!(space in entry.spaces)) return refuse(404, 'SKILL_UNKNOWN', 'this skill is not in that space')
    await deps.skills.set(space, skill, enabled)
    json(res, 200, await deps.skills.catalogue())
    return true
  }
  if (pathname === '/api/v1/skills/new-spaces' && method === 'PATCH') {
    const body = await readJson(req)
    const { skill, enabled } = body
    if (typeof skill !== 'string' || typeof enabled !== 'boolean') return refuse(400, 'BAD_REQUEST', 'skill is a string, enabled a boolean')
    if (!switchable((await deps.skills.catalogue()).entries, skill)) return true
    await deps.skills.setNewSpaces(skill, enabled)
    json(res, 200, await deps.skills.catalogue())
    return true
  }
  if (pathname === '/api/v1/skills/check' && method === 'POST') {
    void deps.skills.checkAgain().catch((err: Error) => process.stderr.write(`[skills] check again: ${err.message}\n`))
    json(res, 202, { checking: true })
    return true
  }
  return false
}
