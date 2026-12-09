import type { OutsideOn } from './space-plugins.js'

/**
 * The MCP servers a space's Claude Code sessions may load: settings.json `allowedMcpServers`. Claude Code loads exactly
 * the servers this list names and nothing else, whatever is configured anywhere (its own .claude.json, a claude.ai
 * connector, a Claude Code plugin); a project's own .claude/settings.json may add to it. It matches a stdio server by its
 * name and an http or sse server only by its URL. An absent list would allow every server and an empty one none, so the
 * list always names at least the brain.
 *
 * Domain layer: the rules only; isolation.ts writes the list.
 */

export type McpAllowEntry = { serverName: string } | { serverUrl: string }

export interface Allowlist {
  entries: McpAllowEntry[]
  /** Outside servers switched on but left out, and why; no value is ever part of it. */
  problems: string[]
}

/** How Claude Code matches one server of an mcp.json: by its URL when it has one, else (stdio) by its name. */
export function entryOf(name: string, config: unknown): McpAllowEntry {
  const url = typeof config === 'object' && config !== null ? (config as { url?: unknown }).url : undefined
  return typeof url === 'string' ? { serverUrl: url } : { serverName: name }
}

/** The claude.ai connectors and Claude Code plugin servers on in a space; one whose address the cockpit never learned stays out. */
export function outsideAllowlist(outsideOn: OutsideOn[]): Allowlist {
  const entries: McpAllowEntry[] = []
  const problems: string[] = []
  for (const server of outsideOn) {
    if (server.url) entries.push({ serverUrl: server.url })
    else if (server.stdio) entries.push({ serverName: server.name })
    else problems.push(`${server.name}: left out, the cockpit does not know its address; switch it off and on again in Settings › Plugins`)
  }
  return { entries, problems }
}

/** The list of a space: the brain, the servers of its mcp.json, the outside servers and the project servers on in it; each entry once. */
export function allowlistFor(input: {
  /** The host's brain MCP endpoint (brain-mcp.ts) the space's mcp.json points at. */
  brainUrl: string
  /** The servers of the space's mcp.json beside the brain, by name. */
  pluginServers: Record<string, unknown>
  outsideOn: OutsideOn[]
  /** The servers of the projects' own .mcp.json switched on in the space: by URL when they have one, else (stdio) by name. */
  projectOn?: Array<{ name: string; url?: string }>
}): Allowlist {
  const outside = outsideAllowlist(input.outsideOn)
  const project = (input.projectOn ?? []).map((server): McpAllowEntry => (server.url ? { serverUrl: server.url } : { serverName: server.name }))
  const all = [{ serverUrl: input.brainUrl }, ...Object.entries(input.pluginServers).map(([name, config]) => entryOf(name, config)), ...outside.entries, ...project]
  return { entries: uniqueEntries(all), problems: outside.problems }
}

/** Each entry once, in the order first named. */
export function uniqueEntries(entries: McpAllowEntry[]): McpAllowEntry[] {
  const seen = new Set<string>()
  return entries.filter((entry) => {
    const key = 'serverUrl' in entry ? `url:${entry.serverUrl}` : `name:${entry.serverName}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
