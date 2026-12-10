import type * as http from 'node:http'
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { partsOf, secretsOf, type McpPart, type PluginManifest } from './domain/plugin-manifest.js'
import { PluginRegistry } from './infrastructure/plugins/plugin-registry.js'
import { PluginStore } from './infrastructure/plugins/plugin-store.js'
import { GoogleSignIn } from './infrastructure/plugins/google-sign-in.js'
import { McpOAuth, oauthValuesOf } from './infrastructure/plugins/mcp-oauth.js'
import { McpRelay, RELAY_PATH, stringValues } from './infrastructure/plugins/mcp-relay.js'
import { SharedMcpHost, sharedLaunchOf } from './infrastructure/plugins/shared-mcp.js'
import { PluginKeys } from './infrastructure/plugins/plugin-keys.js'
import { CallerSigner } from './infrastructure/plugins/caller-assertion.js'
import { asOutsideOn, kindOf as outsideKindOf, type OutsideFolder, type OutsideServer, type OutsideSignIn } from './infrastructure/plugins/outside-servers.js'
import { SpacePluginService } from './application/space-plugins.js'
import { isLockedPlugin, mcpTargetOf, pluginOffFor, type ClaudeSide, type OutsideReading, type PluginOffState } from './domain/plugin-catalogue.js'
import type { ClaudePluginState } from './domain/skill-catalogue.js'
import { connectionHealth, connectionSchema, isOn, needsCockpitSignIn, PART_KINDS, partOn, pluginTargetId, spacesOf, type Connection, type SpacePlugins } from './domain/space-plugins.js'
import { CUSTOM_PLUGINS_FILE, HOST_ROOT, OFFICIAL_PLUGINS_DIR, PLUGINS_HOME } from './paths.js'
import { redactSecrets } from './diagnostics/redact.js'
import type { ListeningPort } from './domain/platform.js'
import { platform } from './infrastructure/platform/index.js'
import { handleRepositoryApi } from './plugins-repository.js'
import { isLocalRequest, readRemoteAccess } from './remote-access.js'
import type { Place, TimeTracker } from './time-tracking.js'
import type { DeviceLinks, LinkView } from './application/device-links.js'

/** Names by space id ('' for the main space), by projectKey and by task id; null when unknown. */
export interface TimeNames {
  spaces: Record<string, string>
  projects: Record<string, string | null>
  tasks: Record<string, string | null>
}

/**
 * The cockpit's plugins: the official
 * ones in plugins/<id>/plugin.json — the project's views, Brain among them, and
 * services such as Gmail — and the user's own custom MCP servers
 * (infrastructure/plugins/plugin-registry.ts). Each space has its own: a plugin
 * is on or off per space, all or nothing, with one of the user's connections
 * where it needs a sign-in (application/space-plugins.ts). A space's sessions
 * start with exactly the MCP servers of its plugins, and without the claude.ai
 * connectors and Claude Code plugin servers switched off in it. Brain off hides
 * only the pane view; the brain itself and the header's Brain tab stay.
 *
 *   GET    /api/plugins?space=                  → { plugins: [PluginView], importNotice, repairNotice }, enabled for that space
 *   PATCH  /api/plugins  { id, enabled, space?, connections? } → in one space (with the sign-ins it uses), or every open one
 *   PATCH  /api/plugins/parts  { id, part, enabled } → a part off or on for every space; `note` when a linked number
 *          could not be unlinked as its channel went off
 *   DELETE /api/plugins/import-notice           → the user has seen the notice about the imported servers
 *   DELETE /api/plugins/repair-notice           → the user has seen the notice about the connectors switched on again
 *   GET    /api/plugins/outside                 → { servers: [{ name, kind, on: [space], off: [space] }] }
 *   PATCH  /api/plugins/outside  { space, server, enabled } → a connector on or off in a space
 *   GET    /api/v1/plugins/catalogue            → { spaces: [{ id, claude, checkedAt, checking }], entries, importNotice, repairNotice }:
 *          every plugin, connector, Claude Code plugin, `claude mcp add` server and project server as one entry with its
 *          origin and, per space, its state (domain/plugin-catalogue.ts). Answered from what is kept: a Claude folder
 *          not read yet is read in the background (`checking: true`, `checkedAt: null`), so the page asks again. A folder
 *          Claude Code could not be asked stays `checking: false, checkedAt: null`. Never an environment value.
 *   PATCH  /api/v1/plugins/catalogue  { space, entry, enabled, connections? } → the same answer. `entry` is an id of the
 *          catalogue: `plugin:<id>`, `outside:<name>`, `project:<projectId>:<name>`; `connections` (plugin entries only)
 *          are the sign-ins it uses there. Refusals carry a code: BAD_REQUEST 400, SPACE_UNKNOWN 404, ENTRY_UNKNOWN 404,
 *          LOCKED 409 (the brain off; a Claude Code plugin's server where its plugin is off: switched off in Settings › Skills,
 *          or enabled nowhere in the space's Claude folder),
 *          REFUSED 400 (the service said no), SERVER_UNKNOWN 422 (no address to name it by).
 *   POST   /api/v1/plugins/catalogue/check  { space } → 202: "Check again": what was read of the space's Claude folder is
 *          dropped and read again in the background, the Claude Code plugins each Claude folder enables with it (as
 *          Settings › Skills' Check again does), and the projects' .mcp.json files are looked at again
 *   GET    /api/plugins/connections             → { connections: [{ id, plugin, label, secrets }] }
 *   POST   /api/plugins/connections  { plugin, label, values } → { connection }
 *   DELETE /api/plugins/connections/<id>        → { removed }
 *   POST   /api/v1/plugins/device-link/<id>/start  { method: 'qr' | 'code', phoneNumber? } → { status }
 *   GET    /api/v1/plugins/device-link/<id>/status → { status }: how far linking the sign-in as a device of the phone is
 *   POST   /api/v1/plugins/device-link/<id>/unlink → { unlinked }: the link ends, the bridge deletes its keys
 *          (these three here or through remote access; 503 while the bridge does not run or starts with the sign-in)
 *   GET|PUT /api/plugins/google/client  { client } → { configured }: the user's own Google OAuth client
 *   POST   /api/plugins/google/sign-in  { plugin } → { url }: Google's consent page
 *   POST   /api/plugins/google/sign-in/finish  { plugin, redirect, slug? } → { connection }
 *   POST   /api/plugins/custom  { id, name, description?, parts: { mcp } } → { plugin }, remotely only with the shell on
 *   DELETE /api/plugins/custom/<id>             → { removed }, remotely only with the shell on
 *   GET    /api/plugins/worktrees/git?projectId= → the project folder's worktrees
 *   GET    /api/plugins/worktrees/ports          → the ports the user's processes listen on
 *   GET    /api/plugins/repository/…            → a checkout's diffs, files and commits (plugins-repository.ts)
 *   DELETE /api/plugins/shell/<id>              → end a Shell plugin terminal (its pane closed)
 *   POST   /api/plugins/time/beat { spaceId, projectId, sessionId, fresh? } → the user is at the cockpit (time-tracking.ts)
 *   GET    /api/plugins/time?days=              → the last days' times, today last, and the sessions' names
 *
 * The Worktrees routes read only: the folder comes from the project registry,
 * never from the request, so a caller can't point them at another path. They
 * are shaped like the capabilities a sandboxed plugin would later call
 * (cockpit-plugin-system-implementation-plan). A pane plugin off in every
 * space answers 404 on its routes, Notes included (/api/notes).
 */

export const pluginRegistry = new PluginRegistry({
  officialDir: OFFICIAL_PLUGINS_DIR,
  customFile: CUSTOM_PLUGINS_FILE,
  log: (line) => console.log(line),
})

/** Which plugin is on in which space, and the user's connections (owner-only, <home>/plugins/). */
export const pluginStore = new PluginStore(PLUGINS_HOME)

/** This cockpit on the loopback address. */
const COCKPIT_LOCAL = `http://127.0.0.1:${Number(process.env.COCKPIT_PORT) || 4317}`

