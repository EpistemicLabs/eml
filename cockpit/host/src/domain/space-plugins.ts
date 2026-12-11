import { z } from 'zod'
import { secretsOf, serverNameOf, type ConfigValue, type McpPart, type PluginManifest, type PluginPartKind } from './plugin-manifest.js'

/**
 * Which plugins each space has. A plugin is all or
 * nothing per space: switched on, the space gets every part of it that is on for the cockpit. A
 * plugin with a sign-in uses one or more of the user's connections in each space where it is on
 * (decision plugin-several-sign-ins-per-space: two mailboxes in one space).
 *
 * The claude.ai connectors and Claude Code's own plugin servers are not cockpit plugins: each space
 * names those it switched on (`on`, with the address Claude Code matches them by), and its sessions load
 * those and nothing else (domain/mcp-allowlist.ts, written as allowedMcpServers into its settings.json).
 * One that appears later stays off until a space switches it on.
 */

export const PART_KINDS = ['pane', 'mcp', 'channel'] as const

/**
 * A server of Claude Code's own config switched on in a space: a claude.ai connector, a Claude Code plugin's server,
 * or one added with `claude mcp add` (`claude-server`: user scope, or local scope for a project).
 */
const outsideOnSchema = z.object({
  /** As Claude Code names it ("claude.ai Slack", "plugin:stripe:stripe", "github"). */
  name: z.string().min(1),
  kind: z.enum(['connector', 'claude-plugin', 'claude-server']),
  /** Its address, which Claude Code matches an http or sse server by; unknown when it was never read. */
  url: z.string().optional(),
  /** A stdio server, matched by its name. */
  stdio: z.literal(true).optional(),
})
export type OutsideOn = z.infer<typeof outsideOnSchema>

/**
 * A plugin on in a space: the user's sign-ins it uses there (none for a plugin without one). A file
 * written before several sign-ins per space names a single `connection`; it still reads.
 */
const pluginInSpaceSchema = z.preprocess(
  (raw) => {
    if (!raw || typeof raw !== 'object' || 'connections' in raw || !('connection' in raw)) return raw
    const single = (raw as { connection: unknown }).connection
    return { connections: typeof single === 'string' ? [single] : [] }
  },
  z.object({ connections: z.array(z.string()).default([]) }),
)

/** A server of a project's .mcp.json, as a space switches it: by the project and the server's name in it. */
const projectServerKeySchema = z.object({ project: z.string().min(1), name: z.string().min(1) })
export type ProjectServerKey = z.infer<typeof projectServerKeySchema>

/** Which agent added a plugin from a session, which session, and when (ISO time). */
const addedBySchema = z.object({ agent: z.string(), sessionId: z.string(), at: z.string() })
export type AddedBy = z.infer<typeof addedBySchema>

export const spacePluginsSchema = z.object({
  version: z.literal(1),
  spaces: z.record(z.string(), z.object({
    /** pluginId → the sign-ins it uses here. */
    plugins: z.record(z.string(), pluginInSpaceSchema).default({}),
    /**
     * The outside servers switched off here, by name, while the space's carry is pending (outsidePendingOff): its
     * sessions load every one but these, and carryOutsideOn leaves them off. Once carried, the on list alone counts.
     */
    off: z.array(z.string()).default([]),
    /** The outside servers switched on here; absent until carryOutsideOn or a switch wrote it. */
    on: z.array(outsideOnSchema).optional(),
    /** The project servers (a project's .mcp.json) switched off here; every other one found is on (projectServersFor). */
    projectOff: z.array(projectServerKeySchema).default([]),
  })).default({}),
  /** pluginId → its parts switched off for the whole cockpit. */
  partsOff: z.record(z.string(), z.array(z.enum(PART_KINDS))).default({}),
  /** One-time steps already taken (the switches carried over, the imports), so none runs twice. */
  done: z.array(z.string()).default([]),
  /** The plugins the one-time import made, and whether the user has seen the notice about them. */
  imported: z.array(z.string()).default([]),
  importNoticeDone: z.boolean().default(false),
  /** Space → the outside servers the one-time repair switched on there (repairOutsideOn), until the user has seen the notice. */
  repaired: z.record(z.string(), z.array(z.string())).default({}),
  /** pluginId → the agent session that added it (an MCP server an agent added for its space); absent for one the user added. */
  addedBy: z.record(z.string(), addedBySchema).default({}),
})
export type SpacePlugins = z.infer<typeof spacePluginsSchema>

