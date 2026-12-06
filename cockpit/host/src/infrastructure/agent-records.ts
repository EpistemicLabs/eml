import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseAgentMcpDefinitions, parseAgentRecord, type AgentRuntime } from '../domain/agent-runtime.js'
import { agentDir, makeAgentDir } from './agent-folders.js'

/**
 * An agent's record (agent.json) and its MCP file (mcp-servers.json) on disk; what they must hold is
 * domain/agent-runtime.ts. Both are owner-only: the MCP file holds the servers' secrets.
 */

export const agentRuntimeFile = (agentId: string) => path.join(agentDir(agentId), 'agent.json')
export const agentMcpFile = (agentId: string) => path.join(agentDir(agentId), 'mcp-servers.json')

/** The record of an agent; throws with what is wrong (the pane shows it). */
export function readAgentRuntime(agentId: string): AgentRuntime {
  const file = agentRuntimeFile(agentId)
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error((err as NodeJS.ErrnoException).code === 'ENOENT' ? `${file} is missing` : `${file} cannot be read as JSON`)
  }
  const parsed = parseAgentRecord(raw, agentId, file)
  if ('problem' in parsed) throw new Error(parsed.problem)
  return parsed.record
}

export function writeAgentRuntime(record: AgentRuntime): void {
  makeAgentDir(record.agentId)
  fs.writeFileSync(agentRuntimeFile(record.agentId), JSON.stringify(record, null, 2) + '\n', { mode: 0o600 })
}

/** The definitions of an agent's MCP file, by name; throws when the file is missing or broken. Values are never part of a message. */
export function readAgentMcpDefinitions(agentId: string): Record<string, unknown> {
  const file = agentMcpFile(agentId)
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error((err as NodeJS.ErrnoException).code === 'ENOENT' ? `its MCP file ${file} is missing` : `its MCP file ${file} cannot be read as JSON`)
  }
  const parsed = parseAgentMcpDefinitions(raw, file)
  if ('problem' in parsed) throw new Error(parsed.problem)
  return parsed.definitions
}