/** What a manifest's ${NAME} placeholders stand for. */
const pluginVars: Record<string, string> = {
  NODE: process.execPath,
  COCKPIT_DIST: path.join(HOST_ROOT, 'dist'),
  // Sessions reach a server the user signed in to here, and a shared server, through the cockpit's relay.
  RELAY: `${COCKPIT_LOCAL}${RELAY_PATH}`,
}

/** Signs who calls a plugin that needs its caller; made per boot, its private key stays in this process. */
export const callerSigner = new CallerSigner()

/** The keys a plugin's own process calls the cockpit back with (domain/plugin-grants.ts). */
export const pluginKeys = new PluginKeys()

/** The MCP servers the cockpit runs once for every session (a stdio part with `shared`, e.g. Gmail). */
export const sharedMcp = new SharedMcpHost({
  keyFile: path.join(PLUGINS_HOME, 'shared-mcp.key'),
  launch: sharedLaunchOf({
    manifest: async (pluginId) => (await pluginRegistry.get(pluginId)) ?? null,
    vars: pluginVars,
    keys: pluginKeys,
    publicKey: callerSigner.publicKey,
    cockpitUrl: COCKPIT_LOCAL,
  }),
  log: (line) => console.log(line),
})

export const spacePlugins = new SpacePluginService(pluginRegistry, pluginStore, pluginVars, (id) => sharedMcp.keyFor(id))

/** OAuth sign-ins to remote MCP servers; the tokens live in the connections. */
export const mcpOAuth = new McpOAuth()

/** The relay sessions reach those servers through (http.ts routes /mcp-relay/ here). */
export const mcpRelay = new McpRelay({
  connections: () => pluginStore.connections(),
  update: async (id, change) => { await pluginStore.updateConnections((all) => all.map((c) => (c.id === id ? change(c) : c))) },
  server: async (pluginId) => {
    const part = (await pluginRegistry.get(pluginId))?.parts.mcp
    return part && part.transport !== 'stdio' ? part : null
  },
  oauth: mcpOAuth,
  isLocal: isLocalRequest,
  shared: sharedMcp,
  part: async (pluginId) => {
    const part = (await pluginRegistry.get(pluginId))?.parts.mcp
    return part?.transport === 'stdio' ? part : null
  },
  pluginOn: async (spaceId, pluginId) => {
    const state = await pluginStore.spaces()
    return isOn(state, spaceId, pluginId) && partOn(state, pluginId, 'mcp')
  },
  signer: callerSigner,
  onRefused: (connection) => signInRefused(connection),
  log: (line) => console.log(line),
})

/** Who is told when a server refuses to renew a sign-in (index.ts: a push to the user's devices). */
let signInRefused: (connection: Connection) => void = () => undefined
export function onSignInRefused(listener: (connection: Connection) => void): void {
  signInRefused = listener
}

/** Google sign-ins with the user's own OAuth client (<home>/plugins/google/, owner-only). */
export const googleSignIn = new GoogleSignIn({ dir: path.join(PLUGINS_HOME, 'google') })

/** The registry and the per-space state a request works on; the cockpit's own unless a test hands its own. */
export interface PluginsContext {
  registry: PluginRegistry
  service: SpacePluginService
  store: PluginStore
  google?: GoogleSignIn
  oauth?: McpOAuth
  /** The shared servers, ended with the sign-in or plugin they serve. */
  shared?: Pick<SharedMcpHost, 'retain'>
}
const defaultContext: PluginsContext = { registry: pluginRegistry, service: spacePlugins, store: pluginStore, google: googleSignIn, oauth: mcpOAuth, shared: sharedMcp }

/** The shared servers that may keep running: one per sign-in, and one per plugin that needs its caller. */
export async function sharedTargets(ctx: { registry: Pick<PluginRegistry, 'list'>; service: Pick<SpacePluginService, 'connections'> }): Promise<string[]> {
  const callers = (await ctx.registry.list()).flatMap((m) => (m.parts.mcp?.transport === 'stdio' && m.parts.mcp.caller ? [pluginTargetId(m.id)] : []))
  return [...(await ctx.service.connections()).map((c) => c.id), ...callers]
}

/** What an OAuth sign-in started from the page becomes once its callback comes: a new sign-in or one signed in again. */
const oauthStarted = new Map<string, { plugin: string; label: string; slug?: string; connection?: string }>()

/** Where every OAuth consent page sends the browser back: the loopback address of this cockpit. */
const OAUTH_CALLBACK = `${COCKPIT_LOCAL}/api/plugins/oauth/callback`