/** One space's record before anything is switched there. */
const blankSpace = (): SpacePlugins['spaces'][string] => ({ plugins: {}, off: [], projectOff: [] })

export const emptySpacePlugins = (): SpacePlugins => ({ version: 1, spaces: {}, partsOff: {}, done: [], imported: [], importNoticeDone: false, repaired: {}, addedBy: {} })

/** A sign-in or a set of secrets the user keeps once, for every space that picks it. */
export const connectionSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  plugin: z.string(),
  /** What the user recognises it by ("work mailbox"); never a secret. */
  label: z.string().max(80),
  /** The channel bridge's account id, where it differs from the connection's (an account named before the plugins). */
  accountId: z.string().min(1).optional(),
  /** Names its MCP server next to the plugin's own (gmail-invoice); the plugin's name when left out. */
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,23}$/).optional(),
  /** Secret name → value; owner-only on disk, never sent to the page. */
  values: z.record(z.string(), z.string()).default({}),
  /** The server refused to renew this sign-in: the user signs in again. */
  signInNeeded: z.boolean().optional(),
  /** The parts this sign-in serves (a service account for the mcp part only); every part when left out. */
  parts: z.array(z.enum(['pane', 'mcp', 'channel'])).optional(),
  /** When its secrets were last set by the user: a sign-in or a saved key (ISO time). */
  savedAt: z.string().optional(),
  /** When the cockpit last got a new access token for it (ISO time). */
  renewedAt: z.string().optional(),
  /** When a session last reached its server through the relay (ISO time, to the minute or so). */
  usedAt: z.string().optional(),
  /** When its relay key was last changed (ISO time); the sign-in's own time when never. */
  keyRotatedAt: z.string().optional(),
})

/** Whether a connection serves a plugin's part. */
export const serves = (connection: Connection, part: PluginPartKind): boolean => connection.parts?.includes(part) ?? true
export type Connection = z.infer<typeof connectionSchema>

/** How long a static secret may stay unchanged before the page asks for a new one. */
export const SECRET_MAX_AGE_MS = 90 * 24 * 3600_000
/** An OAuth sign-in that runs out sooner than this is renewed ahead of use. */
export const RENEW_AHEAD_MS = 10 * 60_000

/**
 * What a sign-in can do right now, from what the cockpit stores about it (no network call):
 * - `ok`: an OAuth token that is valid, or a static secret younger than SECRET_MAX_AGE_MS;
 * - `renewing`: its access token ran out and the cockpit renews it at the next use or sweep;
 * - `refused`: the server refused to renew it, the user signs in again;
 * - `old`: a static secret older than SECRET_MAX_AGE_MS (or of unknown age), due for a new one.
 * `staticSecret` says the sign-in holds a key the user sets by hand (a remote server's header or URL
 * secret); file references and OAuth sign-ins never get old.
 */
export type ConnectionHealth = 'ok' | 'renewing' | 'refused' | 'old'

export function connectionHealth(connection: Connection, now: number, staticSecret: boolean): ConnectionHealth {
  if (connection.signInNeeded) return 'refused'
  const { values } = connection
  if (values.tokenEndpoint && values.accessToken) {
    if (!values.expiresAt || Number(values.expiresAt) > now) return 'ok'
    return values.refreshToken ? 'renewing' : 'refused'
  }
  if (!staticSecret) return 'ok'
  const saved = connection.savedAt ? Date.parse(connection.savedAt) : NaN
  return Number.isFinite(saved) && now - saved < SECRET_MAX_AGE_MS ? 'ok' : 'old'
}

/** The OAuth sign-ins due for a new access token: running out within RENEW_AHEAD_MS, renewable, not refused. */
export function dueForRenewal(connections: Connection[], now: number): Connection[] {
  return connections.filter((c) => !c.signInNeeded && c.values.tokenEndpoint && c.values.refreshToken && c.values.expiresAt
    && Number(c.values.expiresAt) - RENEW_AHEAD_MS < now)
}

/**
 * Whether a remote MCP server is reached only through the cockpit's own sign-in (Settings › Plugins, the relay): a
 * Streamable HTTP server on another machine that brings no key of its own (no header, no secret in its address). Such
 * a server signs in with OAuth; reached directly, each model would sign in to it on its own (Claude Code in its
 * shared .credentials.json, a claude.ai connector), and each of those sign-ins runs out on its own. A server on this
 * machine and one that carries a key stay as they are; an SSE server can't pass the relay.
 */
