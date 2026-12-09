import { randomBytes, timingSafeEqual } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { BrainProjectsClient } from './brain-projects.js'
import { NotesWatcher } from './notes-api.js'
import { ProjectRegistry, MAIN_REGISTRY_FILE } from './project-registry.js'
import { removeSpaceFiles, runtimeMcpConfigPath, writeRuntimeFiles, writeSpaceFiles, type SpaceFiles } from './infrastructure/providers/claude/isolation.js'
import type { SpaceUse } from './domain/space-use.js'
import { SWITCHING_PROBLEM } from './application/space-use.js'
import { homeSpaceRuntime, openSpaceRuntime, type OwnSpaceRuntime, type SpaceRuntime } from './agent-runtime.js'
import { agentTempDir } from './infrastructure/agent-folders.js'
import { codexConfigFile } from './infrastructure/providers/codex/index.js'
import { qwenSettingsFile } from './infrastructure/providers/qwen/index.js'
import type { SpacePluginFiles } from './application/space-plugins.js'
import type { AgentProvider, ProviderId, SessionSpace } from './domain/agent-provider.js'
import { HOME_LOGIN_ID, resolveSpaceLogin, resumeProblem, type SessionLogin } from './domain/login.js'
import { DEFAULT_SPACE_COLOR, type SpaceColor } from './domain/space-color.js'
import { chromeWorksOn } from './domain/subscription.js'
import { COCKPIT_FOLDERS_DIR, COCKPIT_HOME, loginById, spaceConfigDir, spaceEmlDir } from './paths.js'
import { readCockpitConfig, updateCockpitConfig, type CockpitConfig } from './config.js'
import type { LoginSpaces } from './application/logins.js'

/**
 * A brain space is one brain the cockpit works with (decision
 * cockpit-naming-desks-spaces): its token, the session files that reach it,
 * and the host-side state that belongs to that brain — its project list, the
 * cockpit's local project registry, its notes. The main space is the local
 * brain the home was provisioned with; further local brains (Settings ›
 * Brain › New space) and, later, shared team brains join the same registry.
 *
 * A space holds work; the identity its sessions run with is the bound
 * agent's brain (agents.ts; decision cockpit-identity-agent-brain). A session
 * only ever gets the files of its own space, and those carry the space's
 * per-boot MCP token, never a brain token — the privacy boundary between
 * spaces is the token, not a filter. Every desk, session and project belongs
 * to exactly one space.
 */
export interface BrainSpace {
  /** The brain's id in control.db. */
  id: string
  /** Display name (cockpit config; "Main" for the main space unless renamed). */
  name: string
  /** The agent this space binds (agents.ts), or null: its sessions then get no brain until one is bound. */
  agent: string | null
  /** Why the agent upgrade left this space unbound (agent-upgrade.ts), with the report's folder; null when bound or never tried. */
  upgrade: UpgradeState | null
  /** The space the home was provisioned with. */
  main: boolean
  /**
   * v0.21: a shared brain (team-space.ts) — true when the brain server says
   * so (GET /team), false for a local brain, null while the host could not ask.
   */
  shared: boolean | null
  /** What tells it apart in this cockpit. */
  color: SpaceColor
  /** The runtime its sessions run in (agent-runtime.ts): the bound agent's own ('own'), else its login's ('home'). */
  use?: SpaceUse
  /** It switches its subscriptions now (application/space-use.ts): nothing starts in it until that is done. */
  switching?: boolean
  runtime: SpaceRuntime
  /** The login its sessions run on (domain/login.ts); a runtime of its own wins over it. */
  login: SessionLogin
  /** Why its sessions can't start on its login (the one it names is gone); null when they can. */
  loginProblem: string | null
  /** How the session ledger keys this space: null for main (its pre-spaces entries carry no space), else the id. */
  ledgerKey: string | null
  /** Base URL of the brain server this space's brain lives on. */
  url: string
  token: string
  /**
   * Per-boot secret of this space for the host's brain MCP endpoint
   * (brain-mcp.ts): it alone picks the space, so a session can only reach its
   * own brain. In memory and in the space's mcp.json only; new on every boot.
   */
  mcpToken: string
  /** mcp.json + settings.json a session of this space starts with, and the EML hook config naming the host's hook routes. */
  files: SpaceFiles
  /** The brain's project list (cached). */
  projects: BrainProjectsClient
  /** The cockpit's local project state for this space (folders, pins, …). */
  registry: ProjectRegistry
  /** Note changes of this brain for the UI's `notes` event. */
  notes: NotesWatcher
  /** Writes its session files again with what the plugins now give it, keeping this boot's MCP token. */
  rewriteFiles?: (plugins: SpacePluginFiles) => void
  /**
   * Opens it on the runtime of `agent` (its own, or the space's login) and writes its session files there: the space
   * moved to that agent, or the agent's record changed. Running sessions keep what they started with.
   */
  rebind?: (agent: string, ownRuntime: boolean, plugins?: SpacePluginFiles) => void
}

