import { partsOf, secretsOf, type McpPart, type PluginManifest, type PluginPartKind, type PluginTier } from './plugin-manifest.js'
import type { ClaudePluginState } from './skill-catalogue.js'
import {
  connectionHealth,
  connectionsIn,
  isOn,
  outsideOnFor,
  projectServersFor,
  type AddedBy,
  type Connection,
  type FoundProjectServer,
  type OutsideOn,
  type SpacePlugins,
} from './space-plugins.js'

/**
 * The plugin catalogue of the cockpit: every plugin, claude.ai connector, Claude Code plugin, `claude mcp add` server
 * and project-defined server is one entry with an origin, and in each space a state. The page reads it as it is; the
 * rules for why an entry is on, off or cannot load are here.
 *
 * Domain layer: rules only, no I/O. Nothing of a secret, an argument or an environment value is ever part of an entry.
 */

/** Where an entry comes from: a cockpit plugin's tier, Claude Code's own config, or the project that defines it. */
export type Origin = PluginTier | 'connector' | 'claude-plugin' | 'claude-server' | 'project'

/**
 * Why an entry is on, off or cannot load in a space:
 * `on` / `off`: its switch, nothing in the way;
 * `needs-sign-in`: switched on, but nobody signed in (a cockpit plugin with no sign-in picked or a refused one, or a
 * server Claude Code noted a sign-in for);
 * `missing-in-account`: switched on, the Claude folder is signed in and its list does not name it any more;
 * `claude-signed-out`: the space's Claude folder is signed out, so no connector or Claude Code plugin server loads;
 * `not-on-token`: the space runs on a token or an API, where those servers never load (its switch is kept);
 * `plugin-off`: a Claude Code plugin's server whose plugin is switched off in the space (Settings › Skills);
 * `off-in-claude-code`: one whose plugin the space's Claude folder enables nowhere (only Claude Code's /plugin enables
 * it). Either way Claude Code does not load the plugin, so not its servers either, whatever their switch (it is kept).
 */
export type EntryState = 'on' | 'off' | 'needs-sign-in' | 'missing-in-account' | 'claude-signed-out' | 'not-on-token' | 'plugin-off' | 'off-in-claude-code'

/** The states of a Claude Code plugin's server that its plugin, not its own switch, keeps off. */
export type PluginOffState = 'plugin-off' | 'off-in-claude-code'

/**
 * How a space's Claude Code signs in: with the account of its Claude folder (signed in or not), with a subscription's
 * token, with an API endpoint, or with nothing. A claude.ai connector and a Claude Code plugin's server load only on an
 * account.
 */
export type ClaudeSide =
  | { kind: 'account'; signedIn: boolean; label: string | null }
  | { kind: 'token' }
  | { kind: 'api' }
  | { kind: 'none' }

export type EntryScope =
  | { kind: 'space' }
  | {
    kind: 'project'
    projectId: string
    projectName: string
    file: string
    /**
     * Space id -> the names of the other projects of that space that define a server of this name (sorted, no repeats).
     * A space switches a project's servers by name, so such a server loads while either is on. A space without one has no key.
     */
    sameNameIn: Record<string, string[]>
  }

/** A space's reading of the entry: its switch and state, or null when the entry is not in scope there (another project's server). */
export type SpaceEntryState = SpaceEntryReading | null

/**
 * An entry in a space: whether it is switched on there and its state; a Claude Code plugin's server its plugin keeps
 * off names that plugin (name@marketplace, as Settings › Skills names it), read from that space's Claude folder.
 */
export type SpaceEntryReading =
  | { on: boolean; state: Exclude<EntryState, PluginOffState> }
  | { on: boolean; state: PluginOffState; claudePlugin: string }

export interface CatalogueEntry {
  /** `plugin:<id>`, `outside:<name>` (as Claude Code names it) or `project:<projectId>:<name>`. */
  id: string
  name: string
  origin: Origin
  parts: PluginPartKind[]
  scope: EntryScope
  /** Cannot be switched off (the brain). */
  locked: boolean
  /** Made by the one-time import of the servers configured outside the plugins. */
  imported: boolean
  addedBy: AddedBy | null
  /** The cockpit can remove it (a custom plugin). */
  removable: boolean
  version: string | null
  installedAt: string | null
  /** A URL's origin or a command without its arguments. */
  target: string
  spaces: Record<string, SpaceEntryState>
}

/** One server `claude mcp list` names (connectors, Claude Code plugins' servers, `claude mcp add` ones). */
export interface ListedServer {
  name: string
  kind: OutsideOn['kind']
  url?: string
  /** As Claude Code prints it, arguments included: only its first word ever leaves here. */
  command?: string
}

/** Whether Claude Code holds a sign-in for a server (from its own files, without asking the server). */
export type SignInState = 'signed-in' | 'needs-sign-in' | 'unknown'

