import * as fs from 'node:fs'
import * as path from 'node:path'
import { readCockpitConfig, type CockpitConfig } from './config.js'
import { brainForLocalToken } from './brain-info.js'
import type { MigrationReport } from './domain/runtime-migration.js'
import { PROVIDER_IDS } from './domain/agent-provider.js'
import type { RestoreSpaces } from './domain/skill-restore.js'
import { parseSpaceUse } from './domain/space-use.js'
import { agentRuntimeFile } from './infrastructure/agent-records.js'
import { pluginRestoreLines, restoreClaudePlugins } from './infrastructure/plugins/claude-plugin-restore.js'
import { restoreLines, restoreSkills, type RestoreHomeAgent } from './infrastructure/plugins/skill-restore.js'
import type { SkillStore } from './infrastructure/plugins/skill-store.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { AGENTS_DIR, BACKUPS_DIR, COCKPIT_HOME, LIBRARY_DIR } from './paths.js'

/** The fields of a JSON object; none for anything else. */
const fieldsOf = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {})
/** The config folder an entry of a record names ({ configDir }), when it is an absolute path. */
const folderOf = (entry: unknown): string[] => {
  const dir = fieldsOf(entry).configDir
  return typeof dir === 'string' && path.isAbsolute(dir) ? [dir] : []
}

/**
 * The spaces and agents of a home as the skill restore takes them (domain/skill-restore.ts): each space by its brain id
 * (`idOf` its token; one that has none is left out) with the subscriptions it runs on, and each agent of `agentIds` with
 * the spaces bound to it, the `skills` of its agent.json (`rawOf`, read tolerantly: anything but "all" or a list of
 * names counts as "all", as the skills in its folder all loaded), and the config folders, account folders and login its
 * record names, read as tolerantly: each absolute folder path and a login that is a string, whatever else the record
 * holds, so one field that is not valid does not take an agent's folders from it.
 */
export function restoreHomeOf(config: CockpitConfig, agentIds: string[], idOf: (token: string) => string | null, rawOf: (agentId: string) => unknown): { agents: RestoreHomeAgent[]; spaces: RestoreSpaces } {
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
  const agents = agentIds.map((id): RestoreHomeAgent => {
    const raw = fieldsOf(rawOf(id))
    const list = Array.isArray(raw.skills) ? raw.skills.filter((name): name is string => typeof name === 'string') : null
    const harnesses = fieldsOf(raw.harnesses)
    const accounts = fieldsOf(raw.accounts)
    return {
      id,
      skills: list ?? 'all',
      spaces: listed.filter((space) => space.agent === id).map((space) => space.id),
      configDirs: PROVIDER_IDS.flatMap((cli) => folderOf(harnesses[cli])),
      accountDirs: PROVIDER_IDS.flatMap((cli) => Object.values(fieldsOf(accounts[cli])).flatMap(folderOf)),
      login: typeof raw.login === 'string' ? raw.login : null,
    }
  })
  return { agents, spaces: { bySubscription } }
}

const readJson = (file: string): unknown => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

/**
 * At boot, before the spaces open, once the runtime migration is done or not needed (`migration`: its report; null when
 * it could not run): the skills an older cockpit kept in other folders restored into the library, once
 * (infrastructure/plugins/skill-restore.ts), with a snapshot in backups/skills/; then the Claude Code plugins of the
 * same folders carried into the Claude subscription folders, once (infrastructure/plugins/claude-plugin-restore.ts),
 * with a snapshot in backups/claude-plugins/. A carry that fails is logged and tried again at the next start; the skill
 * restore stays. What each did goes to the log.
 */
export async function restoreAtBoot(log: (line: string) => void, migration: Pick<MigrationReport, 'state' | 'problems'> | null, store: SkillStore): Promise<void> {
  if (!migration || !['applied', 'none'].includes(migration.state) || migration.problems.length > 0) return
  const config = await readCockpitConfig()
  if (!config) return
  let agentIds: string[] = []
  try { agentIds = fs.readdirSync(AGENTS_DIR).filter((id) => fs.statSync(path.join(AGENTS_DIR, id)).isDirectory()).sort() } catch { /* no agents */ }
  const home = restoreHomeOf(config, agentIds, (token) => brainForLocalToken(token)?.id ?? null, (id) => readJson(agentRuntimeFile(id)))
  const subscriptions = subscriptionStore.list().map((sub) => ({ id: sub.id, cli: sub.cli }))
  const report = await restoreSkills({
    home: COCKPIT_HOME,
    libraryDir: LIBRARY_DIR,
    backupsDir: path.join(BACKUPS_DIR, 'skills'),
    store,
    subscriptions,
    ...home,
  })
  for (const line of report ? restoreLines(report) : []) log(line)
  try {
    const carried = await restoreClaudePlugins({ home: COCKPIT_HOME, backupsDir: path.join(BACKUPS_DIR, 'claude-plugins'), store, subscriptions, ...home })
    for (const line of carried ? pluginRestoreLines(carried) : []) log(line)
  } catch (err) {
    log(`plugins: not carried yet, again at the next start — ${(err as Error).message}`)
  }
}