/** The agent upgrade's word on a space it could not bind: the reason, where its report is, and what it waits for. */
export interface UpgradeState {
  reason: string
  report: string | null
  /** The upgrade waits for the home's handle (the banner asks for it). */
  needs?: 'handle'
}

/** The bound agent's own runtime, or null when the space runs on its login's ('home'). */
export function ownRuntimeOf(space: Pick<BrainSpace, 'runtime'>): OwnSpaceRuntime | null {
  return space.runtime.kind === 'own' ? space.runtime : null
}

/**
 * The CLI a new session of a space starts with: its agent's "Starts with" (its record), else `before` (the cockpit-wide
 * choice of before, for a space whose agent has no record of its own); `before` too while the spaces are not open.
 */
export function preferredStart(spaces: Pick<BrainSpaces, 'resolve'> | null, spaceId: string | null | undefined, before: () => ProviderId | undefined): ProviderId | undefined {
  return (spaces ? ownRuntimeOf(spaces.resolve(spaceId ?? null))?.start : undefined) ?? before()
}

/**
 * The space as a session gets it. Both ways of running a session start from this, so a runtime cannot be left behind
 * on one. Only an agent's own runtime goes with it: a space on its login's runtime runs in the login's folders.
 * Its agent's temp folder goes with either: an own runtime's, else the one under the home's folder of the agent.
 */
export function sessionSpaceOf(space: BrainSpace): SessionSpace {
  const own = ownRuntimeOf(space)
  const tempDir = own ? own.tempDir : space.agent ? agentTempDir(space.agent) : null
  return { id: space.id, mcpToken: space.mcpToken, login: agentLoginOf(space), files: space.files, ...(own ? { runtime: own } : {}), ...(tempDir ? { tempDir } : {}) }
}

/** The file the cockpit writes into a CLI's folder of an agent's own runtime with the MCP servers its sessions get. */
function generatedFile(spaceId: string) {
  return (provider: ProviderId, configDir: string): string => {
    switch (provider) {
      case 'claude': return runtimeMcpConfigPath(configDir, spaceId)
      case 'codex': return codexConfigFile(configDir)
      case 'qwen': return qwenSettingsFile(configDir)
    }
  }
}

/** The folders a space's sessions would run in per CLI on `use`: its agent's own runtime opened on it. */
export function foldersOnUse(space: Pick<BrainSpace, 'id' | 'agent'>, use: SpaceUse): Partial<Record<ProviderId, string>> {
  return space.agent ? openSpaceRuntime(space.agent, generatedFile(space.id), undefined, undefined, use).configDirs : {}
}

/**
 * The login a space's sessions run on (one subscription per agent): the one its agent's v2 record names, else the
 * space's own (an agent without a runtime of its own, or with a v1 record, which names none).
 */
export function agentLoginOf(space: Pick<BrainSpace, 'login' | 'runtime'>): SessionLogin {
  const record = ownRuntimeOf(space)?.record
  if (record?.version !== 2 || record.login === space.login.id) return space.login
  return loginById(record.login)
}

