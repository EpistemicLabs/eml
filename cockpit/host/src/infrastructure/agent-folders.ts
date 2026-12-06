import * as fs from 'node:fs'
import * as path from 'node:path'
import { AGENTS_DIR } from '../paths.js'

/**
 * An agent's folders on disk (domain/agent-runtime.ts): its own folder under the home, made owner-only, and
 * whether a folder or file its runtime names is there right now. Nothing here makes a config folder: a missing one
 * stays missing and the agent's sessions say so.
 */

/** <home>/agents/<agent id>/: the record and the MCP file. */
export const agentDir = (agentId: string) => path.join(AGENTS_DIR, agentId)

/**
 * The temp folder of an agent without a runtime of its own ('home', agent-runtime.ts): the one a record of its own
 * names (domain/agent-runtime.ts newAgentRecord), inside the agent's folder. An own runtime's is the one its record names.
 */
export const agentTempDir = (agentId: string) => path.join(agentDir(agentId), 'tmp')

/** Make a temp folder, owner-only; one that is there already becomes owner-only too. */
export function makeTempDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
}

/** Make the agent's own folder, owner-only, when it is not there. */
export function makeAgentDir(agentId: string): void {
  fs.mkdirSync(agentDir(agentId), { recursive: true, mode: 0o700 })
}

/**
 * Whether an agent's folder is taken: there with anything in it but its temp folder. A session of an agent without a
 * record makes that temp folder (agentTempDir); a new agent with the id takes the folder and keeps it.
 */
export function agentDirTaken(agentId: string): boolean {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(agentDir(agentId), { withFileTypes: true })
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT'
  }
  return !entries.every((entry) => entry.name === path.basename(agentTempDir(agentId)) && entry.isDirectory())
}

/** Whether a folder or file is there now; asked again before every launch, since it can go at any time. */
export function isPresent(file: string): boolean {
  return fs.existsSync(file)
}

/** Make the folders a new agent's record names (its config folder per agent CLI and its temp folder), owner-only. */
export function makeAgentFolders(record: { agentId: string; tempDir: string; harnesses: Partial<Record<string, { configDir: string }>> }): void {
  makeAgentDir(record.agentId)
  fs.chmodSync(agentDir(record.agentId), 0o700)
  const folders = [...Object.values(record.harnesses).flatMap((h) => (h ? [h.configDir] : [])), record.tempDir]
  for (const folder of folders) {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    fs.chmodSync(folder, 0o700)
  }
}

/** Remove an agent's own folder with everything in it (a new agent taken back). */
export function removeAgentDir(agentId: string): void {
  fs.rmSync(agentDir(agentId), { recursive: true, force: true })
}
