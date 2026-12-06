import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { SessionSpace } from '../../domain/agent-provider.js'
import { folderFor } from '../../domain/folder-set.js'
import type { OutsideOn } from '../../domain/space-plugins.js'

/** A server that loads in the cockpit's Claude config without being a cockpit plugin. */
export interface OutsideServer {
  /** As Claude Code names it, the name a space switches it on by ("claude.ai Slack", "plugin:x:y"). */
  name: string
  kind: 'connector' | 'claude-plugin'
  /** An http or sse server's address: what a space's allowlist names it by. */
  url?: string
  /** A stdio server's command line, as Claude Code prints it. */
  command?: string
}

/**
 * One line of `claude mcp list`: `<name>: <address or command>[ (HTTP|SSE)] - <status>`, the status starting with
 * its mark (✓ ✔ ✘ ✗ ! ⚠). Only claude.ai connectors and Claude Code plugins' servers count.
 */
const LINE = /^(claude\.ai [^:]+|plugin:[^:\s]+:[^:\s]+): (.+?)(?: \((?:HTTP|SSE)\))? - [✓✔✘✗!⚠]/u

/** The lines of `claude mcp list` naming a claude.ai connector or a Claude Code plugin's server, with its address or command. */
export function parseMcpList(output: string): OutsideServer[] {
  const servers = output.split('\n').flatMap((line): OutsideServer[] => {
    const match = LINE.exec(line.trim())
    if (!match) return []
    const name = match[1].trim()
    const target = match[2].trim()
    const kind = name.startsWith('plugin:') ? 'claude-plugin' : 'connector'
    return [/^https?:\/\//.test(target) ? { name, kind, url: target } : { name, kind, command: target }]
  })
  return [...new Map(servers.map((server) => [server.name, server])).values()]
}

/** What a space keeps of an outside server it switches on: its address, or that it is a stdio one. */
export function asOutsideOn(server: OutsideServer): OutsideOn {
  return { name: server.name, kind: server.kind, ...(server.url ? { url: server.url } : server.command ? { stdio: true as const } : {}) }
}

/** Whether Claude Code holds a sign-in for a server: from its own files, without asking the server. */
export type OutsideSignIn = 'signed-in' | 'needs-sign-in' | 'unknown'

/**
 * The sign-in state of the servers Claude Code signs in to itself, read from its config folder:
 * `.credentials.json` (mcpOAuth entries, by server name: a token or none) and
 * `mcp-needs-auth-cache.json` (servers that asked for a sign-in). Only names and whether a token
 * is there leave this function, never a value. claude.ai connectors are signed in at claude.ai and
 * stay `unknown` unless Claude Code noted that one needs a sign-in.
 */
export async function readOutsideSignIns(configDir: string): Promise<Record<string, OutsideSignIn>> {
  const states: Record<string, OutsideSignIn> = {}
  const credentials = await readJsonFile(path.join(configDir, '.credentials.json'))
  const oauth = credentials && typeof credentials === 'object' ? (credentials as { mcpOAuth?: unknown }).mcpOAuth : null
  if (oauth && typeof oauth === 'object') {
    for (const entry of Object.values(oauth as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue
      const { serverName, accessToken } = entry as { serverName?: unknown; accessToken?: unknown }
      if (typeof serverName !== 'string') continue
      const signedIn = typeof accessToken === 'string' && accessToken.length > 0
      // Several entries for one name (signed in again): one with a token wins.
      if (signedIn || states[serverName] !== 'signed-in') states[serverName] = signedIn ? 'signed-in' : 'needs-sign-in'
    }
  }
  const needsAuth = await readJsonFile(path.join(configDir, 'mcp-needs-auth-cache.json'))
  if (needsAuth && typeof needsAuth === 'object') {
    // A note left from before a sign-in: a token in .credentials.json wins over it.
    for (const name of Object.keys(needsAuth as Record<string, unknown>)) if (states[name] !== 'signed-in') states[name] = 'needs-sign-in'
  }
  return states
}

async function readJsonFile(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return null
  }
}

const TTL_MS = 10 * 60_000
/** How long `claude mcp list` may take before its answer counts as unknown. */
const TIMEOUT_MS = 20_000

/**
 * The claude.ai connectors and Claude Code plugin servers of one Claude config folder, asked of
 * `claude mcp list` (it checks each one, so it takes a while) and kept for ten minutes, an empty answer too.
 * It runs in that folder, so no project's own servers count. Never a secret: names, addresses and commands only
 * (a command's arguments as Claude Code prints them). An empty list from `list` when Claude Code can't be asked
 * (missing, or no answer within the timeout); `known` tells that apart.
 */
export class OutsideServers {
  private cached: { at: number; servers: OutsideServer[] } | null = null
  private pending: Promise<OutsideServer[] | null> | null = null

  constructor(private readonly options: { bin: string; configDir: string; now?: () => number; timeoutMs?: number }) {}

  /** Claude Code's own sign-in state per server name, read fresh each time (two small files). */
  signIns(): Promise<Record<string, OutsideSignIn>> {
    return readOutsideSignIns(this.options.configDir)
  }

  list(): Promise<OutsideServer[]> {
    return this.known().then((servers) => servers ?? [])
  }

  /** The list, or null when Claude Code could not be asked (missing, timed out): unknown, not empty. */
  known(): Promise<OutsideServer[] | null> {
    const now = this.options.now?.() ?? Date.now()
    if (this.cached && now - this.cached.at < TTL_MS) return Promise.resolve(this.cached.servers)
    this.pending ??= new Promise<OutsideServer[] | null>((resolve) => {
      execFile(this.options.bin, ['mcp', 'list'], {
        timeout: this.options.timeoutMs ?? TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        cwd: this.options.configDir,
        env: { ...process.env, CLAUDE_CONFIG_DIR: this.options.configDir },
      }, (err, stdout) => resolve(err ? null : parseMcpList(String(stdout))))
    }).then((servers) => {
      this.pending = null
      if (servers) this.cached = { at: this.options.now?.() ?? Date.now(), servers }
      return servers
    })
    return this.pending
  }
}

/**
 * The outside servers of a space: one reader per Claude config folder, so a space reads those of the folder its
 * sessions run in (domain/folder-set.ts folderFor: its agent's own runtime, else its login). An agent's own runtime
 * without a Claude Code folder runs no Claude session; it reads `withoutClaudeFolder` (the home login's folder).
 */
export function outsideServersPerSpace(
  withoutClaudeFolder: string,
  open: (configDir: string) => OutsideServers,
): (space: Pick<SessionSpace, 'login' | 'runtime'>) => OutsideServers {
  const readers = new Map<string, OutsideServers>()
  return (space) => {
    const configDir = folderFor(space, 'claude') ?? withoutClaudeFolder
    let servers = readers.get(configDir)
    if (!servers) readers.set(configDir, servers = open(configDir))
    return servers
  }
}
