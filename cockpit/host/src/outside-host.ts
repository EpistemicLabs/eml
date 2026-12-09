import { ownRuntimeOf, sessionSpaceOf, type BrainSpace } from './brain-space.js'
import { folderFor } from './domain/folder-set.js'
import type { ClaudeSide } from './domain/plugin-catalogue.js'
import { localServersOf } from './domain/space-plugins.js'
import { isCockpitOwn, OutsideServers, outsideServersPerSpace, type OutsideFolder, type OutsideServer } from './infrastructure/plugins/outside-servers.js'
import type { CatalogueSpace } from './plugins-api.js'
import { readClaudeAccount, type ClaudeAccount } from './infrastructure/providers/claude/login.js'
import { CLAUDE_BIN } from './infrastructure/providers/claude/runtime.js'

/**
 * The host's one reader of Claude Code's own servers (claude.ai connectors, Claude Code plugins' servers, `claude mcp
 * add` ones) per Claude config folder, and its one word for how a space's Claude Code signs in. Whoever needs either
 * (the carry at boot, the plugins API) asks here, so `claude mcp list` runs once per folder and its answer is kept once.
 */

/**
 * The reader of the Claude folder a space's sessions run in: its agent's runtime's folder (the account folder of the
 * browser sign-in it runs on); null for a space without one (infrastructure/plugins/outside-servers.ts
 * outsideServersPerSpace).
 */
export const outsideOfFolder = outsideServersPerSpace((configDir) => new OutsideServers({ bin: CLAUDE_BIN, configDir }))

/**
 * How a space's Claude Code signs in, as its agent's runtime says: on a setup-token or an API without asking Claude
 * Code; on a browser sign-in (or the agent's own sign-in) by what Claude Code reports for the folder it runs in.
 * `folder` is the folder to read in place of that one (a folder the runtime migration moved); a space without an agent
 * of its own runtime, or without a Claude folder, runs no Claude session: none.
 */
export async function claudeSideOf(
  space: Pick<BrainSpace, 'runtime' | 'use'>,
  folder?: string | null,
  readAccount: (folder: string) => Promise<ClaudeAccount | null> = readClaudeAccount,
): Promise<ClaudeSide> {
  const own = ownRuntimeOf(space)
  if (!own) return { kind: 'none' }
  const credential = own.credential ? own.credential('claude') : { kind: 'own' as const }
  if (credential === null) return { kind: 'none' }
  if (credential.kind === 'token') return { kind: 'token' }
  if (credential.kind === 'api') return { kind: 'api' }
  const read = folder ?? own.configDirs.claude
  if (!read) return { kind: 'none' }
  const account = await readAccount(read)
  return { kind: 'account', signedIn: account?.loggedIn === true, label: account?.email ?? null }
}

/** The reader of a space without a Claude folder: it has no servers of Claude Code's own. */
const NO_FOLDER: OutsideFolder & { local(): Record<string, OutsideServer[]> } = {
  peek: () => [],
  known: async () => [],
  forget: () => {},
  checkedAt: null,
  checking: false,
  signIns: async () => ({}),
  installed: () => ({}),
  local: () => ({}),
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
  const own = folder ? withoutOwn(folder, hostOrigin) : NO_FOLDER
  return {
    id: space.id,
    claude: await claudeSideOf(space, folderFor(session, 'claude'), ports.readAccount),
    folder: own,
    local: () => {
      if (!folder) return []
      const onFolder = all.filter((other) => ports.folderOf(sessionSpaceOf(other)) === folder)
      const projectsOf = Object.fromEntries(onFolder.map((other) => [other.id, other.registry.list().flatMap((project) => (project.path ? [project.path] : []))]))
      return localServersOf<OutsideServer>(space.id, own.local(), projectsOf, onFolder.map((other) => other.id))
    },
  }
}