export function needsCockpitSignIn(manifest: Pick<PluginManifest, 'auth' | 'parts'>): boolean {
  const part = manifest.parts.mcp
  if (manifest.auth || !part || part.transport !== 'http' || typeof part.url !== 'string') return false
  if (Object.keys(part.headers).length > 0) return false
  try {
    const host = new URL(part.url).hostname.replace(/^\[|\]$/g, '')
    return !['localhost', '127.0.0.1', '::1'].includes(host) && !host.endsWith('.localhost')
  } catch {
    return false
  }
}

export function isOn(state: SpacePlugins, spaceId: string, pluginId: string): boolean {
  return state.spaces[spaceId]?.plugins[pluginId] !== undefined
}

export function partOn(state: SpacePlugins, pluginId: string, part: PluginPartKind): boolean {
  return !(state.partsOff[pluginId] ?? []).includes(part)
}

/** The spaces a plugin is on in. */
export function spacesOf(state: SpacePlugins, pluginId: string): string[] {
  return Object.entries(state.spaces).filter(([, space]) => space.plugins[pluginId] !== undefined).map(([id]) => id)
}

/** The sign-ins a plugin uses in a space; none when it is off there. */
export function connectionsIn(state: SpacePlugins, spaceId: string, pluginId: string): string[] {
  return state.spaces[spaceId]?.plugins[pluginId]?.connections ?? []
}

/** Switch a plugin on (with the sign-ins it uses) or off in a space. Pure: returns the new state. */
export function setPlugin(state: SpacePlugins, spaceId: string, pluginId: string, on: { connections: string[] } | null): SpacePlugins {
  const space = state.spaces[spaceId] ?? blankSpace()
  const plugins = { ...space.plugins }
  if (on) plugins[pluginId] = { connections: [...new Set(on.connections)] }
  else delete plugins[pluginId]
  return { ...state, spaces: { ...state.spaces, [spaceId]: { ...space, plugins } } }
}

/** Notes (or, with null, forgets) the session that added a plugin. Pure: returns the new state. */
export function setAddedBy(state: SpacePlugins, pluginId: string, by: AddedBy | null): SpacePlugins {
  const { [pluginId]: _gone, ...others } = state.addedBy
  return { ...state, addedBy: by ? { ...others, [pluginId]: by } : others }
}

/** The claude.ai connectors and Claude Code plugin servers on in a space; none in a space without a list. */
export function outsideOnFor(spaceId: string, state: SpacePlugins): OutsideOn[] {
  return state.spaces[spaceId]?.on ?? []
}

/** The one-time step that switches on in each space the outside servers that load there today (carryOutsideOn). */
export const OUTSIDE_STEP = 'carry:outside-on'
/** The step done for one space, while others still wait for theirs. */
const outsideStepOf = (spaceId: string) => `${OUTSIDE_STEP}:${spaceId}`

/** Whether a space's outside servers are carried over: its own step or the whole step is done. */
function outsideCarried(state: SpacePlugins, spaceId: string): boolean {
  return state.done.includes(OUTSIDE_STEP) || state.done.includes(outsideStepOf(spaceId))
}

/**
 * The outside servers a space's sessions must not load while its carry is pending: the names switched off there.
 * Such a space loads every other one, as it does without an on list; null once carried, when its on list counts.
 */
export function outsidePendingOff(spaceId: string, state: SpacePlugins): string[] | null {
  return outsideCarried(state, spaceId) ? null : state.spaces[spaceId]?.off ?? []
}

/**
 * Switch a claude.ai connector or Claude Code plugin server on (with what the cockpit knows of it now) or off in a
 * space. While the space's carry is pending, the off list follows the switch too, so the sessions and the carry keep it.
 */
export function setOutsideServer(state: SpacePlugins, spaceId: string, server: OutsideOn, on: boolean): SpacePlugins {
  const space = state.spaces[spaceId] ?? blankSpace()
  const others = (space.on ?? []).filter((known) => known.name !== server.name)
  const offOthers = space.off.filter((name) => name !== server.name)
  const off = outsideCarried(state, spaceId) ? space.off : on ? offOthers : [...offOthers, server.name]
  return { ...state, spaces: { ...state.spaces, [spaceId]: { ...space, on: on ? [...others, server] : others, off } } }
}