/**
 * The login of a space that names `named` (undefined: the default). A login
 * that is gone leaves the space on its name with the reason, so its sessions
 * stop instead of running on another account.
 */
export function spaceLoginOf(named: string | undefined, logins: SessionLogin[], defaultId: string): Pick<BrainSpace, 'login' | 'loginProblem'> {
  const resolved = resolveSpaceLogin(named, logins, defaultId)
  if ('login' in resolved) return { login: resolved.login, loginProblem: null }
  return { login: loginById(named ?? defaultId), loginProblem: resolved.problem }
}

/**
 * The login a space's sign-ins are read in: its login, with its agent's own folders in place of the login's (an own
 * runtime keeps its sign-in there) and, for a v2 record, the login the record names (the subscription, and the
 * endpoint Qwen Code keeps per login). A CLI the runtime has no folder for reads the login's; it cannot start there
 * anyway (the runtime's problem says so).
 */
export function signInLoginOf(space: Pick<BrainSpace, 'login' | 'runtime'>): SessionLogin {
  const own = ownRuntimeOf(space)
  if (!own) return space.login
  const login = agentLoginOf(space)
  return { ...login, configDirs: { ...login.configDirs, ...own.configDirs } }
}

/**
 * Whether a session of this provider can talk to its model in the space now: for an agent's own runtime, on what its
 * record names (a subscription that is there, an API, or its folder's own sign-in); else the sign-in in its login.
 */
export async function signedInFor(space: Pick<BrainSpace, 'login' | 'runtime'>, provider: AgentProvider): Promise<boolean> {
  const own = ownRuntimeOf(space)
  const credential = own?.credential ? own.credential(provider.id) : { kind: 'own' as const }
  if (credential === null) return false
  if (credential.kind !== 'own') return true
  return provider.auth.signedIn(signInLoginOf(space)).catch(() => false)
}

/** Why a space without an agent of its own runtime starts nothing. */
const UNBOUND_PROBLEM = 'Bind an agent with its own runtime in Settings › Spaces.'

/** Why a session of this provider can't start in the space now: it switches its subscriptions, or its runtime's problem (an own one's, else its login's); null when it can. */
export function launchProblem(space: BrainSpace, provider: ProviderId): string | null {
  if (space.switching) return SWITCHING_PROBLEM
  return space.runtime.kind === 'own' ? space.runtime.problem(provider)
    : space.upgrade?.reason ?? UNBOUND_PROBLEM
}

/** Why a session the ledger knows may not resume in the space now (it started on another login); null when it may. */
export function resumeRefusal(space: BrainSpace, entry: { loginId?: string } | undefined): string | null {
  // A runtime of its own keeps its folders whatever login the space names.
  if (!entry || space.runtime.kind === 'own') return null
  return resumeProblem(entry.loginId ?? null, space.login.id)
}

/** What the UI gets to see of a space (GET /api/spaces). */
export interface SpaceView {
  id: string
  name: string
  main: boolean
  /** The bound agent's id, null while none is bound. */
  agent: string | null
  /** Why none is bound (the agent upgrade's reason), null when bound. */
  upgrade: UpgradeState | null
  /** v0.21: a shared brain; null when the host could not ask the brain server. */
  shared: boolean | null
  /** The name its sessions go by (sessionAgentName); null while no agent is bound. */
  agentName: string | null
  /** Its sessions use the bound agent's own runtime, not the cockpit's. */
  ownRuntime: boolean
  /** The login its sessions run on; null when its agent's own runtime keeps its sign-ins. */
  login: { id: string; label: string } | null
  color: SpaceColor
  use?: SpaceUse
  /** Why it starts no session at all (no agent with a runtime of its own), shown in place of its pickers; null when it can. */
  problem: string | null
  /**
   * Per CLI whether Claude in Chrome and the claude.ai connectors can work on what it runs on now (chromeWorksOn): on a
   * browser sign-in, not on a setup-token or an API. Settings › Spaces warns from it; the agent's switch is its own.
   */
  chrome: Record<ProviderId, boolean>
}

