import type { LoginTarget } from '../../../domain/agent-provider.js'
import { folderFor } from '../../../domain/folder-set.js'

/**
 * Which CLAUDE_CONFIG_DIR a space's sessions or sign-in run in (domain/folder-set.ts
 * folderFor): the folder of the agent's own runtime, else the login's. A
 * session's own conversation is found with folderFor on its SessionRef.
 */

/** The folder a space's sessions or sign-in run in; throws with a message for the UI when there is none to use. */
export function targetFolder(target: LoginTarget): string {
  const problem = target.runtime?.problem('claude')
  if (problem) throw new Error(problem)
  const folder = folderFor(target, 'claude')
  if (!folder) throw new Error(`Agent "${target.runtime?.id}" has no config folder for Claude Code.`)
  return folder
}