/**
 * Once per space: it switches on the outside servers that load in it today, so none disappears: each one known now
 * (`known`, by space) that its off list does not name, beside those a switch put on its list meanwhile (a switch wins
 * over the same name). A space on its agent's own runtime gets none: its sessions loaded none. A space whose servers
 * are not known (absent from `known`) stays pending. Once every given space is carried, the step is done for the
 * home. Pure: returns the new state.
 */
export function carryOutsideOn(
  state: SpacePlugins,
  spaces: Array<{ id: string; ownRuntime: boolean }>,
  known: Record<string, OutsideOn[]>,
): SpacePlugins {
  let next = state
  for (const { id, ownRuntime } of spaces) {
    if (outsideCarried(next, id)) continue
    const found = known[id]
    if (!ownRuntime && !found) continue
    const space = next.spaces[id] ?? blankSpace()
    const switched = space.on ?? []
    const carried = ownRuntime ? [] : (found ?? []).filter((server) => !space.off.includes(server.name) && !switched.some((on) => on.name === server.name))
    next = { ...next, spaces: { ...next.spaces, [id]: { ...space, on: [...switched, ...carried] } }, done: [...next.done, outsideStepOf(id)] }
  }
  if (!spaces.every(({ id }) => outsideCarried(next, id))) return next
  return { ...next, done: [...next.done.filter((step) => !step.startsWith(`${OUTSIDE_STEP}:`)), OUTSIDE_STEP] }
}

/**
 * The one-time step that switches on again, per space, what its carry left off: a carry read from a Claude folder that
 * was signed out found no claude.ai connector (repairOutsideOn).
 */
export const OUTSIDE_REPAIR = 'repair:outside-signed-out'
const repairStepOf = (spaceId: string) => `${OUTSIDE_REPAIR}:${spaceId}`

/** Whether the repair has looked at a space's carry already. */
export function outsideRepaired(state: SpacePlugins, spaceId: string): boolean {
  return state.done.includes(repairStepOf(spaceId))
}

/** Whether a space waits for the repair's answer: carried, not repaired yet, and no claude.ai connector on its list. */
export function awaitsOutsideRepair(state: SpacePlugins, spaceId: string): boolean {
  return outsideCarried(state, spaceId) && !outsideRepaired(state, spaceId)
    && !outsideOnFor(spaceId, state).some((server) => server.kind === 'connector')
}

/**
 * Once per space of `spaces` (those carried while their Claude folder may have been signed out): a carried space
 * without a claude.ai connector on its list gets every server known now (`known`, by space) that is not on its list
 * and not on its off list, and what it got is kept for the notice (`repaired`). A space with a connector stays as it
 * is. Either is marked, so it never runs twice. A space whose servers are not known, or whose carry is still pending,
 * waits. Pure: returns the new state.
 */
export function repairOutsideOn(state: SpacePlugins, spaces: string[], known: Record<string, OutsideOn[]>): SpacePlugins {
  let next = state
  for (const id of spaces) {
    if (!outsideCarried(next, id) || outsideRepaired(next, id)) continue
    if (awaitsOutsideRepair(next, id)) {
      const found = known[id]
      if (!found) continue
      const space = next.spaces[id] ?? blankSpace()
      const on = space.on ?? []
      const added = found.filter((server) => !space.off.includes(server.name) && !on.some((current) => current.name === server.name))
      next = { ...next, spaces: { ...next.spaces, [id]: { ...space, on: [...on, ...added] } } }
      if (added.length > 0) next = { ...next, repaired: { ...next.repaired, [id]: added.map((server) => server.name) } }
    }
    next = { ...next, done: [...next.done, repairStepOf(id)] }
  }
  return next
}

/**
 * The servers a Claude folder's .claude.json keeps per project (local scope, `local`: project path → its servers)
 * that load in one space on that folder: a project's go to the spaces on the folder that work in it (`projectsOf`:
 * space → its project paths), a project no space there works in to every space on the folder (`onFolder`).
 */
export function localServersOf<T = OutsideOn>(
  spaceId: string,
  local: Record<string, NoInfer<T>[]>,
  projectsOf: Record<string, string[]>,
  onFolder: string[],
): T[] {
  if (!onFolder.includes(spaceId)) return []
  return Object.entries(local).flatMap(([projectPath, servers]) => {
    const working = onFolder.filter((id) => projectsOf[id]?.includes(projectPath))
    return working.length === 0 || working.includes(spaceId) ? servers : []
  })
}