/** Per CLI whether Chrome and the claude.ai connectors can work on what a space runs on: Claude Code, on its folder's sign-in. */
function chromeOf(space: Pick<BrainSpace, 'runtime'>): Record<ProviderId, boolean> {
  const own = ownRuntimeOf(space)
  const credential = own?.credential?.('claude') ?? null
  return { claude: Boolean(own) && (!credential || chromeWorksOn(credential.kind)), codex: false, qwen: false }
}

/**
 * The name a session of this space goes by: its agent's, null while none is
 * bound. It says who works here, never what the space is called.
 */
export function sessionAgentName(space: BrainSpace): string | null {
  return space.agent ? space.agent.charAt(0).toUpperCase() + space.agent.slice(1) : null
}

export const spaceView = (space: BrainSpace): SpaceView => ({ id: space.id, name: space.name, main: space.main, agent: space.agent, agentName: sessionAgentName(space), ownRuntime: space.runtime.kind === 'own', login: space.runtime.kind === 'own' ? null : { id: space.login.id, label: space.login.label }, upgrade: space.upgrade, shared: space.shared, color: space.color, use: space.use ?? (space.runtime.kind === 'own' && space.runtime.record?.version === 2 ? space.runtime.record.use : undefined), problem: space.runtime.kind === 'own' ? null : space.upgrade?.reason ?? UNBOUND_PROBLEM, chrome: chromeOf(space) })

export interface OpenSpaceOptions {
  id: string
  name: string
  agent: string | null
  upgrade?: UpgradeState | null
  main: boolean
  /** Known for a space just made (false local, true shared); absent at boot until the server was asked. */
  shared?: boolean | null
  /** Its stored colour, if the user chose one. */
  color?: SpaceColor
  url: string
  token: string
  /** The turn-state hook's config of this boot (isolation.ts). */
  turnHookConfig: string
  /** The host's brain MCP endpoint (brain-mcp.ts) the space's mcp.json points at. */
  mcpUrl: string
  /** The host's hook routes (brain-mcp.ts HOOKS_PATH) the space's EML hook config points at. */
  hooksUrl: string
  /** The bound agent runs in a runtime of its own (agents.ts expectsRuntime); absent = the home's. */
  ownRuntime?: boolean
  use?: SpaceUse
  /** What its session files get from the plugins on in it (application/space-plugins.ts); absent = none of them. */
  plugins?: SpacePluginFiles
  /** The login it runs on (spaceLoginOf); absent: the home login. */
  login?: Pick<BrainSpace, 'login' | 'loginProblem'>
}

/** Where a non-main space keeps its local state. */
const spaceStateDir = (spaceId: string) => path.join(COCKPIT_HOME, 'spaces', spaceId)

