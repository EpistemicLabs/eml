import { randomBytes } from 'node:crypto'
import { outsideAllowlist } from '../domain/mcp-allowlist.js'
import { catalogueFor, type CatalogueEntry, type ClaudeSide, type OutsideReading } from '../domain/plugin-catalogue.js'
import type { PluginManifest } from '../domain/plugin-manifest.js'
import {
  awaitsOutsideRepair,
  carryOutsideOn,
  connectionsIn,
  isOn,
  mcpServersFor,
  newSpaceOutside,
  outsideOnFor,
  outsidePendingOff,
  outsideRepaired,
  OUTSIDE_STEP,
  projectServersFor,
  repairOutsideOn,
  setAddedBy,
  setOutsideServer,
  setPlugin,
  setProjectServer,
  type AddedBy,
  type Connection,
  type FoundProjectServer,
  type McpServerConfig,
  type OutsideOn,
  type ProjectServerKey,
  type SpacePlugins,
} from '../domain/space-plugins.js'
import { importMcpServers, type ImportResult, type ImportSource, type ImportSpace } from '../infrastructure/plugins/mcp-import.js'
import type { PluginRegistry } from '../infrastructure/plugins/plugin-registry.js'
import type { PluginStore } from '../infrastructure/plugins/plugin-store.js'

/** What a space's session files carry from its plugins (isolation.ts writeSpaceFiles). */
export interface SpacePluginFiles {
  /** Server name → config, next to the brain in the space's mcp.json. */
  mcpServers: Record<string, McpServerConfig>
  /** The claude.ai connectors and Claude Code plugin servers its sessions may load (domain/mcp-allowlist.ts). */
  outsideOn: OutsideOn[]
  /**
   * Present while the space's outside servers are not carried over yet (domain/space-plugins.ts outsidePendingOff):
   * its sessions load every outside server but these, without an allowlist.
   */
  pendingOff?: string[]
  /**
   * The servers of the projects' own .mcp.json switched on in the space, which its allowlist names and settings.json
   * enables (one the project allows itself is left out: it needs nothing from the space).
   */
  projectOn: Array<{ name: string; url?: string }>
  /** The names of the project servers switched off in the space (settings.json disabledMcpjsonServers). */
  projectOff: string[]
  /** Plugins and outside servers left out, and why. */
  problems: string[]
}

/** The plugins as they stand, read once: what each space's files get. */
export interface PluginSnapshot {
  manifests: PluginManifest[]
  state: SpacePlugins
  filesFor(spaceId: string): SpacePluginFiles
}

const CARRY_STEP = 'carry:switches'

/** The outside servers Claude Code knows in a space's Claude folder now; null when it could not be asked. */
export type OutsideKnown = (space: ImportSpace) => Promise<OutsideOn[] | null>

/**
 * How a space's Claude Code signs in, as far as its outside servers go: on the sign-in of the folder they are read from
 * (`folder`, signed in or not; unknown counts as not), or on something else (a token, none).
 */
export type ClaudeSignIn = { kind: 'folder'; signedIn: boolean } | { kind: 'other' }

/**
 * The outside servers of a space, never read from a signed-out folder: Claude Code lists no claude.ai connector there,
 * and a carry of that list would leave them off for good. Such a space is unknown (null) until its folder is signed in.
 * A space on a token or on none is read as it is.
 */
export function whenSignedIn(outside: OutsideKnown, signInOf: (space: ImportSpace) => Promise<ClaudeSignIn>): OutsideKnown {
  return async (space) => {
    const signIn = await signInOf(space)
    return signIn.kind === 'folder' && !signIn.signedIn ? null : outside(space)
  }
}

/** A space the repair switched outside servers on in, and their names (the Plugins page tells the user, not the log). */
export interface OutsideRepaired {
  spaceId: string
  servers: string[]
}
/** The step that moved the remote servers imported before onto the cockpit's sign-in (requireCockpitSignIn). */
const SIGN_IN_STEP = 'require:cockpit-sign-in'

/**
 * The plugins per space: the switches, the user's connections, and the session files
 * that follow from them. A change rewrites the space's files at once (`rewrite`), so its next session
 * starts with it; a session already running keeps what it started with.
 */
