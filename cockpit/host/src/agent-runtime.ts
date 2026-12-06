import type { AgentRecord, HomeSpaceRuntime } from './domain/agent-runtime.js'
import type { LoginTarget, ProviderId, SessionAgentRuntime } from './domain/agent-provider.js'
import { HOME_LOGIN_ID } from './domain/login.js'
import { isPresent } from './infrastructure/agent-folders.js'
import { isLoginPresent } from './infrastructure/login-folders.js'
import { loginById } from './paths.js'
import { agentMcpFile, readAgentRuntime } from './infrastructure/agent-records.js'

/**
 * The runtime every space's sessions run in. Its kind says which:
 *
 *   'own'   the bound agent's own runtime (domain/agent-runtime.ts): its record, read at boot, and the files it
 *           names, looked at before every launch. Its sessions run in its folders, whatever login the space names; a
 *           v2 record's own login must be there.
 *   'home'  an agent without a record of its own: the space's login folders, with the login's problem. It is never
 *           handed to a provider as a runtime (brain-space.ts sessionSpaceOf), so its sessions run in the login's
 *           folders; only its temp folder is the agent's (infrastructure/agent-folders.ts agentTempDir).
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
 * `generated` names the file the cockpit writes into a CLI's folder with the MCP servers its sessions get
 * (Claude Code: the space's mcp.json; Codex: config.toml; Qwen Code: settings.json).
 */
export function openSpaceRuntime(agentId: string, generated: (provider: ProviderId, configDir: string) => string): OwnSpaceRuntime {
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
      // A v2 record runs on the subscription its login names: with the login gone, it would run on an account nobody picked.
      if (record?.version === 2 && !isLoginPresent(record.login)) return stop(agentId, `its login "${record.login}" is gone; pick another one in Settings › Agents`)
      const configDir = record?.harnesses[provider]?.configDir
      if (!configDir) return stop(agentId, `it has no config folder for ${provider}`)
      if (!isPresent(configDir)) return stop(agentId, `its config folder ${configDir} is missing`)
      // Only a v1 record keeps MCP definitions of its own; a v2 record's tools are the space's plugins.
      if (record?.version === 1 && !isPresent(agentMcpFile(agentId))) return stop(agentId, `its MCP file ${agentMcpFile(agentId)} is missing`)
      const file = generated(provider, configDir)
      if (!isPresent(file)) return stop(agentId, `its generated MCP file ${file} is missing; restart the cockpit to write it`)
      return null
    },
  }
  return runtime
}

/**
 * An agent's runtime as the target of a sign-in from Settings › Agents, outside any of its spaces: its record's
 * folders, on the login its record names (the subscription; Qwen Code's endpoint is kept per login). Unlike a space's
 * runtime it needs no generated MCP file, only its record and the CLI's folder.
 */
export function agentSignInTarget(agentId: string): LoginTarget {
  let record: AgentRecord | null = null
  let problem: string | null = null
  try {
    record = readAgentRuntime(agentId)
  } catch (err) {
    problem = (err as Error).message
  }
  const configDirs = record ? Object.fromEntries(Object.entries(record.harnesses).map(([id, h]) => [id, h.configDir])) : {}
  const runtime: SessionAgentRuntime = {
    id: agentId,
    configDirs,
    tempDir: record?.tempDir ?? '',
    chrome: record?.chrome ?? false,
    setProblem(why) { problem = why },
    problem(provider) {
      if (problem) return stop(agentId, problem)
      const configDir = configDirs[provider]
      if (!configDir) return stop(agentId, `it has no config folder for ${provider}`)
      if (!isPresent(configDir)) return stop(agentId, `its config folder ${configDir} is missing`)
      return null
    },
  }
  return { login: loginById(record?.version === 2 ? record.login : HOME_LOGIN_ID), runtime }
}
