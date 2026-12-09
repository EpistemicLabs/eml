import { ownRuntimeOf, sessionSpaceOf, type BrainSpace } from './brain-space.js'
import { folderFor } from './domain/folder-set.js'
import type { SessionLogin } from './domain/login.js'
import type { ClaudeSide } from './domain/plugin-catalogue.js'
import { localServersOf } from './domain/space-plugins.js'
import { isCockpitOwn, OutsideServers, outsideServersPerSpace, type OutsideFolder, type OutsideServer } from './infrastructure/plugins/outside-servers.js'
import type { CatalogueSpace } from './plugins-api.js'
import { readClaudeAccount, sessionToken, type ClaudeAccount } from './infrastructure/providers/claude/login.js'
import { CLAUDE_BIN } from './infrastructure/providers/claude/runtime.js'
import { CONFIG_DIR } from './paths.js'

/**
 * The host's one reader of Claude Code's own servers (claude.ai connectors, Claude Code plugins' servers, `claude mcp
 * add` ones) per Claude config folder, and its one word for how a space's Claude Code signs in. Whoever needs either
 * (the carry at boot, the plugins API) asks here, so `claude mcp list` runs once per folder and its answer is kept once.
 */

/** The reader of the Claude folder a space's sessions run in (infrastructure/plugins/outside-servers.ts outsideServersPerSpace). */
export const outsideOfFolder = outsideServersPerSpace(CONFIG_DIR, (configDir) => new OutsideServers({ bin: CLAUDE_BIN, configDir }))

/**
 * How a space's Claude Code signs in. `login` is the login whose Claude folder is read, the space's own unless a
 * login moved by the runtime migration says otherwise. A space on its agent's own runtime signs in as the runtime's
 * credential says; one on its folder's own sign-in (or the home login's setup token) is read from that folder.
 */
export async function claudeSideOf(
  space: Pick<BrainSpace, 'login' | 'runtime' | 'use'>,
  login: SessionLogin = space.login,
  readAccount: (folder: string) => Promise<ClaudeAccount | null> = readClaudeAccount,
): Promise<ClaudeSide> {
  const own = ownRuntimeOf(space)
  const credential = own?.credential ? own.credential('claude') : { kind: 'own' as const }
  if (credential === null) return { kind: 'none' }
  if (credential.kind === 'token') return { kind: 'token' }
  if (credential.kind === 'api') return { kind: 'api' }
  const folder = (space.use && own?.configDirs.claude) || login.configDirs.claude
  if (sessionToken(folder)) return { kind: 'token' }
  const account = await readAccount(folder)
  return { kind: 'account', signedIn: account?.loggedIn === true, label: account?.email ?? null }
}

/** A folder's reader without the cockpit's own servers (its brain, its session tools, its plugins' relay), which no space carries. */
function withoutOwn(folder: OutsideServers, hostOrigin: string): OutsideFolder & { local(): Record<string, OutsideServer[]> } {
  const theirs = (servers: OutsideServer[]) => servers.filter((server) => !isCockpitOwn(server, hostOrigin))
  return {
    peek: () => { const kept = folder.peek(); return kept ? theirs(kept) : null },
    known: async () => { const read = await folder.known(); return read ? theirs(read) : null },
    forget: () => folder.forget(),
    get checkedAt() { return folder.checkedAt },
    get checking() { return folder.checking },
    signIns: () => folder.signIns(),
    installed: () => folder.installed(),
    local: () => Object.fromEntries(Object.entries(folder.local()).map(([project, servers]) => [project, theirs(servers)])),
  }
}

/**
 * A space as the catalogue reads it: how its Claude Code signs in on the folder its sessions run in, that folder's reader
 * (shared with every space on it, the cockpit's own servers left out), and the local-scope servers of the projects
 * that belong to it (a project no space works in belongs to every space on the folder). `all` is every open space.
 */
export async function catalogueSpaceOf(
  space: BrainSpace,
  all: BrainSpace[],
  hostOrigin: string,
  ports: { folderOf: typeof outsideOfFolder; readAccount?: Parameters<typeof claudeSideOf>[2] } = { folderOf: outsideOfFolder },
): Promise<CatalogueSpace> {
  const session = sessionSpaceOf(space)
  const folder = ports.folderOf(session)
  const configDir = folderFor(session, 'claude') ?? CONFIG_DIR
  const login = { ...session.login, configDirs: { ...session.login.configDirs, claude: configDir } }
  const own = withoutOwn(folder, hostOrigin)
  return {
    id: space.id,
    claude: await claudeSideOf(space, login, ports.readAccount),
    folder: own,
    local: () => {
      const onFolder = all.filter((other) => ports.folderOf(sessionSpaceOf(other)) === folder)
      const projectsOf = Object.fromEntries(onFolder.map((other) => [other.id, other.registry.list().flatMap((project) => (project.path ? [project.path] : []))]))
      return localServersOf<OutsideServer>(space.id, own.local(), projectsOf, onFolder.map((other) => other.id))
    },
  }
}