/** The small page the browser shows after an OAuth sign-in, with a way back to the cockpit. */
function oauthPage(res: http.ServerResponse, status: number, title: string, text: string, back: string): void {
  const escape = (value: string) => value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>`
    + `<body style="font:16px system-ui;background:#111;color:#eee;display:grid;place-items:center;min-height:90vh;margin:0 16px">`
    + `<main style="max-width:28rem"><h1 style="font-size:20px">${escape(title)}</h1><p>${escape(text)}</p><p><a style="color:#9cf" href="${escape(back)}">Back to the cockpit</a></p></main>`)
}

/** Whether each plugin is on in any space: the gate of a pane's routes, which serve every space. */
export async function pluginStates(ctx: PluginsContext = defaultContext): Promise<Record<string, boolean>> {
  const state = await ctx.store.spaces()
  return Object.fromEntries((await ctx.registry.list()).map((manifest) => [manifest.id, spacesOf(state, manifest.id).length > 0]))
}

/** A plugin as the page sees it: never a value an MCP part passes, only the names. */
export interface PluginView {
  id: string
  name: string
  description: string
  tier: PluginManifest['tier']
  parts: Array<'pane' | 'mcp' | 'channel'>
  /** The built-in view its pane shows. */
  pane: string | null
  /** The bridge account type its channel serves. */
  channel: string | null
  mcp: { transport: McpPart['transport']; target: string; settings: Array<{ name: string; secret: boolean }> } | null
  auth: PluginManifest['auth'] | null
  /** On in the space the page asked about (or in any space, when it named none). */
  enabled: boolean
  /** Space id → the sign-ins it uses there, for every space it is on in. */
  spaces: Record<string, string[]>
  /** Its parts switched off for every space. */
  partsOff: Array<'pane' | 'mcp' | 'channel'>
  /** Made by the one-time import of the servers configured outside the plugins. */
  imported: boolean
}

export function pluginView(manifest: PluginManifest, state: SpacePlugins, space: string | null): PluginView {
  const spaces = Object.fromEntries(spacesOf(state, manifest.id).map((id) => [id, state.spaces[id]?.plugins[manifest.id]?.connections ?? []]))
  const enabled = space === null ? Object.keys(spaces).length > 0 : space in spaces
  const { pane, mcp, channel } = manifest.parts
  const settings = mcp ? Object.entries(mcp.transport === 'stdio' ? mcp.env : mcp.headers).map(([name, value]) => ({ name, secret: typeof value !== 'string' })) : []
  return {
    id: manifest.id,
    name: manifest.name,
    description: manifest.description,
    tier: manifest.tier,
    parts: partsOf(manifest),
    pane: pane && 'builtin' in pane ? pane.builtin : null,
    channel: channel?.adapter ?? null,
    // The command without its arguments: they may carry a token.
    mcp: mcp ? { transport: mcp.transport, target: mcpTargetOf(mcp), settings } : null,
    auth: manifest.auth ?? null,
    enabled,
    spaces,
    partsOff: state.partsOff[manifest.id] ?? [],
    imported: state.imported.includes(manifest.id),
  }
}

/**
 * A sign-in as the page sees it: never a value, but what it can do now (connectionHealth), when its
 * token runs out, when it was saved, renewed and last used, and the spaces that use it.
 */
export function connectionView(connection: Connection, state: SpacePlugins, now: number, manifest: PluginManifest | null, link: LinkView | null = null) {
  const part = manifest?.parts.mcp
  const staticSecret = !!part && part.transport !== 'stdio' && secretsOf(part).length > 0
  const { values, ...rest } = connection
  const expiresAt = values.expiresAt ? new Date(Number(values.expiresAt)).toISOString() : null
  return {
    ...rest,
    slug: rest.slug ?? null,
    secrets: Object.keys(values).filter((name) => name !== 'relayKey'),
    address: values.address ?? null,
    signInNeeded: rest.signInNeeded ?? false,
    oauth: !!values.tokenEndpoint,
    relayed: !!values.relayKey,
    health: connectionHealth(connection, now, staticSecret),
    expiresAt,
    savedAt: rest.savedAt ?? null,
    renewedAt: rest.renewedAt ?? null,
    usedAt: rest.usedAt ?? null,
    keyRotatedAt: rest.keyRotatedAt ?? null,
    /** A device-link sign-in's link as the bridge last told it; null for another sign-in or before the bridge said. */
    link,
    spaces: Object.entries(state.spaces).filter(([, space]) => space.plugins[connection.plugin]?.connections.includes(connection.id)).map(([id]) => id),
  }
}

async function pluginViews(ctx: PluginsContext, space: string | null): Promise<PluginView[]> {
  const state = await ctx.store.spaces()
  return (await ctx.registry.list()).map((manifest) => pluginView(manifest, state, space))
}

export interface Worktree {
  path: string
  /** null: a detached HEAD. */
  branch: string | null
  head: string
  /** Changed and untracked files. */
  dirty: number
  /** The first of them: `git status --porcelain`'s two-letter code and the path. */
  changes: Array<{ code: string; path: string }>
  /** Commits ahead of / behind the default branch; null without one to compare with. */
  ahead: number | null
  behind: number | null
  /** The newest commits ahead of the default branch. */
  commits: Commit[]
  lastCommit: Commit | null
  /** When the worktree was added; null for the main checkout and where the file system can't tell. */
  createdAt: string | null
  /** The folder the project is linked to (the main checkout or a worktree of it). */
  isProjectFolder: boolean
}

export interface Commit {
  hash: string
  subject: string
  at: string
}

/** How many changed files and commits a worktree lists by name. */
const LISTED = 12

export interface WorktreesGit {
  folder: string
  /** null: the folder is no git repository. */
  base: string | null
  worktrees: Worktree[] | null
}

/** A space as the catalogue reads it: how its Claude Code signs in, and the reader of the Claude folder its sessions run in. */
export interface CatalogueSpace {
  id: string
  claude: ClaudeSide
  folder: OutsideFolder
  /** The servers of local scope the folder keeps for this space's projects (domain/space-plugins.ts localServersOf). */
  local(): OutsideServer[]
}

export interface PluginsApiDeps {
  /** The spaces the catalogue covers (outside-host.ts); without it the catalogue has none. */
  catalogue?: { spaces(): Promise<CatalogueSpace[]> }
  /** The plugins and their per-space state; the cockpit's own when left out. */
  plugins?: PluginsContext
  /** The ids of the open spaces: a switch without a space applies to all of them. */
  spaceIds?: () => string[]
  /** The claude.ai connectors and Claude Code plugin servers a space can switch on. */
  outside?: { list(): Promise<OutsideServer[]>; signIns?(): Promise<Record<string, OutsideSignIn>> }
  /**
   * The Claude Code plugins installed in a space's Claude folder, by name@marketplace: whether each loads there
   * (application/space-skills.ts claudePluginsIn). Without it no plugin counts as off.
   */
  claudePlugins?(spaceId: string): Promise<Record<string, ClaudePluginState>>
  /**
   * Has the skills read the Claude folders again (application/space-skills.ts checkAgain), so what `claudePlugins`
   * says follows what was enabled with /plugin since; it reads in the background.
   */
  checkClaudePlugins?(): Promise<void>
  /**
   * The outside servers of the Claude folder a given space's sessions run in: what `claude mcp list` reports there and
   * the local-scope servers of its projects; null for no such space.
   */
  outsideIn?(spaceId: string): { list(): Promise<OutsideServer[]>; local(): Record<string, OutsideServer[]> } | null
  /** The pane project's folder in the request's space; null: no such project or no folder. */
  projectFolder: (projectId: string) => string | null
  /** The cockpit sessions' running agent processes, pid → session. */
  sessionProcesses?: () => Map<number, PortSession>
  /** Ports the cockpit itself serves, port → what they are ("EML brain server"). */
  ownPorts?: () => Map<number, string>
  ports?: () => Promise<ListeningPort[] | null>
  /** End the Shell plugin's terminal `id` (pty-bridge.ts); whether one ran. */
  endShell?: (id: string) => boolean
  endShells?: () => number
  time?: TimeTracker
  /** What the sidebar calls a session; null when it has no name yet. */
  sessionName?: (sessionId: string) => string | null
  /** The names of the Time view's spaces, projects and tasks, each looked up in its own space. */
  timeNames?: (refs: { projects: Place[]; tasks: Array<{ spaceId: string | null; taskId: string }> }) => Promise<TimeNames>
  git?: Git
  home?: string
  /** Linking a device-link sign-in through the channel bridge (application/device-links.ts). */
  deviceLinks?: Pick<DeviceLinks, 'status' | 'start' | 'unlink' | 'known'>
}

export interface PortSession {
  id: string
  /** What the sidebar calls it; null when it has no name yet. */
  name: string | null
  projectId: string | null
}

/** A listening port as the Worktrees view shows it. */
export interface PortView extends Omit<ListeningPort, 'commandLine' | 'ancestors'> {
  /** The command line with secrets blacked out and the home folder as ~. */
  commandLine: string | null
  /** The cockpit session whose agent started the process (it or a parent of it). */
  session: PortSession | null
  /** The cockpit's own: "EML Cockpit", "EML brain server". */
  label: string | null
  /** Runs outside the user's home folder: the system's, not the user's work. */
  system: boolean
}

export type Json = (res: http.ServerResponse, status: number, payload: unknown) => void
type ReadJson = (req: http.IncomingMessage) => Promise<Record<string, unknown>>
export type Git = (cwd: string, args: string[]) => Promise<string | null>

export const notFound = (json: Json, res: http.ServerResponse, message: string) =>
  json(res, 404, { error: { code: 'NOT_FOUND', message } })

/** What a space keeps of an outside server it switches on: the address (or, stdio, the name) Claude Code reports for it, else null. */
function outsideToSwitchOn(listed: OutsideServer[], name: string): ReturnType<typeof asOutsideOn> | null {
  const found = listed.find((server) => server.name === name)
  const server = found ? asOutsideOn(found) : null
  // The space's allowlist names it by that address or name; without either there is nothing to name it by.
  return server?.url || server?.stdio ? server : null
}

/** Why a Claude Code plugin's server cannot be switched where its plugin is off, by why the plugin is off. */
const PLUGIN_OFF: Record<PluginOffState, string> = {
  'plugin-off': 'Its Claude Code plugin is switched off in this space, and with it its servers. Switch the plugin on in Settings › Skills.',
  'off-in-claude-code': 'Its Claude Code plugin is not enabled in this space\'s Claude folder, so its servers do not load. Enable the plugin with /plugin in a session of this space, then use Check again.',
}

const serverUnknown = (name: string) => `Claude Code reports no address for ${name} in this space's Claude folder; check it with \`claude mcp list\` there.`

/** The Claude Code plugins of a space's folder and whether each loads there (PluginsApiDeps.claudePlugins). */
type ClaudePluginsOf = (spaceId: string) => Promise<Record<string, ClaudePluginState>>

/**
 * Whether each Claude Code plugin loads in a space, as the skills say. When they cannot be read (a broken
 * skills.json, which Settings › Skills reports) no plugin counts as off, so the plugin catalogue still answers.
 */
function claudePluginsOf(deps: PluginsApiDeps): ClaudePluginsOf {
  return async (spaceId) => {
    try {
      return (await deps.claudePlugins?.(spaceId)) ?? {}
    } catch (err) {
      process.stderr.write(`[plugins] the Claude Code plugins of ${spaceId}: ${(err as Error).message}\n`)
      return {}
    }
  }
}

/**
 * The catalogue as the page gets it: answered from what is kept. A Claude folder nothing was read of yet is read in the
 * background (its servers count as unknown until then, never as none), so a cold answer is not held up by `claude mcp list`.
 */
async function catalogueAnswer(ctx: PluginsContext, spaces: CatalogueSpace[], claudePlugins: ClaudePluginsOf) {
  for (const space of spaces) {
    if (space.folder.peek() === null && !space.folder.checking) void space.folder.known()
  }
  const outside: Record<string, OutsideReading> = {}
  for (const space of spaces) {
    const kept = space.folder.peek()
    outside[space.id] = {
      listed: kept ? [...kept, ...space.local()] : null,
      signIns: await space.folder.signIns(),
      installed: space.folder.installed(),
      plugins: await claudePlugins(space.id),
    }
  }
  const state = await ctx.store.spaces()
  const repaired = Object.entries(state.repaired).map(([id, servers]) => ({ id, servers }))
  return {
    spaces: spaces.map((space) => ({
      id: space.id,
      claude: space.claude,
      checkedAt: space.folder.checkedAt === null ? null : new Date(space.folder.checkedAt).toISOString(),
      checking: space.folder.checking,
    })),
    entries: await ctx.service.catalogue(spaces.map(({ id, claude }) => ({ id, claude })), outside),
    importNotice: !state.importNoticeDone && state.imported.length > 0 ? { count: state.imported.length } : null,
    repairNotice: repaired.length > 0 ? { spaces: repaired } : null,
  }
}

export async function handlePluginsApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: PluginsApiDeps,
  url: URL,
  method: string,
  json: Json,
  readJson: ReadJson,
): Promise<boolean> {
  const { pathname } = url
  const ctx = deps.plugins ?? defaultContext
  const { registry, service } = ctx
  if (pathname === '/api/notes' || pathname.startsWith('/api/notes/')) {
    if ((await pluginStates(ctx)).note) return false
    notFound(json, res, 'Notes are switched off (Settings › EML Plugins)')
    return true
  }
  const badRequest = (message: string) => { json(res, 400, { error: { code: 'BAD_REQUEST', message } }); return true }
  if (pathname === '/api/plugins') {
    let space = url.searchParams.get('space')
    if (method === 'PATCH') {
      // { id, enabled, space?, connection? }: on or off in one space, or in every open space without one.
      const body = await readJson(req)
      const known = typeof body.id === 'string' && (await registry.get(body.id)) !== null
      if (!known || typeof body.enabled !== 'boolean') return badRequest('id is a plugin this cockpit knows, enabled a boolean')
      if (body.space !== undefined && typeof body.space !== 'string') return badRequest('space is a space id')
      // `connections` (the sign-ins it uses there) or a single `connection`, the older form of the request.
      const picked = Array.isArray(body.connections) ? body.connections : body.connection === undefined ? undefined : body.connection === null ? [] : [body.connection]
      if (picked !== undefined && !picked.every((c): c is string => typeof c === 'string')) return badRequest('connections is a list of connection ids')
      const id = body.id as string
      space = typeof body.space === 'string' ? body.space : null
      const targets = space !== null ? [space] : (deps.spaceIds?.() ?? [])
      for (const target of targets) {
        const result = await service.setPlugin(target, id, body.enabled, picked)
        if (!result.ok) return badRequest(result.reason)
      }
      // A shell switched off everywhere ends with it, not only at its detach timeout.
      if (id === 'shell' && !body.enabled && !(await pluginStates(ctx)).shell) deps.endShells?.()
    } else if (method !== 'GET') return false
    const state = await ctx.store.spaces()
    // The notice about the import, until the user has seen it: how many servers became plugins.
    const importNotice = !state.importNoticeDone && state.imported.length > 0 ? { count: state.imported.length } : null
    // The notice about the connector repair, until the user has seen it: per space the servers it switched on.
    const repaired = Object.entries(state.repaired).map(([id, servers]) => ({ id, servers }))
    const repairNotice = repaired.length > 0 ? { spaces: repaired } : null
    json(res, 200, { plugins: await pluginViews(ctx, space), importNotice, repairNotice })
    return true
  }
  if (pathname === '/api/plugins/repair-notice' && method === 'DELETE') {
    await ctx.store.updateSpaces((state) => ({ ...state, repaired: {} }))
    json(res, 200, { repairNotice: null })
    return true
  }
  if (pathname === '/api/plugins/import-notice' && method === 'DELETE') {
    await ctx.store.updateSpaces((state) => ({ ...state, importNoticeDone: true }))
    json(res, 200, { importNotice: null })
    return true
  }
  if (pathname === '/api/plugins/parts' && method === 'PATCH') {
    const body = await readJson(req)
    if (typeof body.id !== 'string' || !(await registry.get(body.id)) || !(PART_KINDS as readonly unknown[]).includes(body.part) || typeof body.enabled !== 'boolean') {
      return badRequest('id is a plugin, part one of pane, mcp, channel, enabled a boolean')
    }
    // A linked device's channel off: its link ends on WhatsApp first, so the phone does not keep listing it. The numbers
    // are unlinked side by side, so the switch waits for the bridge once; one that could not be unlinked is named.
    let stillLinked: string[] = []
    if (body.part === 'channel' && !body.enabled && deps.deviceLinks && (await registry.get(body.id))?.auth?.kind === 'device-link') {
      const links = deps.deviceLinks
      const numbers = (await service.connections()).filter((c) => c.plugin === body.id)
      const unlinked = await Promise.all(numbers.map((c) => links.unlink(c.accountId ?? c.id).then((answer) => answer.kind === 'unlinked', () => false)))
      stillLinked = numbers.filter((_c, at) => !unlinked[at]).map((c) => c.label || c.id)
    }
    await service.setPart(body.id, body.part as 'pane' | 'mcp' | 'channel', body.enabled)
    const note = stillLinked.length > 0
      ? `${stillLinked.join(', ')} may still be linked on the phone: the cockpit could not reach WhatsApp to end the link. Remove it there in WhatsApp › Settings › Linked devices.`
      : undefined
    json(res, 200, { plugins: await pluginViews(ctx, null), ...(note ? { note } : {}) })
    return true
  }
  if (pathname === '/api/plugins/outside') {
    // The claude.ai connectors and Claude Code plugin servers, and the spaces each is on in; off in every other.
    const known = await (deps.outside?.list() ?? Promise.resolve([]))
    const kindOf = (name: string) => known.find((s) => s.name === name)?.kind ?? (name.startsWith('plugin:') ? 'claude-plugin' : 'connector')
    if (method === 'PATCH') {
      const body = await readJson(req)
      if (typeof body.space !== 'string' || typeof body.server !== 'string' || typeof body.enabled !== 'boolean') return badRequest('space, server and enabled are needed')
      const name = body.server
      if (body.enabled) {
        const folder = deps.outsideIn?.(body.space)
        const server = outsideToSwitchOn(folder ? [...await folder.list(), ...Object.values(folder.local()).flat()] : [], name)
        if (!server) {
          json(res, 422, { error: { code: 'SERVER_UNKNOWN', message: serverUnknown(name) } })
          return true
        }
        await service.setOutside(body.space, server, true)
      } else {
        await service.setOutside(body.space, { name, kind: kindOf(name) }, false)
      }
    } else if (method !== 'GET') return false
    const state = await ctx.store.spaces()
    const signIns = (await deps.outside?.signIns?.()) ?? {}
    const onIn = (name: string) => Object.entries(state.spaces).filter(([, s]) => s.on?.some((server) => server.name === name)).map(([id]) => id)
    const spaceIds = deps.spaceIds?.() ?? Object.keys(state.spaces)
    const names = new Set([...known.map((s) => s.name), ...Object.values(state.spaces).flatMap((s) => (s.on ?? []).map((server) => server.name))])
    json(res, 200, {
      servers: [...names].sort().map((name) => {
        const on = onIn(name)
        return { name, kind: kindOf(name), on, off: spaceIds.filter((id) => !on.includes(id)), signIn: signIns[name] ?? 'unknown' }
      }),
    })
    return true
  }
  if (pathname === '/api/v1/plugins/catalogue' || pathname === '/api/v1/plugins/catalogue/check') {
    const spaces = (await deps.catalogue?.spaces()) ?? []
    const refuse = (status: number, code: string, message: string) => { json(res, status, { error: { code, message } }); return true }
    const claudePlugins = claudePluginsOf(deps)
    if (pathname === '/api/v1/plugins/catalogue' && method === 'GET') {
      json(res, 200, await catalogueAnswer(ctx, spaces, claudePlugins))
      return true
    }
    if (pathname === '/api/v1/plugins/catalogue/check' && method === 'POST') {
      const body = await readJson(req)
      if (typeof body.space !== 'string') return refuse(400, 'BAD_REQUEST', 'space is a space id')
      const target = spaces.find((space) => space.id === body.space)
      if (!target) return refuse(404, 'SPACE_UNKNOWN', 'no such space')
      target.folder.forget()
      void target.folder.known()
      void deps.checkClaudePlugins?.().catch((err: Error) => process.stderr.write(`[plugins] check again, the Claude Code plugins: ${err.message}\n`))
      await service.rediscover(target.id)
      json(res, 202, { checking: true })
      return true
    }
    if (pathname === '/api/v1/plugins/catalogue' && method === 'PATCH') {
      const body = await readJson(req)
      if (typeof body.space !== 'string' || typeof body.entry !== 'string' || typeof body.enabled !== 'boolean') return refuse(400, 'BAD_REQUEST', 'space and entry are strings, enabled a boolean')
      if (body.connections !== undefined && !(Array.isArray(body.connections) && body.connections.every((c): c is string => typeof c === 'string'))) return refuse(400, 'BAD_REQUEST', 'connections is a list of connection ids')
      const target = spaces.find((space) => space.id === body.space)
      if (!target) return refuse(404, 'SPACE_UNKNOWN', 'no such space')
      const unknown = () => refuse(404, 'ENTRY_UNKNOWN', 'no such entry in the catalogue')
      const [kind, ...rest] = body.entry.split(':')
      const id = rest.join(':')
      if (kind === 'plugin' && id) {
        if (!(await registry.get(id))) return unknown()
        if (isLockedPlugin(id) && !body.enabled) return refuse(409, 'LOCKED', `${id} stays on`)
        const result = await service.setPlugin(target.id, id, body.enabled, body.connections as string[] | undefined)
        if (!result.ok) return refuse(400, 'REFUSED', result.reason)
      } else if (kind === 'outside' && id) {
        const listed = [...((await target.folder.known()) ?? []), ...target.local()]
        const server = body.enabled ? outsideToSwitchOn(listed, id) : null
        if (body.enabled && !server) return refuse(422, 'SERVER_UNKNOWN', serverUnknown(id))
        if (!body.enabled) {
          const on = (await ctx.store.spaces()).spaces[target.id]?.on ?? []
          if (![...listed, ...on].some((known) => known.name === id)) return unknown()
        }
        const offWith = pluginOffFor(id, await claudePlugins(target.id))
        if (offWith) return refuse(409, 'LOCKED', PLUGIN_OFF[offWith.state])
        await service.setOutside(target.id, server ?? { name: id, kind: outsideKindOf(id) }, body.enabled)
      } else if (kind === 'project') {
        const [project, ...named] = rest
        const name = named.join(':')
        if (!project || !name || !service.foundProjectServers(target.id).some((server) => server.project === project && server.name === name)) return unknown()
        await service.setProjectServer(target.id, { project, name }, body.enabled)
      } else return unknown()
      json(res, 200, await catalogueAnswer(ctx, spaces, claudePlugins))
      return true
    }
    return false
  }
  if (pathname.startsWith('/api/plugins/oauth/') && ctx.oauth) {
    // OAuth sign-ins to remote MCP servers (mcp-oauth.ts). The server's consent page always comes
    // back to the loopback address, which every OAuth server accepts for an app on the user's own
    // machine (RFC 8252): on this machine the browser lands on the callback by itself; through remote
    // access it ends on a page that can't load, and the user pastes that address into the page.
    const oauth = ctx.oauth
    /** Ends a started sign-in with what the server sent back: a new sign-in, or one signed in again. */
    const complete = async (state: string, code: string | null, error: string | null): Promise<{ ok: true; id: string; label: string } | { ok: false; status: number; title: string; reason: string }> => {
      const started = oauthStarted.get(state)
      if (!started || !oauth.knows(state)) return { ok: false, status: 400, title: 'Sign-in not found', reason: 'This sign-in was not started here, or it is older than 15 minutes. Start it again in Settings › Plugins.' }
      if (error || !code) {
        oauthStarted.delete(state)
        return { ok: false, status: 400, title: 'Sign-in refused', reason: `The server said: ${error ?? 'no code'}. Nothing was changed.` }
      }
      const finished = await oauth.finish(state, code)
      if (!finished.ok) {
        if (!finished.retryable) oauthStarted.delete(state)
        return { ok: false, status: finished.retryable ? 503 : 400, title: 'Sign-in not finished', reason: finished.reason }
      }
      oauthStarted.delete(state)
      const all = await service.connections()
      const previous = started.connection ? all.find((c) => c.id === started.connection) : undefined
      const id = previous?.id ?? `${started.plugin}-${randomUUID().slice(0, 8)}`
      // The relay key stays across sign-ins, so the sessions' MCP config doesn't change.
      const relayKey = previous?.values.relayKey ?? randomBytes(24).toString('base64url')
      const slug = started.slug ?? previous?.slug
      // Signed in again: when it was used and when its key changed stay; the refusal goes.
      const kept = previous ? { ...(previous.usedAt ? { usedAt: previous.usedAt } : {}), ...(previous.keyRotatedAt ? { keyRotatedAt: previous.keyRotatedAt } : {}) } : {}
      await service.saveConnection({ id, plugin: started.plugin, label: started.label, ...(slug ? { slug } : {}), ...kept, values: { ...stringValues(finished.values), relayKey } })
      const manifest = await registry.get(started.plugin)
      if (manifest?.tier === 'custom' && manifest.auth?.kind !== 'mcp-oauth') {
        await registry.setCustomAuth(manifest.id, { kind: 'mcp-oauth', scopes: [] })
        await service.refreshAllFiles()
      }
      return { ok: true, id, label: started.label }
    }
    if (pathname === '/api/plugins/oauth/sign-in' && method === 'POST') {
      const body = await readJson(req)
      const manifest = typeof body.plugin === 'string' ? await registry.get(body.plugin) : null
      const part = manifest?.parts.mcp
      if (!manifest || !part || part.transport === 'stdio' || typeof part.url !== 'string') return badRequest('plugin is a plugin with a remote MCP server')
      if (body.slug !== undefined && body.slug !== '' && (typeof body.slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,23}$/.test(body.slug))) return badRequest('the short name is lower case letters, digits and dashes')
      const again = typeof body.connection === 'string' ? (await service.connections()).find((c) => c.id === body.connection && c.plugin === manifest.id) : undefined
      if (typeof body.connection === 'string' && !again) return badRequest('connection is a sign-in of this plugin')
      const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 80) : again?.label ?? manifest.name
      const started = await oauth.start(part.url, OAUTH_CALLBACK)
      if (!started.ok) {
        json(res, started.retryable ? 503 : 400, { error: { code: 'OAUTH_REFUSED', message: started.reason, retryable: started.retryable } })
        return true
      }
      oauthStarted.set(started.state, { plugin: manifest.id, label, ...(typeof body.slug === 'string' && body.slug ? { slug: body.slug } : {}), ...(again ? { connection: again.id } : {}) })
      // `paste`: the browser won't reach the loopback callback from where the page is open.
      json(res, 200, { url: started.url, paste: !isLocalRequest(req) })
      return true
    }
    if (pathname === '/api/plugins/oauth/callback' && method === 'GET') {
      const done = await complete(url.searchParams.get('state') ?? '', url.searchParams.get('code'), url.searchParams.get('error'))
      if (done.ok) oauthPage(res, 200, 'Signed in', `${done.label} is signed in. Pick it in the spaces that should use it (Settings › Plugins); sessions started from now on use it.`, '/')
      else oauthPage(res, done.status, done.title, done.reason, '/')
      return true
    }
    if (pathname === '/api/plugins/oauth/finish' && method === 'POST') {
      // { redirect }: the address the browser ended on after the consent page, pasted by the user.
      const body = await readJson(req)
      let back: URL
      try {
        back = new URL(String(body.redirect ?? '').trim())
      } catch {
        return badRequest('Paste the whole address from the browser, starting with http://127.0.0.1')
      }
      const done = await complete(back.searchParams.get('state') ?? '', back.searchParams.get('code'), back.searchParams.get('error'))
      if (done.ok) json(res, 200, { connection: { id: done.id, label: done.label } })
      else json(res, done.status, { error: { code: done.status === 503 ? 'RETRY' : 'OAUTH_REFUSED', message: done.reason, retryable: done.status === 503 } })
      return true
    }
    return false
  }
  if (pathname.startsWith('/api/plugins/google/') && ctx.google) {
    // A Google sign-in with the user's own OAuth client: the client once, then consent and the
    // address the browser ended on (google-sign-in.ts). Like the connections, for the user's own logins.
    const google = ctx.google
    if (pathname === '/api/plugins/google/client') {
      // A sign-in made before (e.g. the bridge's accounts file) names the client it was made with.
      const fromSignIns = (await service.connections()).filter((c) => c.values.credentialsFile && c.values.credentialsFile !== google.clientFile)
      if (method === 'PUT') {
        const body = await readJson(req)
        const from = typeof body.fromConnection === 'string' ? fromSignIns.find((c) => c.id === body.fromConnection) : undefined
        let client: unknown = body.client
        if (from) {
          try {
            client = await fs.readFile(from.values.credentialsFile, 'utf8')
          } catch {
            return badRequest('The client file of that sign-in cannot be read')
          }
        }
        const saved = await google.saveClient(client)
        if (!saved.ok) return badRequest(saved.reason)
      } else if (method !== 'GET') return false
      json(res, 200, { configured: (await google.client()) !== null, fromSignIns: fromSignIns.map((c) => ({ id: c.id, label: c.label })) })
      return true
    }
    if (pathname === '/api/plugins/google/sign-in' && method === 'POST') {
      const body = await readJson(req)
      const manifest = typeof body.plugin === 'string' ? await registry.get(body.plugin) : null
      if (!manifest || manifest.auth?.kind !== 'google-oauth') return badRequest('plugin is a plugin that signs in with Google')
      // Signed in again, a mailbox gets a token file of its own in the cockpit home: a file another
      // program keeps (a sign-in made before the plugins) is never written. finish matches it by address.
      const started = await google.start(manifest.auth.scopes)
      if (!started.ok) return badRequest(started.reason)
      json(res, 200, { url: started.url })
      return true
    }
    if (pathname === '/api/plugins/google/sign-in/finish' && method === 'POST') {
      const body = await readJson(req)
      if (typeof body.plugin !== 'string' || !(await registry.get(body.plugin)) || typeof body.redirect !== 'string') return badRequest('plugin and redirect (the address the browser ended on) are needed')
      if (body.slug !== undefined && (typeof body.slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,23}$/.test(body.slug))) return badRequest('the short name is lower case letters, digits and dashes')
      const finished = await google.finish(body.redirect)
      if (!finished.ok) {
        // The code says what happened; 503 only where trying the same address again can help.
        json(res, finished.retryable ? 503 : 400, { error: { code: finished.code, message: finished.reason, retryable: finished.retryable } })
        return true
      }
      const { address, credentialsFile, tokenFile } = finished.signedIn
      const all = await service.connections()
      const again = all.find((c) => c.plugin === body.plugin && c.values.address?.toLowerCase() === address.toLowerCase())
      // An id that doesn't name the mailbox: it shows up in logs and file names.
      const id = again?.id ?? `${body.plugin}-${randomUUID().slice(0, 8)}`
      const connection = { id, plugin: body.plugin, label: address, ...(typeof body.slug === 'string' ? { slug: body.slug } : again?.slug ? { slug: again.slug } : {}), values: { address, credentialsFile, tokenFile } }
      await service.saveConnection(connection)
      json(res, 200, { connection: { id, plugin: connection.plugin, label: address, slug: connection.slug ?? null, secrets: Object.keys(connection.values), again: !!again } })
      return true
    }
    return false
  }
  const linking = /^\/api\/v1\/plugins\/device-link\/([a-z0-9][a-z0-9-]{0,62})\/(start|status|unlink)$/.exec(pathname)
  if (linking?.[1] && linking[2]) return deviceLink(req, res, deps, ctx, linking[1], linking[2], method, json, readJson)
  if (pathname === '/api/plugins/connections' || pathname.startsWith('/api/plugins/connections/')) {
    // Sign-ins and secrets: set up by the user here or through remote access (remote.json lets
    // only the user's own tailnet logins in); their values are never sent back.
    if (pathname === '/api/plugins/connections' && method === 'GET') {
      const state = await ctx.store.spaces()
      const now = Date.now()
      const manifests = await registry.list()
      json(res, 200, {
        connections: (await service.connections()).map((connection) => {
          const manifest = manifests.find((m) => m.id === connection.plugin) ?? null
          const link = manifest?.auth?.kind === 'device-link' ? deps.deviceLinks?.known(connection.accountId ?? connection.id) ?? null : null
          return connectionView(connection, state, now, manifest, link)
        }),
      })
      return true
    }
    const rotating = /^\/api\/plugins\/connections\/([a-z0-9][a-z0-9-]{0,62})\/rotate-key$/.exec(pathname)?.[1]
    if (rotating && method === 'POST') {
      // A new relay key: the spaces' files change now, running sessions need a restart to reach the server again.
      const rotated = await service.rotateRelayKey(rotating)
      json(res, rotated ? 200 : 404, rotated ? { rotated: true } : { error: { code: 'NOT_FOUND', message: 'No sign-in with a relay key under this id' } })
      return true
    }
    if (pathname === '/api/plugins/connections' && method === 'POST') {
      const body = await readJson(req)
      if (typeof body.plugin !== 'string' || !(await registry.get(body.plugin))) return badRequest('plugin is a plugin this cockpit knows')
      const id = `${body.plugin}-${randomUUID().slice(0, 8)}`
      // The relay key is the cockpit's to make: one sent along is dropped.
      const { relayKey: _dropped, ...values } = (body.values && typeof body.values === 'object' ? body.values : {}) as Record<string, unknown>
      const parsed = connectionSchema.safeParse({ id, plugin: body.plugin, label: body.label ?? '', ...(body.slug ? { slug: body.slug } : {}), ...(body.parts ? { parts: body.parts } : {}), values })
      if (!parsed.success) return badRequest('label is a short text, values maps names to strings, parts lists pane, mcp or channel')
      await service.saveConnection(parsed.data)
      json(res, 201, { connection: { id, plugin: parsed.data.plugin, label: parsed.data.label, secrets: Object.keys(parsed.data.values).filter((name) => name !== 'relayKey') } })
      return true
    }
    const connectionId = /^\/api\/plugins\/connections\/([a-z0-9][a-z0-9-]{0,62})$/.exec(pathname)?.[1]
    if (connectionId && method === 'DELETE') {
      const gone = (await service.connections()).find((c) => c.id === connectionId)
      // A linked device ends its link on WhatsApp too; the bridge deletes its keys at its next start in any case.
      if (gone && deps.deviceLinks && (await registry.get(gone.plugin))?.auth?.kind === 'device-link') await deps.deviceLinks.unlink(gone.accountId ?? gone.id)
      const removed = await service.removeConnection(connectionId)
      // An OAuth sign-in's grant ends at its server too, where the server offers that (RFC 7009).
      const granted = gone ? oauthValuesOf(gone.values) : null
      // Not awaited: a slow revocation endpoint must not hold up the page; the sign-in is gone here already.
      const revoked = !!(removed && granted?.revocationEndpoint && ctx.oauth)
      if (revoked && granted && ctx.oauth) void ctx.oauth.revoke(granted).then((ok) => { if (!ok) console.log(`[plugins] revoking the removed sign-in ${connectionId} at its server failed`) })
      if (removed) ctx.shared?.retain(await sharedTargets(ctx))
      // A token file the cockpit wrote for the sign-in goes with it; one another program keeps stays.
      const tokenFile = gone?.values.tokenFile
      if (removed && tokenFile && ctx.google && path.dirname(path.resolve(tokenFile)) === path.resolve(path.dirname(ctx.google.clientFile))) {
        await fs.rm(tokenFile, { force: true })
      }
      json(res, removed ? 200 : 404, removed ? { removed: true, revoked } : { error: { code: 'NOT_FOUND', message: 'No connection with this id' } })
      return true
    }
    return false
  }
  if (pathname === '/api/plugins/custom' || pathname.startsWith('/api/plugins/custom/')) {
    // A custom MCP server runs a command with the user's rights, as a shell would: added from elsewhere
    // only where the Shell plugin may open too (`eml-cockpit remote shell on`). Removing one runs nothing.
    if (method !== 'DELETE' && !isLocalRequest(req) && !readRemoteAccess().shell) {
      json(res, 403, { error: { code: 'FORBIDDEN', message: 'Custom MCP servers are added on the cockpit\'s machine, or remotely after `eml-cockpit remote shell on`' } })
      return true
    }
    if (pathname === '/api/plugins/custom' && method === 'POST') {
      const body = await readJson(req)
      const parts = body.parts && typeof body.parts === 'object' ? Object.keys(body.parts) : []
      // "Add custom MCP": an MCP server only. A custom plugin with a pane comes from promoting a community one.
      if (parts.some((part) => part !== 'mcp')) return badRequest('A custom MCP plugin has an mcp part only')
      const result = await registry.addCustom(body)
      if (!result.ok) return badRequest(result.reason)
      // A remote server without a key of its own signs in through the cockpit, once for every model and space.
      const manifest = needsCockpitSignIn(result.manifest) && await registry.setCustomAuth(result.manifest.id, { kind: 'mcp-oauth', scopes: [] })
        ? { ...result.manifest, auth: { kind: 'mcp-oauth' as const, scopes: [] } }
        : result.manifest
      json(res, 201, { plugin: pluginView(manifest, await ctx.store.spaces(), null) })
      return true
    }
    const customId = /^\/api\/plugins\/custom\/([a-z][a-z0-9-]{0,39})$/.exec(pathname)?.[1]
    if (customId && method === 'DELETE') {
      const removed = await registry.removeCustom(customId)
      if (removed) {
        await service.forget(customId)
        ctx.shared?.retain(await sharedTargets(ctx))
      }
      json(res, removed ? 200 : 404, removed ? { removed: true } : { error: { code: 'NOT_FOUND', message: 'No custom plugin with this id' } })
      return true
    }
    return false
  }
  // The Shell plugin's terminal runs over the terminal socket (pty-bridge.ts); its pane closed, it ends here.
  const shellId = /^\/api\/plugins\/shell\/([a-zA-Z0-9_.\-:]+)$/.exec(pathname)?.[1]
  if (shellId && method === 'DELETE') {
    // Who may open a shell may end one: this machine, remotely only with `eml-cockpit remote shell on`.
    if (!isLocalRequest(req) && !readRemoteAccess().shell) {
      json(res, 403, { error: { code: 'FORBIDDEN', message: 'The shell is ended on this machine only' } })
      return true
    }
    json(res, 200, { ended: deps.endShell?.(shellId) ?? false })
    return true
  }
  if (pathname === '/api/plugins/time' || pathname === '/api/plugins/time/beat') {
    if (!deps.time) return false
    if (!(await pluginStates(ctx)).time) {
      notFound(json, res, 'Time is switched off (Settings › EML Plugins)')
      return true
    }
    if (pathname === '/api/plugins/time/beat' && method === 'POST') {
      const body = await readJson(req)
      // Ids as the cockpit makes them; anything else counts as none.
      const id = (value: unknown) => (typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : null)
      await deps.time.beat({ spaceId: id(body.spaceId), projectId: id(body.projectId), sessionId: id(body.sessionId) }, body.fresh === true)
      json(res, 200, { ok: true })
      return true
    }
    if (pathname !== '/api/plugins/time' || method !== 'GET') return false
    const days = deps.time.days(Math.min(Math.max(Number(url.searchParams.get('days')) || 7, 1), 31))
    const ids = new Set(days.flatMap((day) => Object.keys(day.sessions)))
    const sessions = Object.fromEntries([...ids].map((sid) => [sid, deps.sessionName?.(sid) ?? null]))
    const projects = [...new Map(days.flatMap((day) => Object.entries(day.projects))).values()]
    const tasks = [...new Map(days.flatMap((day) => Object.entries(day.tasks))).entries()].map(([taskId, t]) => ({ spaceId: t.spaceId, taskId }))
    const names = (await deps.timeNames?.({ projects, tasks })) ?? { spaces: {}, projects: {}, tasks: {} }
    json(res, 200, { days, names: { ...names, sessions } })
    return true
  }
  if (pathname.startsWith('/api/plugins/repository/') && method === 'GET') {
    if (!(await pluginStates(ctx)).repository) {
      notFound(json, res, 'Repository is switched off (Settings › EML Plugins)')
      return true
    }
    return handleRepositoryApi(res, deps, url, json)
  }
  if (!pathname.startsWith('/api/plugins/worktrees/') || method !== 'GET') return false
  if (!(await pluginStates(ctx)).worktrees) {
    notFound(json, res, 'Worktrees is switched off (Settings › EML Plugins)')
    return true
  }
  const what = pathname.slice('/api/plugins/worktrees/'.length)
  if (what === 'ports') {
    // Every local process's command line: for this machine, not for a remote viewer.
    if (!isLocalRequest(req)) {
      json(res, 403, { error: { code: 'FORBIDDEN', message: 'The port list is shown on this machine only' } })
      return true
    }
    const ports = await (deps.ports ?? platform.listeningPorts)()
    json(res, 200, { ports: ports && describePorts(ports, deps) })
    return true
  }
  if (what === 'git') {
    const folder = deps.projectFolder(url.searchParams.get('projectId') ?? '')
    if (!folder) {
      notFound(json, res, 'This project has no folder')
      return true
    }
    json(res, 200, await worktreesGit(folder, deps.git ?? runGit))
    return true
  }
  return false
}

