import * as path from 'node:path'
import type { ProviderId } from './agent-provider.js'

/**
 * An agent's own runtime: its config folder per agent CLI, its login (kept in
 * that folder by the CLI itself), its MCP allowlist and its skill list. `agent`
 * always means the agent (identity, agent brain, agents.ts); this is where its
 * sessions run. An agent without one runs on the home's runtime as always.
 *
 *   <home>/agents/<agent id>/agent.json        the record, free of any one agent CLI's format
 *   <home>/agents/<agent id>/mcp-servers.json  definitions of the allowed MCP servers (chmod 600)
 *   <folder the record names>                  generated files and the CLI's own login
 *
 * The config folder's path is stored in the record and never derived, so moving
 * it is a one-line change. That an agent has a runtime is the `runtime` of its
 * entry in the cockpit config (config.ts), not the presence of a folder: a
 * deleted runtime must stop its sessions, not send them into the shared folder.
 * The runtime follows the agent into every space that binds it.
 *
 * This is the runtime only: who the agent is lives in its brain (agents.ts).
 *
 * This separates context, not access: every agent runs as the same OS user, so
 * one agent's shell can read another agent's folder and login.
 *
 * Domain layer: the record and its rules, no I/O. Reading and writing the files is
 * infrastructure/agent-records.ts; a space's runtime is agent-runtime.ts.
 */

/** agent.json. */
export interface AgentRuntime {
  agentId: string
  /** The MCP servers its sessions get next to the brain. */
  mcpServers: string[]
  /** The skills its sessions get next to the cockpit's managed ones. */
  skills: string[]
  /** Its own temp folder. */
  tempDir: string
  /** What each agent CLI this agent runs with keeps per agent. */
  harnesses: Partial<Record<ProviderId, { configDir: string }>>
  /** Browser control (Claude in Chrome): off unless set. It reaches every site the browser is signed in to. */
  chrome?: boolean
}

/** Also the agent's name in the brain (scope agent.<id>). */
export const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,62}$/
/** The MCP server name of the brain, which the host always adds itself. */
export const BRAIN_MCP_SERVER = 'eml_brain'

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string' && v.length > 0)

/** The record of an agent out of its parsed agent.json (`file` names it in the problem), or what is wrong with it. */
export function parseAgentRecord(raw: unknown, agentId: string, file: string): { record: AgentRuntime } | { problem: string } {
  const parsed = raw as Partial<AgentRuntime>
  if (parsed.agentId !== agentId) return { problem: `${file} names another agent` }
  if (!isStringList(parsed.mcpServers)) return { problem: `${file}: mcpServers must be a list of names` }
  if (!isStringList(parsed.skills)) return { problem: `${file}: skills must be a list of names` }
  if (typeof parsed.tempDir !== 'string' || !path.isAbsolute(parsed.tempDir)) return { problem: `${file}: tempDir must be an absolute path` }
  const harnesses = parsed.harnesses
  if (!harnesses || typeof harnesses !== 'object') return { problem: `${file} names no config folder` }
  if (parsed.chrome !== undefined && typeof parsed.chrome !== 'boolean') return { problem: `${file}: chrome must be true or false` }
  for (const harness of Object.values(harnesses)) {
    if (typeof harness?.configDir !== 'string' || !path.isAbsolute(harness.configDir)) return { problem: `${file}: configDir must be an absolute path` }
  }
  return { record: parsed as AgentRuntime }
}

/** The definitions out of an agent's parsed MCP file (`file` names it in the problem), by name. Values are never part of a message. */
export function parseAgentMcpDefinitions(raw: unknown, file: string): { definitions: Record<string, unknown> } | { problem: string } {
  const servers = (raw as { mcpServers?: unknown }).mcpServers
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return { problem: `its MCP file ${file} has no mcpServers object` }
  return { definitions: servers as Record<string, unknown> }
}

/** The allowed servers out of the definitions; a name without a definition, or one that claims the brain's name, is an error. */
export function allowedMcpServers(allowed: string[], definitions: Record<string, unknown>): Record<string, unknown> {
  const servers: Record<string, unknown> = {}
  for (const name of allowed) {
    if (name === BRAIN_MCP_SERVER) throw new Error(`"${BRAIN_MCP_SERVER}" is the brain's server and cannot be listed`)
    if (!(name in definitions)) throw new Error(`the allowed MCP server "${name}" has no definition in its MCP file`)
    servers[name] = definitions[name]
  }
  return servers
}