/**
 * A server a project's own .mcp.json defines, as found in a project a space works in: the project it is in, its name,
 * its address or its command without arguments (never an argument or a value), and whether the project's own
 * .claude/settings.json already allows it.
 */
export interface FoundProjectServer {
  project: string
  projectName: string
  /** The file that defines it. */
  file: string
  name: string
  url?: string
  command?: string
  selfAllowed: boolean
}

/** Switch a project's server on or off in a space. Pure: returns the new state. */
export function setProjectServer(state: SpacePlugins, spaceId: string, key: ProjectServerKey, on: boolean): SpacePlugins {
  const space = state.spaces[spaceId] ?? blankSpace()
  const isKey = (off: ProjectServerKey) => off.project === key.project && off.name === key.name
  const projectOff = on ? space.projectOff.filter((off) => !isKey(off)) : space.projectOff.some(isKey) ? space.projectOff : [...space.projectOff, { project: key.project, name: key.name }]
  return { ...state, spaces: { ...state.spaces, [spaceId]: { ...space, projectOff } } }
}

/** The project servers found for a space, split by its switches: every one found is on until the space switches it off. */
export function projectServersFor(spaceId: string, state: SpacePlugins, found: FoundProjectServer[]): { on: FoundProjectServer[]; off: FoundProjectServer[] } {
  const off = state.spaces[spaceId]?.projectOff ?? []
  const isOff = (server: FoundProjectServer) => off.some((key) => key.project === server.project && key.name === server.name)
  return { on: found.filter((server) => !isOff(server)), off: found.filter(isOff) }
}

/** A new space: nothing of the outside servers switched on, carried as it is (a server stays off until switched on there). Pure. */
export function newSpaceOutside(state: SpacePlugins, spaceId: string): SpacePlugins {
  if (outsideCarried(state, spaceId)) return state
  const space = state.spaces[spaceId] ?? blankSpace()
  return { ...state, spaces: { ...state.spaces, [spaceId]: { ...space, on: space.on ?? [] } }, done: [...state.done, outsideStepOf(spaceId)] }
}

/**
 * An MCP server as Claude Code's mcp.json writes it. `caller`: the server needs the calling session, so each agent
 * CLI's writer adds the session's MCP token and id as headers (providers/shared.ts callerHeaders) and drops the flag.
 */