/** Who a port belongs to: a session's process tree, the cockpit itself, the system. */
export function describePorts(ports: ListeningPort[], deps: PluginsApiDeps): PortView[] {
  const home = deps.home ?? os.homedir()
  const sessions = deps.sessionProcesses?.() ?? new Map<number, PortSession>()
  const own = deps.ownPorts?.() ?? new Map<number, string>()
  // Either separator: Windows command lines may write the home folder with / or \.
  const atHome = (text: string) => [`${home}/`, `${home}\\`].reduce((out, prefix) => out.split(prefix).join(`~${prefix.slice(-1)}`), text)
  const inHome = (folder: string) => {
    const rel = path.relative(home, folder)
    return !rel.startsWith('..') && !path.isAbsolute(rel)
  }
  const labelOf = (port: ListeningPort) => own.get(port.port) ?? (port.pid === process.pid ? 'EML Cockpit' : ownProcess(port.commandLine ?? ''))
  // The cockpit hosts among the ports (this one, the installed app, a dev checkout): pid → their port.
  const hosts = new Map(ports.filter((port) => labelOf(port) === 'EML Cockpit').map((port) => [port.pid, port.port]))
  return ports.map((port) => {
    const { ancestors, commandLine, ...rest } = port
    const owner = [port.pid, ...ancestors].find((pid) => sessions.has(pid))
    // A session of a cockpit whose sessions this host doesn't know: its agent runs below that host.
    const host = owner === undefined ? ancestors.find((pid) => hosts.has(pid)) : undefined
    return {
      ...rest,
      commandLine: commandLine && atHome(redactSecrets(commandLine)),
      session: owner === undefined ? null : sessions.get(owner) ?? null,
      label: labelOf(port) ?? (host === undefined ? null : `Session in EML Cockpit :${hosts.get(host)}`),
      system: !port.cwd || !inHome(port.cwd),
    }
  })
}

