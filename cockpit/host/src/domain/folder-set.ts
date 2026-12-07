import type { ProviderId } from './agent-provider.js'

/**
 * A folder set: one config folder per agent CLI, where that CLI keeps its sign-in, its conversations and the files
 * the cockpit writes for it. A login is one, with a folder for every CLI (domain/login.ts); an agent's own runtime
 * is one, with folders only for the CLIs it runs with (agent-runtime.ts). A provider asks for the set a session
 * runs in, not which of the two it is.
 *
 * Domain layer: types and rules, no I/O.
 */
export interface FolderSet {
  /** The config folder per agent CLI; a CLI not named here has none in this set. */
  configDirs: Partial<Record<ProviderId, string>>
}

/** The set a space's or a session's files live in: its agent's own runtime when it has one, else its login's. */
export function folderSetOf(owner: { login: FolderSet; runtime?: FolderSet | null }): FolderSet {
  return owner.runtime ?? owner.login
}

/** Where a session's files of one CLI live: its folder in the set it runs in (folderSetOf); null when the set has none. */
export function folderFor(owner: { login: FolderSet; runtime?: FolderSet | null }, provider: ProviderId): string | null {
  return folderSetOf(owner).configDirs[provider] ?? null
}