/** Write the space's session files and open its clients. */
export function openBrainSpace(opts: OpenSpaceOptions): BrainSpace {
  const mcpToken = randomBytes(32).toString('hex')
  const host = { mcpUrl: opts.mcpUrl, hooksUrl: opts.hooksUrl, mcpToken }
  let use = opts.use
  const openOwn = (agent: string | null, ownRuntime: boolean | undefined) => (agent && ownRuntime
    ? openSpaceRuntime(agent, generatedFile(opts.id), undefined, undefined, use)
    : null)
  // Bound anew when the space moves to another agent (rebind).
  let own = openOwn(opts.agent, opts.ownRuntime)
  const write = (plugins: SpacePluginFiles | undefined): SpaceFiles => {
    if (own) {
      writeRuntimeFiles(own, opts.id, opts.turnHookConfig, host, plugins)
      const dir = path.dirname(runtimeMcpConfigPath(own.configDirs.claude ?? '', opts.id))
      return { mcpConfig: path.join(dir, 'mcp.json'), settings: path.join(dir, 'settings.json'), emlConfig: path.join(spaceEmlDir(opts.id), 'config') }
    }
    return writeSpaceFiles(opts.id, opts.turnHookConfig, host, plugins)
  }
  // A copy of the session files left from before the runtime has no reader anymore.
  if (own) fs.rmSync(spaceConfigDir(opts.id), { recursive: true, force: true })
  const files = write(opts.plugins)
  // The main space keeps the pre-spaces locations (projects.json, workspaces/)
  // so an existing home carries on unchanged; other spaces live under spaces/<id>/.
  const registry = opts.main
    ? new ProjectRegistry(MAIN_REGISTRY_FILE, COCKPIT_FOLDERS_DIR)
    : new ProjectRegistry(path.join(spaceStateDir(opts.id), 'projects.json'), path.join(COCKPIT_FOLDERS_DIR, opts.id))
  const homeRuntime = (): SpaceRuntime => homeSpaceRuntime({ get login() { return space.login }, get loginProblem() { return space.loginProblem } })
  const space: BrainSpace = {
    id: opts.id,
    get use() { return use },
    set use(next) { use = next },
    name: opts.name,
    agent: opts.agent,
    upgrade: opts.upgrade ?? null,
    main: opts.main,
    shared: opts.shared ?? null,
    color: opts.color ?? DEFAULT_SPACE_COLOR,
    // An agent without a runtime of its own runs on the space's login, read from the space as it is now.
    runtime: own ?? homeRuntime(),
    login: opts.login?.login ?? loginById(HOME_LOGIN_ID),
    loginProblem: opts.login?.loginProblem ?? null,
    ledgerKey: opts.main ? null : opts.id,
    url: opts.url,
    token: opts.token,
    mcpToken,
    files,
    projects: new BrainProjectsClient(opts.url, opts.token),
    registry,
    notes: new NotesWatcher({ loopbackUrl: opts.url, brainToken: opts.token }),
    rewriteFiles: (plugins) => { write(plugins) },
    rebind: (agent, ownRuntime, plugins) => {
      const before = own
      own = openOwn(agent, ownRuntime)
      // The files of the runtime it leaves have no reader anymore; nor has a copy from before any runtime.
      if (before) removeSpaceFiles(opts.id, before.configDirs.claude)
      else if (own) fs.rmSync(spaceConfigDir(opts.id), { recursive: true, force: true })
      space.agent = agent
      space.runtime = own ?? homeRuntime()
      space.files = write(plugins)
    },
  }
  return space
}

export class BrainSpaces {
  private readonly byId = new Map<string, BrainSpace>()
  private readonly addListeners = new Set<(space: BrainSpace) => void>()
  private readonly rebindListeners = new Set<(space: BrainSpace) => void>()
  /** The header order the user gave the spaces (cockpit config spaceOrder). */
  private order: string[]

  constructor(readonly main: BrainSpace, order: string[] = []) {
    this.byId.set(main.id, main)
    this.order = order
  }

  add(space: BrainSpace): void {
    this.byId.set(space.id, space)
    for (const listener of this.addListeners) listener(space)
  }

  /** Called with every space added after now (the /api/events stream follows new spaces). Returns the detach. */
  onAdd(listener: (space: BrainSpace) => void): () => void {
    this.addListeners.add(listener)
    return () => { this.addListeners.delete(listener) }
  }

  list(): BrainSpace[] {
    return [...this.byId.values()]
  }

  /**
   * The spaces in the order the user gave them in the header; a space the
   * order does not name follows in list order. Only for showing them: list()
   * keeps the config's order, which isAgentMain relies on.
   */
  ordered(): BrainSpace[] {
    const rank = (space: BrainSpace) => {
      const at = this.order.indexOf(space.id)
      return at === -1 ? this.order.length : at
    }
    return this.list().sort((a, b) => rank(a) - rank(b))
  }

  /** Persist the header order (space ids; unknown ones are dropped) in the cockpit config. */
  async setOrder(ids: string[]): Promise<void> {
    const order = [...new Set(ids)].filter((id) => this.byId.has(id))
    await updateCockpitConfig((config) => {
      if (!config) throw new Error('no cockpit config')
      return { ...config, spaceOrder: order }
    })
    this.order = order
  }

  get(id: string): BrainSpace | undefined {
    return this.byId.get(id)
  }

