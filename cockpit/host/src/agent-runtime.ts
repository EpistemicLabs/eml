import type { AgentRecord, HomeSpaceRuntime } from './domain/agent-runtime.js'
import type { SessionAgentRuntime } from './domain/agent-provider.js'
import { isPresent } from './infrastructure/agent-folders.js'
import { agentMcpFile, readAgentRuntime } from './infrastructure/agent-records.js'

/**
 * The runtime every space's sessions run in. Its kind says which:
 *
 *   'own'   the bound agent's own runtime (domain/agent-runtime.ts): its record, read at boot, and the files it
 *           names, looked at before every launch. Its sessions run in its folders, strict on MCP, whatever login
 *           the space names.
 *   'home'  an agent without a record of its own (every agent until the migration gives it one): the space's
 *           login folders, with the login's problem. Its sessions run exactly as a space without a runtime always
 *           did, so it is never handed to a provider as a runtime (brain-space.ts sessionSpaceOf).
 *
 * The record and its files on disk are infrastructure/agent-records.ts and infrastructure/agent-folders.ts.
 */
export type SpaceRuntime = OwnSpaceRuntime | HomeSpaceRuntime

// The home runtime is pure (no files of its own), so it lives with the record's rules.
export { homeSpaceRuntime, type HomeSpaceRuntime } from './domain/agent-runtime.js'

/** The bound agent's own runtime. */
export interface OwnSpaceRuntime extends SessionAgentRuntime {
  kind: 'own'
  /** The record, or null when it could not be read (then `problem` says why for every CLI). */
  record: AgentRecord | null
}


const stop = (agentId: string, why: string) => `Agent "${agentId}": ${why}. The session did not start; it never falls back to the shared config.`

/**
 * Open the runtime of the agent bound to a space. Nothing is created here: a missing folder
 * stays missing and the space's sessions say so. `bootProblem` is what the boot
 * found (a broken record, a skill or definition missing); the folder and the MCP
 * files are looked at again before every launch, since they can go at any time.
 */
export function openSpaceRuntime(agentId: string, mcpConfig: (configDir: string) => string): OwnSpaceRuntime {
  let record: AgentRecord | null = null
  let bootProblem: string | null = null
  try {
    record = readAgentRuntime(agentId)
  } catch (err) {
    bootProblem = (err as Error).message
  }
  const runtime: OwnSpaceRuntime = {
    kind: 'own',
    id: agentId,
    record,
    configDirs: record ? Object.fromEntries(Object.entries(record.harnesses).map(([id, h]) => [id, h.configDir])) : {},
    tempDir: record?.tempDir ?? '',
    chrome: record?.chrome ?? false,
    setProblem(why) { bootProblem = why },
    problem(provider) {
      if (bootProblem) return stop(agentId, bootProblem)
      const configDir = record?.harnesses[provider]?.configDir
      if (!configDir) return stop(agentId, `it has no config folder for ${provider}`)
      if (!isPresent(configDir)) return stop(agentId, `its config folder ${configDir} is missing`)
      // Only a v1 record keeps MCP definitions of its own; a v2 record's tools are the space's plugins.
      if (record?.version === 1 && !isPresent(agentMcpFile(agentId))) return stop(agentId, `its MCP file ${agentMcpFile(agentId)} is missing`)
      if (!isPresent(mcpConfig(configDir))) return stop(agentId, `its generated MCP file ${mcpConfig(configDir)} is missing; restart the cockpit to write it`)
      return null
    },
  }
  return runtime
}
