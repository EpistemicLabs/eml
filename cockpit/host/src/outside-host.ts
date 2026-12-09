import { ownRuntimeOf, type BrainSpace } from './brain-space.js'
import type { SessionLogin } from './domain/login.js'
import type { ClaudeSide } from './domain/plugin-catalogue.js'
import { OutsideServers, outsideServersPerSpace } from './infrastructure/plugins/outside-servers.js'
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
