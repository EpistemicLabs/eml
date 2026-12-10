import * as fs from 'node:fs'
import * as path from 'node:path'
import { readCockpitConfig, type CockpitConfig } from './config.js'
import { brainForLocalToken } from './brain-info.js'
import type { MigrationReport } from './domain/runtime-migration.js'
import type { RestoreAgent, RestoreSpaces } from './domain/skill-restore.js'
import { parseSpaceUse } from './domain/space-use.js'
import { agentRuntimeFile } from './infrastructure/agent-records.js'
import { restoreLines, restoreSkills } from './infrastructure/plugins/skill-restore.js'
import type { SkillStore } from './infrastructure/plugins/skill-store.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { AGENTS_DIR, BACKUPS_DIR, COCKPIT_HOME, LIBRARY_DIR } from './paths.js'

/**
 * The spaces and agents of a home as the skill restore takes them (domain/skill-restore.ts): each space by its brain id
 * (`idOf` its token; one that has none is left out) with the subscriptions it runs on, and each agent of `agentIds` with
 * the spaces bound to it and the `skills` of its agent.json (`rawOf`, read tolerantly: anything but "all" or a list of
 * names counts as "all", as the skills in its folder all loaded).
 */
export function restoreHomeOf(config: CockpitConfig, agentIds: string[], idOf: (token: string) => string | null, rawOf: (agentId: string) => unknown): { agents: RestoreAgent[]; spaces: RestoreSpaces } {
  const listed = [
    { token: config.token, agent: config.agent ?? null, use: parseSpaceUse(config.mainUse) },
    ...(config.spaces ?? []).map((space) => ({ token: space.token, agent: space.agent ?? null, use: parseSpaceUse(space.use) })),
  ].flatMap((space) => {
    const id = idOf(space.token)
    return id ? [{ ...space, id }] : []
  })
  const bySubscription: Record<string, string[]> = {}
  for (const space of listed) {
    for (const subscription of new Set(Object.values(space.use ?? {}))) {
      if (subscription) bySubscription[subscription] = [...(bySubscription[subscription] ?? []), space.id]
    }
  }
  const agents = agentIds.map((id) => {
    const skills = (rawOf(id) as { skills?: unknown } | null)?.skills
    const list = Array.isArray(skills) ? skills.filter((name): name is string => typeof name === 'string') : null
    return { id, skills: list ?? ('all' as const), spaces: listed.filter((space) => space.agent === id).map((space) => space.id) }
  })
  return { agents, spaces: { all: listed.map((space) => space.id), bySubscription } }
}

const readJson = (file: string): unknown => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

/**
 * At boot, before the spaces open, once the runtime migration is done or not needed (`migration`: its report; null when
 * it could not run): the skills an older cockpit kept in other folders restored into the library, once
 * (infrastructure/plugins/skill-restore.ts), with a snapshot in backups/skills/. What it did goes to the log.
 */
export async function restoreSkillsAtBoot(log: (line: string) => void, migration: Pick<MigrationReport, 'state' | 'problems'> | null, store: SkillStore): Promise<void> {
  if (!migration || !['applied', 'none'].includes(migration.state) || migration.problems.length > 0) return
  const config = await readCockpitConfig()
  if (!config) return
  let agentIds: string[] = []
  try { agentIds = fs.readdirSync(AGENTS_DIR).filter((id) => fs.statSync(path.join(AGENTS_DIR, id)).isDirectory()).sort() } catch { /* no agents */ }
  const home = restoreHomeOf(config, agentIds, (token) => brainForLocalToken(token)?.id ?? null, (id) => readJson(agentRuntimeFile(id)))
  const report = await restoreSkills({
    home: COCKPIT_HOME,
    libraryDir: LIBRARY_DIR,
    backupsDir: path.join(BACKUPS_DIR, 'skills'),
    store,
    subscriptions: subscriptionStore.list().map((sub) => ({ id: sub.id, cli: sub.cli })),
    ...home,
  })
  for (const line of report ? restoreLines(report) : []) log(line)
}
