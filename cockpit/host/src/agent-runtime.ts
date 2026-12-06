import type { AgentRuntime } from './domain/agent-runtime.js'
import type { SessionAgentRuntime } from './domain/agent-provider.js'
import { isPresent } from './infrastructure/agent-folders.js'
import { agentMcpFile, readAgentRuntime } from './infrastructure/agent-records.js'

/**
 * The runtime of the agent bound to a space (domain/agent-runtime.ts): its record, read at boot, and the files
 * it names, looked at before every launch. The record and its files on disk are infrastructure/agent-records.ts
 * and infrastructure/agent-folders.ts.
 */

/** What a space with a runtime needs at boot and before every launch. */
export interface SpaceRuntime extends SessionAgentRuntime {
  /** The record, or null when it could not be read (then `problem` says why for every CLI). */
  record: AgentRuntime | null
}

const stop = (agentId: string, why: string) => `Agent "${agentId}": ${why}. The session did not start; it never falls back to the shared config.`

/**
 * Open the runtime of the agent bound to a space. Nothing is created here: a missing folder
 * stays missing and the space's sessions say so. `bootProblem` is what the boot
 * found (a broken record, a skill or definition missing); the folder and the MCP
 * files are looked at again before every launch, since they can go at any time.
 */
export function openSpaceRuntime(agentId: string, mcpConfig: (configDir: string) => string): SpaceRuntime {
  let record: AgentRuntime | null = null
  let bootProblem: string | null = null
  try {
    record = readAgentRuntime(agentId)
  } catch (err) {
    bootProblem = (err as Error).message
  }
  const runtime: SpaceRuntime = {
    id: agentId,
    record,
    configDirs: record ? Object.fromEntries(Object.entries(record.harnesses).map(([id, h]) => [id, h.configDir])) : {},
    tempDir: record?.tempDir ?? '',
    chrome: record?.chrome === true,
    setProblem(why) { bootProblem = why },
    problem(provider) {
      if (bootProblem) return stop(agentId, bootProblem)
      const configDir = record?.harnesses[provider]?.configDir
      if (!configDir) return stop(agentId, `it has no config folder for ${provider}`)
      if (!isPresent(configDir)) return stop(agentId, `its config folder ${configDir} is missing`)
      if (!isPresent(agentMcpFile(agentId))) return stop(agentId, `its MCP file ${agentMcpFile(agentId)} is missing`)
      if (!isPresent(mcpConfig(configDir))) return stop(agentId, `its generated MCP file ${mcpConfig(configDir)} is missing; restart the cockpit to write it`)
      return null
    },
  }
  return runtime
}
