import type { LoginTarget, SessionRef } from '../../../domain/agent-provider.js'
import { folderFor, type SessionLogin } from '../../../domain/login.js'
import { CONFIG_DIR } from '../../../paths.js'

/**
 * Which CLAUDE_CONFIG_DIR a call runs in (domain/login.ts): the folder of the
 * agent's own runtime, else the login's. The home login's folder is CONFIG_DIR.
 */

/** The folder of a login; absent is the home login. */
export function loginFolder(login?: SessionLogin | null): string {
  return login?.configDirs.claude ?? CONFIG_DIR
}

/** The folder a space's sessions or sign-in run in; throws with a message for the UI when there is none to use. */
export function targetFolder(target: LoginTarget): string {
  const problem = target.runtime?.problem('claude')
  if (problem) throw new Error(problem)
  const folder = folderFor(target, 'claude')
  if (!folder) throw new Error(`Agent "${target.runtime?.id}" has no config folder for Claude Code.`)
  return folder
}

/** The folder a session's conversation is kept in: its runtime's, else the login it started on; null for a runtime without one. */
export function sessionFolder(session: Pick<SessionRef, 'runtime' | 'login'>): string | null {
  return session.runtime ? session.runtime.configDirs.claude ?? null : loginFolder(session.login)
}