export class SpacePluginService {
  /** Rewrites one space's session files; false when no such space is open. Set once the spaces are. */
  private rewrite: (spaceId: string, files: SpacePluginFiles) => boolean = () => false
  /** The servers the projects of a space define now; none until the spaces are open. Set once they are. */
  private projectServers: (spaceId: string) => FoundProjectServer[] = () => []
  /** The project servers each space's files were last made from, to tell whether a project's .mcp.json changed since. */
  private readonly written = new Map<string, FoundProjectServer[]>()

  constructor(
    private readonly registry: PluginRegistry,
    private readonly store: PluginStore,
    /** What a manifest's ${NAME} placeholders stand for: the node binary, the cockpit's bundles. */
    private readonly vars: Record<string, string> = {},
    /** The relay key of a shared server's sign-in; without it, shared parts run per session. */
    private readonly sharedKey?: (connectionId: string) => string,
  ) {}

  onRewrite(rewrite: (spaceId: string, files: SpacePluginFiles) => boolean): void {
    this.rewrite = rewrite
  }

  /** Where the servers of a space's projects come from (infrastructure/plugins/project-servers.ts): read at every rewrite. */
  onProjectServers(read: (spaceId: string) => FoundProjectServer[]): void {
    this.projectServers = read
  }

  /**
   * A project of the space may have a new .mcp.json: reads the projects' servers again and writes the space's files
   * again when they differ from those its files were last made from. Returns whether it did.
   */
  async rediscover(spaceId: string): Promise<boolean> {
    const before = this.written.get(spaceId) ?? []
    if (sameServers(before, this.projectServers(spaceId))) return false
    await this.refresh(spaceId)
    return true
  }

  /** The servers the projects of a space define in their own .mcp.json now. */
  foundProjectServers(spaceId: string): FoundProjectServer[] {
    return this.projectServers(spaceId)
  }

  /** Switch a project's server on or off in a space; its next session starts with it. */
  async setProjectServer(spaceId: string, key: ProjectServerKey, on: boolean): Promise<void> {
    await this.store.updateSpaces((state) => setProjectServer(state, spaceId, key, on))
    await this.refresh(spaceId)
  }

  /**
   * Every entry of the catalogue: the plugins, the servers of Claude Code's own config and of the projects, each with
   * its state per space (domain/plugin-catalogue.ts). `outside` is what was read of each space's Claude folder, by space.
   */
  async catalogue(spaces: Array<{ id: string; claude: ClaudeSide }>, outside: Record<string, OutsideReading>, now = Date.now()): Promise<CatalogueEntry[]> {
    const [manifests, state, connections] = await Promise.all([this.registry.list(), this.store.spaces(), this.store.connections()])
    const projects = Object.fromEntries(spaces.map((space) => [space.id, this.projectServers(space.id)]))
    return catalogueFor({ manifests, state, connections, now, spaces, outside, projects })
  }

  /**
   * Once per home, before the spaces open: the cockpit-wide switches an older cockpit kept carry over to every
   * space, then the MCP servers configured outside the plugins are imported (mcp-import.ts). The outside servers
   * that load in each space today are carried over apart from it (carryOutside), never on the way to the spaces.
   */
  async setup(spaces: ImportSpace[], legacy: Record<string, boolean>, source: ImportSource, backupsDir: string): Promise<ImportResult> {
    const state = await this.store.spaces()
    if (!state.done.includes(CARRY_STEP)) {
      const manifests = await this.registry.list()
      await this.store.updateSpaces((current) => {
        let next = current
        for (const manifest of manifests) {
          if (!(legacy[manifest.id] ?? manifest.defaultEnabled) || manifest.auth) continue
          for (const space of spaces) next = setPlugin(next, space.id, manifest.id, { connections: [] })
        }
        return { ...next, done: [...next.done, CARRY_STEP] }
      })
    }
    const imported = await importMcpServers(source, spaces, { registry: this.registry, store: this.store, backupsDir })
    await this.requireCockpitSignIn()
    return imported
  }

  /**
   * Once per home: the remote servers imported before the cockpit required its own sign-in for them
   * (domain/space-plugins.ts needsCockpitSignIn) sign in through it from now on. Each stays out of the spaces
   * until the user signs in to it once in Settings › Plugins; the spaces it is on in keep it switched on.
   * Returns the plugins it moved.
   */
  async requireCockpitSignIn(): Promise<string[]> {
    if ((await this.store.spaces()).done.includes(SIGN_IN_STEP)) return []
    const moved: string[] = []
    for (const manifest of await this.registry.custom()) {
      if ((await this.registry.signInThroughCockpit(manifest)).signIn === 'set') moved.push(manifest.id)
    }
    await this.store.updateSpaces((state) => (state.done.includes(SIGN_IN_STEP) ? state : { ...state, done: [...state.done, SIGN_IN_STEP] }))
    return moved
  }