  /** The space whose MCP token this is (compared in constant time), or null. */
  byMcpToken(token: string | undefined): BrainSpace | null {
    if (!token) return null
    const given = Buffer.from(token)
    for (const space of this.byId.values()) {
      const own = Buffer.from(space.mcpToken)
      if (own.length === given.length && timingSafeEqual(own, given)) return space
    }
    return null
  }

  /** The space with `id`, or the main space when none (or an unknown one) is named. */
  resolve(id?: string | null): BrainSpace {
    return (id && this.byId.get(id)) || this.main
  }

  /**
   * Why a pane of `space` may not start a session the ledger keeps under
   * another space (`ledgerSpaceId`, the entry's spaceId; undefined for a new
   * session), or null when it may. The ledger says where a session belongs:
   * moving sessions rewrites it, while a pane's desk is kept in the browser and
   * still names the old space. Started there, the session would run on the old
   * space's MCP token, and its spawn would write the old space back.
   */
  movedAway(ledgerSpaceId: string | null | undefined, space: BrainSpace): string | null {
    if (ledgerSpaceId === undefined || (ledgerSpaceId ?? null) === space.ledgerKey) return null
    const home = ledgerSpaceId ? this.byId.get(ledgerSpaceId) : this.main
    return home ? `This session moved to ${home.name}. Open it there.` : 'This session belongs to a brain space this cockpit no longer has.'
  }

  /**
   * v0.21: a shared space the brain server discarded (team-space.ts) leaves
   * the registry and the cockpit config, with its session files (they carry
   * the per-boot MCP token) and its local state under spaces/<id>. The
   * folders of its projects (workspaces/) are the user's and stay. The main
   * space is never removed.
   */
  async remove(space: BrainSpace): Promise<void> {
    if (space.main) throw new Error('the main space is not removed')
    await updateCockpitConfig((config) => {
      if (!config) throw new Error('no cockpit config')
      const spaceOrder = config.spaceOrder?.filter((id) => id !== space.id)
      return { ...config, spaces: (config.spaces ?? []).filter((s) => s.token !== space.token), ...(spaceOrder ? { spaceOrder } : {}) }
    })
    this.byId.delete(space.id)
    this.order = this.order.filter((id) => id !== space.id)
    removeSpaceFiles(space.id, ownRuntimeOf(space)?.configDirs.claude)
    fs.rmSync(spaceStateDir(space.id), { recursive: true, force: true })
  }

  /** The first space its agent is bound to: where the agent lives, so it is not deleted while the agent exists. */
  isAgentMain(space: BrainSpace): boolean {
    return space.agent !== null && this.list().find((s) => s.agent === space.agent) === space
  }

  /** Give a space its colour and persist it in the cockpit config. */
  async setColor(space: BrainSpace, color: SpaceColor): Promise<void> {
    await updateCockpitConfig((config) => {
      if (!config) throw new Error('no cockpit config')
      return space.main
        ? { ...config, mainColor: color }
        : { ...config, spaces: (config.spaces ?? []).map((s) => (s.token === space.token ? { ...s, color } : s)) }
    })
    space.color = color
  }

  /** Keep the subscriptions a space runs on in the cockpit config (application/space-use.ts moves its chats first). */
  async writeUse(space: BrainSpace, use: SpaceUse | undefined): Promise<void> {
    await updateCockpitConfig((config) => {
      if (!config) throw new Error('no cockpit config')
      if (space.main) {
        const { mainUse: _left, ...rest } = config
        return use ? { ...rest, mainUse: use } : rest
      }
      return {
        ...config,
        spaces: (config.spaces ?? []).map((s) => {
          if (s.token !== space.token) return s
          const { use: _left, ...rest } = s
          return use ? { ...rest, use } : rest
        }),
      }
    })
  }

  /** Open a space again on the subscriptions it runs on, with its session files written there (`plugins`: what its plugins give it now). */
  reopenOnUse(space: BrainSpace, use: SpaceUse | undefined, plugins: SpacePluginFiles): void {
    space.use = use
    if (space.agent) this.rebindSpace(space, space.agent, true, plugins)
  }

