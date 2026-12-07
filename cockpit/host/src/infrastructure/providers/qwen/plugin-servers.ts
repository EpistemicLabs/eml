import type { McpServerConfig } from '../../../domain/space-plugins.js'
import { COCKPIT_MCP_SERVER, MCP_ENV_HEADERS } from '../shared.js'
import { blankedSessionEnv } from './env.js'

/** A server entry as Qwen Code's settings.json takes it. */
export type QwenServerEntry =
  | { command: string; args: string[]; env?: Record<string, string> }
  | { httpUrl: string; headers?: Record<string, string> }
  | { url: string; headers?: Record<string, string> }

/** The cockpit's own servers in every Qwen session: never a plugin server's name. */
export const QWEN_OWN_SERVERS = ['eml_brain', COCKPIT_MCP_SERVER] as const

/**
 * The spaces' plugin servers (application/space-plugins.ts) for Qwen Code. A Qwen home (one per login) serves every space, so each
 * server is written once into settings.json, and a session names the ones it may start with
 * `--allowed-mcp-server-names`: no value ever goes on a command line. A server name that two spaces fill differently
 * (another sign-in) gets a second entry, `<name>_2`, and so does one named like a server of the cockpit's own.
 * A remote server reached through the cockpit's relay carries only the relay key, never the sign-in. A server that
 * needs its caller also gets the session's MCP token and id, which Qwen Code expands from the session's env.
 * A stdio server inherits Qwen Code's whole environment: its entry blanks every variable of the session and of Qwen
 * Code's own (env.ts QWEN_SESSION_ENV, the heap cap among them) that it does not set itself, so it gets the system's
 * and its own only (env.ts blankedSessionEnv says why blanked, not left out).
 */
export function qwenPluginEntries(bySpace: Record<string, Record<string, McpServerConfig>>): {
  servers: Record<string, QwenServerEntry>
  names: Record<string, string[]>
} {
  const entries = new Map<string, { name: string; config: McpServerConfig }>()
  const taken = new Set<string>(QWEN_OWN_SERVERS)
  const names: Record<string, string[]> = {}
  for (const [spaceId, servers] of Object.entries(bySpace).sort(([a], [b]) => a.localeCompare(b))) {
    names[spaceId] = []
    for (const [serverName, config] of Object.entries(servers).sort(([a], [b]) => a.localeCompare(b))) {
      const key = `${serverName}\n${JSON.stringify(config)}`
      let entry = entries.get(key)
      if (!entry) {
        let name = serverName
        for (let n = 2; taken.has(name); n++) name = `${serverName}_${n}`
        taken.add(name)
        entry = { name, config }
        entries.set(key, entry)
      }
      names[spaceId].push(entry.name)
    }
  }
  const servers = Object.fromEntries([...entries.values()].map(({ name, config }) => [name, entryOf(config)]))
  return { servers, names }
}

function entryOf(config: McpServerConfig): QwenServerEntry {
  if (config.type === 'stdio') return { command: config.command, args: config.args, env: { ...blankedSessionEnv(), ...config.env } }
  const all = config.caller ? { ...config.headers, ...envHeaders() } : config.headers
  const headers = Object.keys(all).length ? { headers: all } : {}
  return config.type === 'http' ? { httpUrl: config.url, ...headers } : { url: config.url, ...headers }
}

/** The session's MCP token and id as Qwen Code expands them from the session's env: the host's endpoints and caller entries. */
export function envHeaders(): Record<string, string> {
  return Object.fromEntries(Object.entries(MCP_ENV_HEADERS).map(([header, env]) => [header, `\${${env}}`]))
}

/**
 * The arguments that let one session start its space's plugin servers beside the cockpit's own. A tool profile that
 * names servers (a limited job: none) narrows the plugin servers to those; the cockpit's own always stay.
 */
export function qwenServerArgs(spaceServers: readonly string[], profileServers: readonly string[] | null | undefined): string[] {
  const plugin = profileServers ? spaceServers.filter((name) => profileServers.includes(name)) : spaceServers
  return ['--allowed-mcp-server-names', ...QWEN_OWN_SERVERS, ...plugin]
}

/** The allowed-servers arguments of a launch's argument list, for a runtime that starts the CLI with its own arguments. */
export function serverArgsOf(args: readonly string[]): string[] {
  const at = args.indexOf('--allowed-mcp-server-names')
  if (at < 0) return []
  let end = at + 1
  while (end < args.length && !args[end].startsWith('-')) end++
  return args.slice(at, end)
}