  /**
   * Once per space: it switches on the outside servers that load in it today (domain/space-plugins.ts
   * carryOutsideOn). A space whose servers Claude Code can't tell now stays pending (outsidePendingOff) and is
   * carried at a later call: carried from an empty list, the servers on today would disappear for good. A space on
   * its agent's own runtime needs no list: it gets none. The carried spaces' files are written again. Returns
   * whether every space is carried.
   */
  async carryOutside(spaces: ImportSpace[], outside: OutsideKnown): Promise<boolean> {
    const before = await this.store.spaces()
    if (before.done.includes(OUTSIDE_STEP)) return true
    const asked = spaces.filter((space) => !space.ownRuntime && outsidePendingOff(space.id, before) !== null)
    const answers = await Promise.all(asked.map((space) => outside(space)))
    const known: Record<string, OutsideOn[]> = {}
    asked.forEach((space, at) => { const servers = answers[at]; if (servers) known[space.id] = servers })
    const after = await this.store.updateSpaces((state) => carryOutsideOn(state, spaces, known))
    await this.refreshAll()
    return after.done.includes(OUTSIDE_STEP)
  }

  /**
   * Once per space of `spaces` (domain/space-plugins.ts repairOutsideOn): a space carried while its Claude folder was
   * signed out has no claude.ai connector on its list; it gets the outside servers its folder lists now, but none of
   * its off list. Only such spaces are asked; one whose servers can't be told now (`outside` null: Claude Code missing,
   * the folder still signed out) waits for a later call. Returns whether every given space is done, and the servers
   * switched on per space.
   */
  async repairOutside(spaces: ImportSpace[], outside: OutsideKnown): Promise<{ done: boolean; repaired: OutsideRepaired[] }> {
    const before = await this.store.spaces()
    const asked = spaces.filter((space) => awaitsOutsideRepair(before, space.id))
    const answers = await Promise.all(asked.map((space) => outside(space)))
    const known: Record<string, OutsideOn[]> = {}
    asked.forEach((space, at) => { const servers = answers[at]; if (servers) known[space.id] = servers })
    const repaired: OutsideRepaired[] = []
    const after = await this.store.updateSpaces((state) => {
      const next = repairOutsideOn(state, spaces.map((space) => space.id), known)
      for (const { id } of spaces) {
        const had = new Set(outsideOnFor(id, state).map((server) => server.name))
        const added = outsideOnFor(id, next).filter((server) => !had.has(server.name)).map((server) => server.name)
        if (added.length > 0) repaired.push({ spaceId: id, servers: added })
      }
      return next
    })
    if (repaired.length > 0) await this.refreshAll()
    return { done: spaces.every((space) => outsideRepaired(after, space.id)), repaired }
  }

  async snapshot(): Promise<PluginSnapshot> {
    const [manifests, state, connections] = await Promise.all([this.registry.list(), this.store.spaces(), this.store.connections()])
    return {
      manifests,
      state,
      filesFor: (spaceId) => {
        const { servers, problems } = mcpServersFor(spaceId, state, manifests, connections, this.vars, this.sharedKey)
        const outsideOn = outsideOnFor(spaceId, state)
        const pendingOff = outsidePendingOff(spaceId, state)
        const found = this.projectServers(spaceId)
        this.written.set(spaceId, found)
        const project = projectServersFor(spaceId, state, found)
        const projectOn = project.on.filter((server) => !server.selfAllowed).map((server) => ({ name: server.name, ...(server.url ? { url: server.url } : {}) }))
        // The switch is by name per space (Claude Code's lists are): disabled beats enabled, so a name that another project still has on stays out of it.
        const onNames = new Set(project.on.map((server) => server.name))
        const projectOff = [...new Set(project.off.map((server) => server.name).filter((name) => !onNames.has(name)))]
        return { mcpServers: servers, outsideOn, ...(pendingOff ? { pendingOff } : {}), projectOn, projectOff, problems: [...problems, ...outsideAllowlist(outsideOn).problems] }
      },
    }
  }