/** Another cockpit's host or brain server (the installed app, a dev checkout), told by the script it runs. */
function ownProcess(commandLine: string): string | null {
  if (/brain-watchdog\.js|eml-cockpit\/dist\/brain/.test(commandLine)) return 'EML brain server'
  if (/eml-cockpit\/dist\/index\.js|cockpit\/host\/src\/index\.ts|tsx\/dist\/cli\.mjs watch src\/index\.ts/.test(commandLine)) return 'EML Cockpit'
  return null
}

// --no-optional-locks: git status would otherwise refresh the index and hold
// index.lock for a moment, and an agent's git add or commit in that worktree
// at the same moment would fail.
export const gitRunner = (maxBuffer: number): Git => (cwd, args) => new Promise((resolve) => {
  execFile('git', ['--no-optional-locks', '-C', cwd, ...args], { timeout: 10_000, maxBuffer }, (err, out) => resolve(err ? null : String(out)))
})

const runGit = gitRunner(4 * 1024 * 1024)

/** The repository's worktrees, each compared with the default branch. */
export async function worktreesGit(folder: string, git: Git): Promise<WorktreesGit> {
  const list = await git(folder, ['worktree', 'list', '--porcelain'])
  if (list === null) return { folder, base: null, worktrees: null }
  const base = await defaultBranch(folder, git)
  const own = await git(folder, ['rev-parse', '--show-toplevel'])
  const projectRoot = own?.trim() ? path.resolve(own.trim()) : path.resolve(folder)
  const worktrees = await Promise.all(parseWorktrees(list).map(async (wt): Promise<Worktree> => {
    const [status, counts, last, ahead, gitDir] = await Promise.all([
      git(wt.path, ['status', '--porcelain']),
      base ? git(wt.path, ['rev-list', '--left-right', '--count', `${base}...HEAD`]) : Promise.resolve(null),
      git(wt.path, ['log', '-1', `--format=${COMMIT_FORMAT}`]),
      base ? git(wt.path, ['log', `-${LISTED}`, `--format=${COMMIT_FORMAT}`, `${base}..HEAD`]) : Promise.resolve(null),
      git(wt.path, ['rev-parse', '--absolute-git-dir']),
    ])
    const [behindCount, aheadCount] = counts?.trim().split(/\s+/).map(Number) ?? []
    const changed = status === null ? [] : status.split('\n').filter(Boolean)
    return {
      ...wt,
      dirty: changed.length,
      changes: changed.slice(0, LISTED).map((line) => ({ code: line.slice(0, 2), path: line.slice(3) })),
      ahead: Number.isInteger(aheadCount) ? aheadCount : null,
      behind: Number.isInteger(behindCount) ? behindCount : null,
      commits: parseCommits(ahead ?? ''),
      lastCommit: parseCommits(last ?? '')[0] ?? null,
      createdAt: await worktreeAdded(gitDir?.trim() ?? ''),
      isProjectFolder: path.resolve(wt.path) === projectRoot,
    }
  }))
  return { folder, base, worktrees }
}