/** What the cockpit read of one space's Claude folder. */
export interface OutsideReading {
  /** What the folder (and the local scope of the space's projects) lists; null when Claude Code could not be asked: unknown, not empty. */
  listed: ListedServer[] | null
  signIns: Record<string, SignInState>
  /** The Claude Code plugins the folder installed, by plugin name (the part before the `@` of its key). */
  installed: Record<string, { version: string | null; installedAt: string | null }>
  /** The same plugins by name@marketplace: whether each loads in this space (application/space-skills.ts claudePluginsIn). */
  plugins: Record<string, ClaudePluginState>
}

export interface CatalogueInput {
  manifests: PluginManifest[]
  state: SpacePlugins
  connections: Connection[]
  /** Now, in ms: whether a sign-in is refused depends on when its token runs out. */
  now: number
  spaces: Array<{ id: string; claude: ClaudeSide }>
  /** By space id; a space absent here was not read yet. */
  outside: Record<string, OutsideReading>
  /** By space id: the servers of the .mcp.json of the projects that space works in. */
  projects: Record<string, FoundProjectServer[]>
}

const BRAIN = 'brain'

/** Whether a plugin cannot be switched off: the brain, which the cockpit keeps whatever the pane's view does. */
export const isLockedPlugin = (pluginId: string): boolean => pluginId === BRAIN

/** What an MCP part runs or reaches: a URL's origin, or a command without its arguments (a bundled server by its file's name). */
export function mcpTargetOf(mcp: McpPart): string {
  if (mcp.transport !== 'stdio') return typeof mcp.url === 'string' ? new URL(mcp.url).origin : 'a URL kept as a secret'
  const first = mcp.args[0]
  return mcp.command.startsWith('${') && typeof first === 'string' ? (first.split(/[\\/]/).pop() ?? first) : mcp.command
}

/** The address a server is reached at, without its path, or the command without its arguments. */
function targetOf(server: { url?: string; command?: string }): string {
  if (server.url) return URL.canParse(server.url) ? new URL(server.url).origin : ''
  return server.command?.trim().split(/\s+/)[0] ?? ''
}

/** Every entry of the catalogue, in a fixed order: the cockpit's plugins, Claude Code's own servers by name, project servers by project. */
export function catalogueFor(input: CatalogueInput): CatalogueEntry[] {
  return [...pluginEntries(input), ...outsideEntries(input), ...projectEntries(input)]
}

function needsSignIn(manifest: PluginManifest): boolean {
  const part = manifest.parts.mcp
  return manifest.auth !== undefined || (part !== undefined && secretsOf(part).length > 0)
}

function pluginState(input: CatalogueInput, manifest: PluginManifest, spaceId: string): SpaceEntryReading {
  const on = isOn(input.state, spaceId, manifest.id)
  if (!on) return { on, state: 'off' }
  if (!needsSignIn(manifest)) return { on, state: 'on' }
  const picked = connectionsIn(input.state, spaceId, manifest.id)
    .map((id) => input.connections.find((connection) => connection.id === id && connection.plugin === manifest.id))
    .filter((connection): connection is Connection => connection !== undefined)
  const refused = picked.some((connection) => connectionHealth(connection, input.now, false) === 'refused')
  return { on, state: picked.length === 0 || refused ? 'needs-sign-in' : 'on' }
}

function pluginEntries(input: CatalogueInput): CatalogueEntry[] {
  return input.manifests.map((manifest) => ({
    id: `plugin:${manifest.id}`,
    name: manifest.name,
    origin: manifest.tier,
    parts: partsOf(manifest),
    scope: { kind: 'space' as const },
    locked: isLockedPlugin(manifest.id),
    imported: input.state.imported.includes(manifest.id),
    addedBy: input.state.addedBy[manifest.id] ?? null,
    removable: manifest.tier === 'custom',
    version: null,
    installedAt: null,
    target: manifest.parts.mcp ? mcpTargetOf(manifest.parts.mcp) : '',
    spaces: Object.fromEntries(input.spaces.map((space) => [space.id, pluginState(input, manifest, space.id)])),
  }))
}

/** The name a Claude Code plugin's server has in `installed`: `plugin:<plugin>:<server>`. */
const pluginNameOf = (serverName: string): string | null => /^plugin:([^:]+):/.exec(serverName)?.[1] ?? null

/**
 * The Claude Code plugin (name@marketplace) whose being off keeps a server from loading in a space, and why (`plugins`:
 * that space's, by name@marketplace, whether each loads there); null where it loads. Claude Code names the server by
 * the plugin's name only: it is off when every plugin of that name is off, and one switched off in Settings › Skills is
 * named before one the folder leaves off, as it has a switch; a server of a plugin not named there is not one this rule
 * knows.
 */