export type McpServerConfig =
  | { type: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { type: 'http' | 'sse'; url: string; headers: Record<string, string>; caller?: true }

/** The relay path of a plugin's one shared process (a part with `caller` and no secrets): <RELAY>/plugin/<id>, its key keyed the same. */
export const pluginTargetId = (pluginId: string): string => `plugin/${pluginId}`

export interface ResolvedServers {
  /** Server name → config, for the space's mcp.json. */
  servers: Record<string, McpServerConfig>
  /** Plugins left out, and why (a missing connection or secret); no value is ever part of it. */
  problems: string[]
}

/**
 * The MCP servers of the plugins on in a space, with their secrets filled in from the connection
 * each uses there. A plugin whose secret can't be filled is left out rather than started half set up.
 */
export function mcpServersFor(
  spaceId: string,
  state: SpacePlugins,
  manifests: PluginManifest[],
  connections: Connection[],
  /** Placeholders a manifest may use in its command and arguments (${NODE}, ${COCKPIT_DIST}). */
  vars: Record<string, string> = {},
  /**
   * The relay key of a shared server's target (infrastructure/plugins/shared-mcp.ts): a sign-in's id, or pluginTargetId;
   * without it, shared parts run per session and parts that need their caller stay out.
   */
  sharedKey?: (targetId: string) => string,
): ResolvedServers {
  const servers: Record<string, McpServerConfig> = {}
  /** Which plugin a server name belongs to: an official plugin, listed first, keeps its names. */
  const owner = new Map<string, string>()
  const problems: string[] = []
  const expand = (text: string) => text.replace(/\$\{([A-Z_]+)\}/g, (whole, name: string) => vars[name] ?? whole)
  for (const manifest of manifests) {
    const part = manifest.parts.mcp
    const base = serverNameOf(manifest)
    if (!part || !base || !isOn(state, spaceId, manifest.id) || !partOn(state, manifest.id, 'mcp')) continue
    const picked = connectionsIn(state, spaceId, manifest.id)
    // A remote server the cockpit signs in to: each sign-in the space picked through the relay, which
    // adds the token. Without one it stays out: reached directly, the session would find no sign-in
    // there and fail at the first call, while the page showed the cockpit's sign-in as connected.
    if (manifest.auth?.kind === 'mcp-oauth' && part.transport !== 'stdio' && vars.RELAY) {
      if (picked.length === 0) problems.push(`${manifest.name}: no sign-in picked for this space`)
      for (const id of picked) {
        const connection = connections.find((c) => c.id === id && c.plugin === manifest.id)
        if (!connection?.values.relayKey) {
          problems.push(`${manifest.name}: a sign-in it should use here is gone`)
          continue
        }
        const wanted = connection.slug ? `${base}-${connection.slug}` : base
        if (owner.has(wanted) && owner.get(wanted) !== manifest.id) {
          problems.push(`${manifest.name}: left out, ${owner.get(wanted)} serves ${wanted} here`)
          continue
        }
        let name = wanted
        for (let n = 2; name in servers; n++) name = `${wanted}-${n}`
        servers[name] = { type: 'http', url: `${vars.RELAY}/${connection.id}`, headers: { 'x-eml-relay-key': connection.values.relayKey } }
        owner.set(name, manifest.id)
      }
      continue
    }
    // A server that needs its caller, without secrets: the one process of the plugin, reached through the relay, which
    // checks the session and tells the server who it is. Without the relay it stays out: run per session it would get
    // no caller. With secrets it runs per sign-in below, through the relay the same way.
    const needsCaller = part.transport === 'stdio' && part.caller === true
    if (part.transport === 'stdio' && part.caller && secretsOf(part).length === 0) {
      if (!vars.RELAY || !sharedKey) {
        problems.push(`${manifest.name}: left out, it needs the cockpit's relay`)
        continue
      }
      if (owner.has(base) && owner.get(base) !== manifest.id) {
        problems.push(`${manifest.name}: left out, ${owner.get(base)} serves ${base} here`)
        continue
      }
      const target = pluginTargetId(manifest.id)
      servers[base] = { type: 'http', url: `${vars.RELAY}/${target}`, headers: { 'x-eml-relay-key': sharedKey(target) }, caller: true }
      owner.set(base, manifest.id)
      continue
    }
    if (needsCaller && (!vars.RELAY || !sharedKey)) {
      problems.push(`${manifest.name}: left out, it needs the cockpit's relay`)
      continue
    }
    // A server without secrets runs once; one with secrets once per sign-in the space picked.
    const targets: Array<Connection | null> = secretsOf(part).length === 0 ? [null] : picked.flatMap((id) => {
      const found = connections.find((c) => c.id === id && c.plugin === manifest.id)
      if (!found) problems.push(`${manifest.name}: a sign-in it should use here is gone`)
      return found && serves(found, 'mcp') ? [found] : []
    })
    if (secretsOf(part).length > 0 && picked.length === 0) problems.push(`${manifest.name}: no sign-in picked for this space`)
    for (const connection of targets) {
      const missing: string[] = []
      const fill = (value: ConfigValue): string => {
        if (typeof value === 'string') return expand(value)
        const filled = connection?.values[value.secret]
        if (filled === undefined && !value.optional) missing.push(value.secret)
        return filled ?? ''
      }
      let config: McpServerConfig
      if (part.transport === 'stdio') {
        const { missing: lacking, ...launch } = stdioLaunch(part, connection, vars)
        missing.push(...lacking)
        config = { type: 'stdio', ...launch }
      } else {
        config = { type: part.transport, url: fill(part.url), headers: mapValues(part.headers, fill) }
      }
      // A shared server: the session reaches the one process of this sign-in through the relay, with its caller
      // when the server needs it.
      if (part.transport === 'stdio' && part.shared && connection && vars.RELAY && sharedKey) {
        config = { type: 'http', url: `${vars.RELAY}/${connection.id}`, headers: { 'x-eml-relay-key': sharedKey(connection.id) }, ...(needsCaller ? { caller: true as const } : {}) }
      }
      // A remote server with a stored secret (an API key in a header): the relay adds it, so the
      // session's mcp.json carries only the relay key, never the secret itself.
      // Streamable HTTP only: an SSE server's separate message endpoint would not pass through.
      if (part.transport === 'http' && connection?.values.relayKey && vars.RELAY && missing.length === 0) {
        config = { type: 'http', url: `${vars.RELAY}/${connection.id}`, headers: { 'x-eml-relay-key': connection.values.relayKey } }
      }
      if (missing.length > 0) {
        problems.push(`${manifest.name}: ${connection ? `the sign-in ${connection.id} lacks ${missing.join(', ')}` : 'no sign-in picked for this space'}`)
        continue
      }
      // The first sign-in (or one without a short name) takes the plugin's own name; others add theirs.
      const wanted = connection?.slug ? `${base}-${connection.slug}` : base
      if (owner.has(wanted) && owner.get(wanted) !== manifest.id) {
        // Another plugin has the name (e.g. the gmail plugin replacing an imported gmail server): it stays out.
        problems.push(`${manifest.name}: left out, ${owner.get(wanted)} serves ${wanted} here`)
        continue
      }
      let name = wanted
      for (let n = 2; name in servers; n++) name = `${wanted}-${n}`
      servers[name] = config
      owner.set(name, manifest.id)
    }
  }
  return { servers, problems }
}

/** How the cockpit starts a stdio part's process for one sign-in; `missing` names the secrets it lacks. */
export function stdioLaunch(
  part: Extract<McpPart, { transport: 'stdio' }>,
  connection: Connection | null,
  vars: Record<string, string> = {},
): { command: string; args: string[]; env: Record<string, string>; missing: string[] } {
  const missing: string[] = []
  const expand = (text: string) => text.replace(/\$\{([A-Z_]+)\}/g, (whole, name: string) => vars[name] ?? whole)
  const fill = (value: ConfigValue): string => {
    if (typeof value === 'string') return expand(value)
    const filled = connection?.values[value.secret]
    if (filled === undefined && !value.optional) missing.push(value.secret)
    return filled ?? ''
  }
  return { command: expand(part.command), args: part.args.map(fill), env: mapValues(part.env, fill), missing }
}

function mapValues(record: Record<string, ConfigValue>, fill: (value: ConfigValue) => string): Record<string, string> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, fill(value)]))
}

