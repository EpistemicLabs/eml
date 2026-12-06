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
 * The temp folder of an agent without a runtime of its own ('home', agent-runtime.ts): beside where its record will
 * be, so the migration to one keeps it. An own runtime's is the one its record names.
 */
export const agentTempDir = (agentId: string) => path.join(agentDir(agentId), 'tmp')

/** Make the agent's own folder, owner-only, when it is not there. */
export function makeAgentDir(agentId: string): void {
  fs.mkdirSync(agentDir(agentId), { recursive: true, mode: 0o700 })
}

/** Whether a folder or file is there now; asked again before every launch, since it can go at any time. */
export function isPresent(file: string): boolean {
  return fs.existsSync(file)
}