const COMMIT_FORMAT = '%h%x00%s%x00%cI'

function parseCommits(output: string): Commit[] {
  return output.split('\n').filter(Boolean).map((line) => {
    const [hash, subject, at] = line.split('\0')
    return { hash, subject: subject ?? '', at: at ?? '' }
  })
}

/** A linked worktree's git dir is `<repo>/.git/worktrees/<name>`, made by `git worktree add`. */
async function worktreeAdded(gitDir: string): Promise<string | null> {
  if (path.basename(path.dirname(gitDir)) !== 'worktrees') return null
  try {
    const stat = await fs.stat(gitDir)
    return (stat.birthtimeMs > 0 ? stat.birthtime : stat.ctime).toISOString()
  } catch {
    return null
  }
}

/** origin's default branch when there is a remote, else a local main or master. */
export async function defaultBranch(folder: string, git: Git): Promise<string | null> {
  const remote = (await git(folder, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']))?.trim()
  if (remote) return remote
  for (const name of ['main', 'master']) {
    if (await git(folder, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) !== null) return name
  }
  return null
}

/** `git worktree list --porcelain`: blocks of `worktree <path>`, `HEAD <sha>`, `branch refs/heads/<name>` | `detached`. */
export function parseWorktrees(output: string): Array<Pick<Worktree, 'path' | 'branch' | 'head'>> {
  return output.split('\n\n').flatMap((block) => {
    const lines = block.split('\n')
    const field = (key: string) => lines.find((line) => line.startsWith(`${key} `))?.slice(key.length + 1)
    const wtPath = field('worktree')
    if (!wtPath || lines.includes('bare')) return []
    const branch = field('branch')
    // git writes / on every OS; the system's own form matches the folders the hooks report.
    return [{ path: path.resolve(wtPath), branch: branch ? branch.replace(/^refs\/heads\//, '') : null, head: field('HEAD') ?? '' }]
  })
}

/**
 * Linking a device-link sign-in (WhatsApp) as a device of the user's phone, through the bridge: here or through remote
 * access like the other sign-ins (remote.json lets only the user's own tailnet logins in).
 */
async function deviceLink(req: http.IncomingMessage, res: http.ServerResponse, deps: PluginsApiDeps, ctx: PluginsContext, connectionId: string, action: string, method: string, json: Json, readJson: ReadJson): Promise<boolean> {
  if ((action === 'status') !== (method === 'GET') || (method !== 'GET' && method !== 'POST')) return false
  const connection = (await ctx.service.connections()).find((c) => c.id === connectionId)
  const manifest = connection ? await ctx.registry.get(connection.plugin) : null
  if (!connection || manifest?.auth?.kind !== 'device-link' || !deps.deviceLinks) {
    notFound(json, res, 'No sign-in to link under this id')
    return true
  }
  const accountId = connection.accountId ?? connection.id
  let answer: Awaited<ReturnType<DeviceLinks['status']>> | Awaited<ReturnType<DeviceLinks['unlink']>>
  if (action === 'start') {
    const body = await readJson(req)
    const how = body.method
    const digits = typeof body.phoneNumber === 'string' ? body.phoneNumber.replace(/[\s()./-]/g, '') : ''
    const phoneNumber = /^\+?\d{6,15}$/.test(digits) ? digits : undefined
    if ((how !== 'qr' && how !== 'code') || (how === 'code' && !phoneNumber)) {
      json(res, 400, { error: { code: 'INVALID_INPUT', message: 'method is qr, or code with the phone number in international form' } })
      return true
    }
    answer = await deps.deviceLinks.start(accountId, how, phoneNumber)
  } else if (action === 'status') {
    answer = await deps.deviceLinks.status(accountId)
  } else {
    answer = await deps.deviceLinks.unlink(accountId)
  }
  if (answer.kind === 'link') json(res, 200, { status: answer.status })
  else if (answer.kind === 'unlinked') json(res, 200, { unlinked: true })
  else if (answer.kind === 'off') json(res, 503, { error: { code: 'BRIDGE_OFF', message: 'The channel bridge does not run now; try again in a moment', retryable: true } })
  else if (answer.reason === 'unknown_account') json(res, 503, { error: { code: 'BRIDGE_STARTING', message: 'The channel bridge starts with this sign-in; try again in a moment', retryable: true } })
  else json(res, 409, { error: { code: answer.reason.toUpperCase(), message: `The channel bridge said: ${answer.reason}`, retryable: answer.retryable } })
  return true
}