export function pluginOffFor(serverName: string, plugins: Record<string, ClaudePluginState>): { plugin: string; state: PluginOffState } | null {
  const plugin = pluginNameOf(serverName)
  if (!plugin) return null
  const named = Object.entries(plugins).filter(([id]) => id.split('@')[0] === plugin).sort(([a], [b]) => a.localeCompare(b))
  if (named.length === 0 || named.some(([, state]) => state === 'on')) return null
  const switched = named.find(([, state]) => state === 'switched-off')
  return switched ? { plugin: switched[0], state: 'plugin-off' } : { plugin: named[0][0], state: 'off-in-claude-code' }
}

function outsideState(
  input: CatalogueInput,
  space: { id: string; claude: ClaudeSide },
  kind: OutsideOn['kind'],
  name: string,
  on: boolean,
): SpaceEntryReading {
  const reading = input.outside[space.id]
  // A `claude mcp add` server is the folder's own, not the account's: it follows what `claude mcp list` reports.
  if (kind !== 'claude-server') {
    if (space.claude.kind === 'token' || space.claude.kind === 'api') return { on, state: 'not-on-token' }
    if (space.claude.kind === 'account' && !space.claude.signedIn) return { on, state: 'claude-signed-out' }
  }
  const offWith = kind === 'claude-plugin' && reading ? pluginOffFor(name, reading.plugins) : null
  if (offWith) return { on, state: offWith.state, claudePlugin: offWith.plugin }
  if (!on) return { on, state: 'off' }
  const listed = reading?.listed
  if (space.claude.kind === 'account' || kind === 'claude-server') {
    if (listed && !listed.some((server) => server.name === name)) return { on, state: 'missing-in-account' }
  }
  return { on, state: reading?.signIns[name] === 'needs-sign-in' ? 'needs-sign-in' : 'on' }
}

function outsideEntries(input: CatalogueInput): CatalogueEntry[] {
  const known = new Map<string, { kind: OutsideOn['kind']; url?: string; command?: string }>()
  for (const space of input.spaces) {
    for (const server of outsideOnFor(space.id, input.state)) known.set(server.name, { kind: server.kind, ...(server.url ? { url: server.url } : {}) })
  }
  // What a folder lists wins over what a space kept of it: its address and command are the current ones.
  for (const reading of Object.values(input.outside)) {
    for (const server of reading.listed ?? []) known.set(server.name, { kind: server.kind, ...(server.url ? { url: server.url } : {}), ...(server.command ? { command: server.command } : {}) })
  }
  return [...known.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, server]) => {
    const plugin = pluginNameOf(name)
    const installed = plugin ? Object.values(input.outside).map((reading) => reading.installed[plugin]).find((found) => found !== undefined) : undefined
    return {
      id: `outside:${name}`,
      name,
      origin: server.kind,
      parts: ['mcp' as const],
      scope: { kind: 'space' as const },
      locked: false,
      imported: false,
      addedBy: null,
      removable: false,
      version: installed?.version ?? null,
      installedAt: installed?.installedAt ?? null,
      target: targetOf(server),
      spaces: Object.fromEntries(input.spaces.map((space): [string, SpaceEntryState] => {
        const on = outsideOnFor(space.id, input.state).some((kept) => kept.name === name)
        // Another space's folder has it: a space whose own folder is known not to is not offered it, a switch there would fail (SERVER_UNKNOWN), unless it is on there already.
        const listed = input.outside[space.id]?.listed
        if (!on && listed && !listed.some((found) => found.name === name)) return [space.id, null]
        return [space.id, outsideState(input, space, server.kind, name, on)]
      })),
    }
  })
}

function projectEntries(input: CatalogueInput): CatalogueEntry[] {
  const entries = new Map<string, { server: FoundProjectServer; spaces: Record<string, SpaceEntryState>; sameNameIn: Record<string, string[]> }>()
  for (const space of input.spaces) {
    const found = input.projects[space.id] ?? []
    const { on } = projectServersFor(space.id, input.state, found)
    for (const server of found) {
      const id = `project:${server.project}:${server.name}`
      const entry = entries.get(id) ?? { server, spaces: Object.fromEntries(input.spaces.map((other) => [other.id, null])), sameNameIn: {} }
      const others = [...new Set(found.filter((other) => other.name === server.name && other.project !== server.project).map((other) => other.projectName))].sort((a, b) => a.localeCompare(b))
      if (others.length > 0) entry.sameNameIn[space.id] = others
      const isOn = on.includes(server)
      entry.spaces[space.id] = { on: isOn, state: isOn ? 'on' : 'off' }
      entries.set(id, entry)
    }
  }
  return [...entries.entries()]
    .sort(([, a], [, b]) => a.server.projectName.localeCompare(b.server.projectName) || a.server.name.localeCompare(b.server.name))
    .map(([id, { server, spaces, sameNameIn }]) => ({
      id,
      name: server.name,
      origin: 'project' as const,
      parts: ['mcp' as const],
      scope: { kind: 'project' as const, projectId: server.project, projectName: server.projectName, file: server.file, sameNameIn },
      locked: false,
      imported: false,
      addedBy: null,
      removable: false,
      version: null,
      installedAt: null,
        target: targetOf(server),
      spaces,
    }))
}
