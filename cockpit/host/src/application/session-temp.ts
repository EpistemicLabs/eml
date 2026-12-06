import * as path from 'node:path'
import { folderName, sessionTempEnv } from '../domain/session-temp.js'

/**
 * A session's own temp folder (domain/session-temp.ts) as its process starts: the variables that point it there,
 * with the folder made when it is not there. A session the ledger marked at its first spawn (ownTemp) gets it every
 * time it starts; one the ledger has not recorded yet is starting for the first time and follows the switch, as its
 * record will. Any other session keeps the system temp. The folder's path is never stored: it follows from the root
 * and the session id. A folder the temp cleanup moved to the trash (application/temp-cleanup.ts) comes back when its
 * session starts again.
 */

export interface SessionTempDeps {
  /** The session's ledger entry; undefined before its first spawn is recorded. */
  entry(sessionId: string): { ownTemp?: true } | undefined
  /** Whether new sessions get a folder of their own (agent-temp.json). */
  enabled(): boolean
  /** Where the folders live (Platform.sessionTempRoot). */
  root: string
  /** Make a folder and its parents with this mode; one that exists is left as it is, its files and mode too. */
  makeFolder(dir: string, mode: number): void
  /** When the folder is not there, put back the newest one of it from the cleanup's trash. */
  restore(sessionId: string, folder: string): void
  log(line: string): void
}

export interface SessionTemp {
  /** The variables a session's process gets on top of the others; empty: it uses the system temp. */
  envFor(sessionId: string): Record<string, string>
}

const FOLDER_MODE = 0o700

export function createSessionTemp(deps: SessionTempDeps): SessionTemp {
  return {
    envFor(sessionId) {
      const entry = deps.entry(sessionId)
      if (!(entry ? entry.ownTemp === true : deps.enabled())) return {}
      const name = folderName(sessionId)
      if (!name) {
        deps.log('temp: empty session id; the session uses the system temp')
        return {}
      }
      const dir = path.join(deps.root, name)
      try {
        deps.restore(sessionId, name)
      } catch (err) {
        deps.log(`temp: folder of ${sessionId} not restored from the trash (${err instanceof Error ? err.message : 'unknown error'}); it starts with a new one`)
      }
      // At every start, not only the first: the OS's own temp cleanup (macOS, Windows) may have removed it since.
      try {
        deps.makeFolder(dir, FOLDER_MODE)
      } catch (err) {
        deps.log(`temp: folder of ${sessionId} not made (${err instanceof Error ? err.message : 'unknown error'}); the session uses the system temp`)
        return {}
      }
      return sessionTempEnv(dir)
    },
  }
}