/** One entry of the channel bridge's accounts file: its type, id, spaces and the adapter's settings. */
export type BridgeAccount = { type: string; accountId: string; spaces: string[] } & Record<string, unknown>

/**
 * The channel bridge's accounts (no home space): one per connection of a plugin with a channel part, on in
 * every space that picked that connection (a space may pick several); a device-link sign-in also in none. The connection's id is the
 * account's id, so the bridge's cursors and threads carry on; its values are the adapter's
 * settings. A space the bridge has no token for (a shared space) is left out of the list.
 */
export function bridgeAccountsFor(
  state: SpacePlugins,
  manifests: PluginManifest[],
  connections: Connection[],
  tokenSpaces: string[],
): { accounts: BridgeAccount[]; problems: string[] } {
  const accounts: BridgeAccount[] = []
  const problems: string[] = []
  for (const manifest of manifests) {
    const channel = manifest.parts.channel
    if (!channel || !partOn(state, manifest.id, 'channel')) continue
    const bySpace = Object.entries(state.spaces).flatMap(([spaceId, space]) => {
      const on = space.plugins[manifest.id]
      return on ? [{ spaceId, connections: on.connections }] : []
    })
    for (const { spaceId, connections: all } of bySpace) {
      // Sign-ins for other parts only (a service account for the mcp part) ask nothing of the bridge.
      const picked = all.filter((id) => { const found = connections.find((c) => c.id === id); return !found || serves(found, 'channel') })
      if (all.length > 0 && picked.length === 0) continue
      if (picked.length === 0) problems.push(`${manifest.name}: on in space ${spaceId} without a sign-in`)
      else if (!tokenSpaces.includes(spaceId)) problems.push(`${manifest.name}: space ${spaceId} takes no channel messages (no job token)`)
    }
    for (const connection of connections.filter((c) => c.plugin === manifest.id && serves(c, 'channel'))) {
      const spaces = bySpace.filter((on) => on.connections.includes(connection.id) && tokenSpaces.includes(on.spaceId)).map((on) => on.spaceId)
      // A device-link sign-in is linked in the bridge, so its account runs before a space picks it; in no space it keeps nothing.
      if (spaces.length === 0 && manifest.auth?.kind !== 'device-link') continue
      accounts.push({ ...connection.values, type: channel.adapter, accountId: connection.accountId ?? connection.id, spaces: spaces.sort() })
    }
  }
  return { accounts, problems }
}