  /** Whether a plugin is on in a space, and the part with it. */
  async enabled(spaceId: string, pluginId: string): Promise<boolean> {
    return isOn(await this.store.spaces(), spaceId, pluginId)
  }

  /**
   * Switch a plugin on (with the user's sign-ins it uses there) or off in a space. Switched on
   * without naming any, it keeps the ones it has there, else takes the plugin's only one.
   */
  async setPlugin(spaceId: string, pluginId: string, on: boolean, picked?: string[]): Promise<{ ok: true } | { ok: false; reason: string }> {
    const manifest = await this.registry.get(pluginId)
    if (!manifest) return { ok: false, reason: 'no such plugin' }
    const own = (await this.store.connections()).filter((c) => c.plugin === pluginId)
    if (on && picked?.some((id) => !own.some((c) => c.id === id))) return { ok: false, reason: 'no such connection for this plugin' }
    await this.store.updateSpaces((state) => {
      if (!on) return setPlugin(state, spaceId, pluginId, null)
      const current = connectionsIn(state, spaceId, pluginId)
      const connections = picked ?? (current.length > 0 ? current : own.length === 1 ? [own[0].id] : [])
      return setPlugin(state, spaceId, pluginId, { connections })
    })
    await this.refresh(spaceId)
    return { ok: true }
  }

  /** Switch a claude.ai connector or Claude Code plugin server on (with what the cockpit knows of it now) or off in a space. */
  async setOutside(spaceId: string, server: OutsideOn, on: boolean): Promise<void> {
    await this.store.updateSpaces((state) => setOutsideServer(state, spaceId, server, on))
    await this.refresh(spaceId)
  }

  /** Switch one part of a plugin on or off for every space. */
  async setPart(pluginId: string, part: 'pane' | 'mcp' | 'channel', on: boolean): Promise<void> {
    await this.store.updateSpaces((state) => {
      const off = new Set(state.partsOff[pluginId] ?? [])
      if (on) off.delete(part)
      else off.add(part)
      return { ...state, partsOff: { ...state.partsOff, [pluginId]: [...off] } }
    })
    await this.refreshAll()
  }

  /** Notes which agent session added a plugin (an MCP server an agent added for its space). */
  async recordAddedBy(pluginId: string, by: AddedBy): Promise<void> {
    await this.store.updateSpaces((state) => setAddedBy(state, pluginId, by))
  }

  /** Who added a plugin (an agent's session), or null when the user did or nobody noted it. */
  async addedBy(pluginId: string): Promise<AddedBy | null> {
    return (await this.store.spaces()).addedBy[pluginId] ?? null
  }

  /** A new space starts with the panes of the main space, and no server, outside servers included: those it gets switched on. */
  async adoptSpace(spaceId: string, like: string): Promise<void> {
    const manifests = await this.registry.list()
    await this.store.updateSpaces((state) => manifests
      .filter((m) => m.parts.pane && !m.parts.mcp && !m.parts.channel && isOn(state, like, m.id))
      .reduce((next, m) => setPlugin(next, spaceId, m.id, { connections: [] }), newSpaceOutside(state, spaceId)))
  }

  async connections(): Promise<Connection[]> {
    return this.store.connections()
  }

  /**
   * Keeps a sign-in the user just set up or set again: stamped with the time (the page shows a
   * static secret's age from it), and with a relay key when its server is remote, so sessions reach
   * it through the relay and never see the secret.
   */
  async saveConnection(connection: Connection, now = new Date()): Promise<void> {
    const remote = await this.isRemote(connection.plugin)
    const isNew = !(await this.store.connections()).some((c) => c.id === connection.id)
    const stamped: Connection = {
      ...connection,
      savedAt: now.toISOString(),
      values: remote && !connection.values.relayKey ? { ...connection.values, relayKey: newRelayKey() } : connection.values,
    }
    await this.store.updateConnections((all) => [...all.filter((c) => c.id !== connection.id), stamped])
    // A new sign-in starts working where its plugin is on without one (an OAuth sign-in, a key, a mailbox).
    if (isNew) await this.attachWhereMissing(connection.plugin, connection.id, false)
    await this.refreshAll()
  }