  /**
   * Give a space the login it names and persist it in the cockpit config. Its
   * next sessions start on it; running ones keep the login they started on.
   */
  async assignLogin(space: BrainSpace, login: SessionLogin): Promise<void> {
    await updateCockpitConfig((config) => {
      if (!config) throw new Error('no cockpit config')
      return space.main
        ? { ...config, mainLogin: login.id }
        : { ...config, spaces: (config.spaces ?? []).map((s) => (s.token === space.token ? { ...s, login: login.id } : s)) }
    })
    space.login = login
    space.loginProblem = null
  }

  /**
   * Bind a space to an agent in the cockpit config and open it on that agent's runtime, with its session files
   * written there (`plugins`: what its plugins give it now). Its chats are moved by the caller (application/agents.ts).
   */
  async bindAgent(space: BrainSpace, agent: string, ownRuntime: boolean, plugins?: SpacePluginFiles): Promise<void> {
    await updateCockpitConfig((config) => {
      if (!config) throw new Error('no cockpit config')
      return space.main
        ? { ...config, agent }
        : { ...config, spaces: (config.spaces ?? []).map((s) => (s.token === space.token ? { ...s, agent } : s)) }
    })
    this.rebindSpace(space, agent, ownRuntime, plugins)
    // Bound now: the agent upgrade's word on why it was not is over.
    space.upgrade = null
  }

  /**
   * Open a space on the runtime of `agent` again (application/agents.ts: it moved there, or the agent's record
   * changed) and tell the listeners, which prepare the runtime's folders as for a space added.
   */
  rebindSpace(space: BrainSpace, agent: string, ownRuntime: boolean, plugins?: SpacePluginFiles): void {
    if (space.rebind) space.rebind(agent, ownRuntime, plugins)
    else space.agent = agent
    for (const listener of this.rebindListeners) listener(space)
  }

  /** Called with every space opened on another runtime after now. Returns the detach. */
  onRebind(listener: (space: BrainSpace) => void): () => void {
    this.rebindListeners.add(listener)
    return () => { this.rebindListeners.delete(listener) }
  }

  /** Rename a space (display name only; the brain keeps its name) and persist it in the cockpit config. */
  async rename(space: BrainSpace, name: string): Promise<void> {
    await updateCockpitConfig((config) => {
      if (!config) throw new Error('no cockpit config')
      return space.main
        ? { ...config, mainName: name }
        : { ...config, spaces: (config.spaces ?? []).map((s) => (s.token === space.token ? { ...s, name } : s)) }
    })
    space.name = name
  }

  /**
   * The space a request means: its `x-cockpit-space` header, else main. A
   * header naming an unknown space is a request for nothing — null.
   */
  fromHeader(header: string | string[] | undefined): BrainSpace | null {
    const id = Array.isArray(header) ? header[0] : header
    if (!id) return this.main
    return this.byId.get(id) ?? null
  }
}

/** The login each space names, as the cockpit config keeps it (`mainLogin`, `spaces[].login`). */
export function namedLogin(config: CockpitConfig | null, space: { main: boolean; token: string }): string | null {
  if (space.main) return config?.mainLogin ?? null
  return config?.spaces?.find((s) => s.token === space.token)?.login ?? null
}

/** The brain spaces as the logins see them; `spaces` is asked on each call, so the logins can exist before the spaces open. */
export function brainSpaceLogins(spacesNow: () => BrainSpaces): LoginSpaces {
  return {
    async list() {
      const spaces = spacesNow()
      const config = await readCockpitConfig()
      return spaces.list().map((space) => ({ id: space.id, name: space.name, named: namedLogin(config, space), ownRuntime: space.runtime.kind === 'own' }))
    },
    async assign(spaceId, login) {
      const space = spacesNow().get(spaceId)
      if (!space) throw new Error('no such space')
      await spacesNow().assignLogin(space, login)
    },
    relabel(login) {
      for (const space of spacesNow().list()) if (space.login.id === login.id) space.login = login
    },
  }
}
