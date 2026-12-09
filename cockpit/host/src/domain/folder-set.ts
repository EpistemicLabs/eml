import type { ProviderId } from './agent-provider.js'

/**
 * A folder set: one config folder per agent CLI, where that CLI keeps its sign-in, its conversations and the files
 * the cockpit writes for it. An agent's own runtime is one, with folders only for the CLIs it runs with
 * (agent-runtime.ts); an account folder of an agent is one with a folder for its CLI. A provider asks for the set a
 * session runs in.
 *
 * Domain layer: types and rules, no I/O.
 */
export interface FolderSet {
  /** The config folder per agent CLI; a CLI not named here has none in this set. */
  configDirs: Partial<Record<ProviderId, string>>
}

/** Where a space's or a session's files of one CLI live: its runtime's folder for it; null without a runtime or a folder. */
export function folderFor(owner: { runtime: FolderSet | null }, provider: ProviderId): string | null {
  return owner.runtime?.configDirs[provider] ?? null
}