  /**
   * A new sign-in goes to work in the spaces that have its plugin on without any: a sign-in added
   * after the plugin was switched on would otherwise sit unused while the page called it connected.
   * Returns the spaces it was added to.
   */
  async attachWhereMissing(pluginId: string, connectionId: string, refresh = true): Promise<string[]> {
    const added: string[] = []
    await this.store.updateSpaces((state) => Object.entries(state.spaces).reduce((next, [spaceId, space]) => {
      const on = space.plugins[pluginId]
      if (!on || on.connections.length > 0) return next
      added.push(spaceId)
      return setPlugin(next, spaceId, pluginId, { connections: [connectionId] })
    }, state))
    if (added.length > 0 && refresh) await this.refreshAll()
    return added
  }

  /**
   * Once at start: every sign-in of a remote server gets a relay key, so one stored before the relay
   * served static secrets leaves the spaces' mcp.json at the next rewrite. One saved before the cockpit
   * kept the time gets today as its saved time, so its key's age counts from here rather than showing
   * every older key as overdue at once. Returns the ids it changed.
   */
  async ensureRelayKeys(now = new Date()): Promise<string[]> {
    const manifests = await this.registry.list()
    const remote = new Set(manifests.filter((m) => m.parts.mcp && m.parts.mcp.transport !== 'stdio').map((m) => m.id))
    const changed: string[] = []
    await this.store.updateConnections((all) => all.map((c) => {
      if (!remote.has(c.plugin) || (c.values.relayKey && c.savedAt)) return c
      changed.push(c.id)
      return { ...c, savedAt: c.savedAt ?? now.toISOString(), values: c.values.relayKey ? c.values : { ...c.values, relayKey: newRelayKey() } }
    }))
    if (changed.length > 0) await this.refreshAll()
    return changed
  }

  /**
   * A new relay key for a sign-in: the spaces' files get it at once; sessions already running keep the
   * old one and are refused by the relay until they restart. False when there is no such remote sign-in.
   */
  async rotateRelayKey(id: string, now = new Date()): Promise<boolean> {
    let rotated = false
    await this.store.updateConnections((all) => all.map((c) => {
      if (c.id !== id || !c.values.relayKey) return c
      rotated = true
      return { ...c, keyRotatedAt: now.toISOString(), values: { ...c.values, relayKey: newRelayKey() } }
    }))
    if (rotated) await this.refreshAll()
    return rotated
  }

  private async isRemote(pluginId: string): Promise<boolean> {
    const part = (await this.registry.get(pluginId))?.parts.mcp
    return !!part && part.transport !== 'stdio'
  }

  /** Removes a connection; the spaces that used it keep the plugin on with the sign-ins left. */
  async removeConnection(id: string): Promise<boolean> {
    let removed = false
    await this.store.updateConnections((all) => {
      removed = all.some((c) => c.id === id)
      return all.filter((c) => c.id !== id)
    })
    if (removed) {
      await this.store.updateSpaces((state) => ({
        ...state,
        spaces: Object.fromEntries(Object.entries(state.spaces).map(([spaceId, space]) => [spaceId, {
          ...space,
          plugins: Object.fromEntries(Object.entries(space.plugins).map(([pluginId, on]) => [pluginId, { connections: on.connections.filter((c) => c !== id) }])),
        }])),
      }))
      await this.refreshAll()
    }
    return removed
  }

  /** A removed plugin leaves every space. */
  async forget(pluginId: string): Promise<void> {
    await this.store.updateSpaces((state) => setAddedBy(Object.keys(state.spaces).reduce((next, spaceId) => setPlugin(next, spaceId, pluginId, null), state), pluginId, null))
    await this.store.updateConnections((all) => all.filter((c) => c.plugin !== pluginId))
    await this.refreshAll()
  }

  private async refresh(spaceId: string): Promise<void> {
    const snapshot = await this.snapshot()
    this.rewrite(spaceId, snapshot.filesFor(spaceId))
  }

  /** Rewrites every space's session files, after a change outside this service (a plugin's sign-in kind). */
  refreshAllFiles(): Promise<void> {
    return this.refreshAll()
  }

  private async refreshAll(): Promise<void> {
    const snapshot = await this.snapshot()
    for (const spaceId of Object.keys(snapshot.state.spaces)) this.rewrite(spaceId, snapshot.filesFor(spaceId))
  }
}

/** Whether two reads of a space's project servers are the same: the same servers, addresses and commands, allowed alike. */
function sameServers(a: FoundProjectServer[], b: FoundProjectServer[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function newRelayKey(): string {
  return randomBytes(24).toString('base64url')
}
