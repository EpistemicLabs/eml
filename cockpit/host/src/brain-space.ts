import { BrainWorkspacesClient } from './workspace-registration.js'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { BrainProjectsClient } from './brain-projects.js'
import { NotesWatcher } from './notes-api.js'
import { ProjectRegistry, MAIN_REGISTRY_FILE } from './project-registry.js'
import { removeSpaceFiles, writeRuntimeFiles, writeSpaceFiles, type SpaceFiles } from './infrastructure/providers/claude/isolation.js'
import type { SpaceUse } from './domain/space-use.js'
import { changeSpaceRun, runOfRecord, type SpaceRun } from './domain/space-run.js'
import { SWITCHING_PROBLEM } from './application/space-use.js'
import { openSpaceRuntime, signInHere, unboundSpaceRuntime, type OwnSpaceRuntime, type SpaceRuntime, type SubscriptionNames } from './agent-runtime.js'
import { agentTempDir } from './infrastructure/agent-folders.js'
import { codexConfigFile } from './infrastructure/providers/codex/index.js'
import { qwenSettingsFile } from './infrastructure/providers/qwen/index.js'
import type { SpacePluginFiles } from './application/space-plugins.js'
import type { SkillOffLists } from './domain/space-skills.js'
import { PROVIDER_IDS, type AgentProvider, type ProviderId, type SessionSpace } from './domain/agent-provider.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { DEFAULT_SPACE_COLOR, type SpaceColor } from './domain/space-color.js'
import { chromeWorksOn } from './domain/subscription.js'
import { COCKPIT_FOLDERS_DIR, COCKPIT_HOME, spaceConfigDir } from './paths.js'
import { updateCockpitConfig } from './config.js'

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
  /** The subscription it runs on per agent CLI (Settings › Subscriptions & APIs); absent: none chosen. */
  use?: SpaceUse
  /** What its sessions start with and may do (domain/space-run.ts); absent: the defaults until the boot carries them. */
  run?: SpaceRun
  /** It switches its subscriptions now (application/space-use.ts): nothing starts in it until that is done. */
  switching?: boolean
  /** The runtime its sessions run in (agent-runtime.ts): the bound agent's own ('own'), else none ('unbound'). */
  runtime: SpaceRuntime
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
  /** Brain schema 28: the brain's workspaces (workspace-registration.ts). */
  workspaces: BrainWorkspacesClient
  /** The cockpit's local project state for this space (folders, pins, …). */
  registry: ProjectRegistry
  /** Note changes of this brain for the UI's `notes` event. */
  notes: NotesWatcher
  /** Writes its session files again with what the plugins now give it, keeping this boot's MCP token. */
  rewriteFiles?: (plugins: SpacePluginFiles) => void
  /** The skills off in it (application/space-skills.ts), as its session files have them; absent: none. */
  skillsOff?: SkillOffLists
  /** Writes its session files again with the skills now off in it, its plugins as last written. */
  rewriteSkills?: (skills: SkillOffLists) => void
  /**
   * Opens it on the runtime of `agent` (its own, else unbound) and writes its session files there: the space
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

/** The bound agent's own runtime, or null when the space has none ('unbound'). */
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
 * on one. Only an agent's own runtime goes with it; an unbound space gets none, so no provider finds a folder for it.
 * Its agent's temp folder goes with it: an own runtime's, else the one under the home's folder of the agent; and the
 * skills off in it, for a provider that switches them off at launch (Codex).
 */
export function sessionSpaceOf(space: BrainSpace): SessionSpace {
  const own = ownRuntimeOf(space)
  const tempDir = own ? own.tempDir : space.agent ? agentTempDir(space.agent) : null
  return { id: space.id, mcpToken: space.mcpToken, runtime: own, files: space.files, ...(tempDir ? { tempDir } : {}), ...(space.skillsOff ? { skillsOff: space.skillsOff } : {}) }
}

/**
 * The file the cockpit writes with the MCP servers a space's sessions get: Claude Code's in the space's own folder
 * outside every Claude Code folder (hooks/spaces/<id>), Codex's and Qwen Code's into the CLI's folder.
 */
function generatedFile(spaceId: string) {
  return (provider: ProviderId, configDir: string): string => {
    switch (provider) {
      case 'claude': return path.join(spaceConfigDir(spaceId), 'mcp.json')
      case 'codex': return codexConfigFile(configDir)
      case 'qwen': return qwenSettingsFile(configDir)
    }
  }
}

/**
 * Whether a session of this provider can talk to its model in the space now: on what its agent's runtime names (a
 * subscription that is there, an API, or the sign-in in its folder). An unbound space: never.
 */
export async function signedInFor(space: Pick<BrainSpace, 'runtime'>, provider: AgentProvider): Promise<boolean> {
  const own = ownRuntimeOf(space)
  if (!own) return false
  const credential = own.credential ? own.credential(provider.id) : { kind: 'own' as const }
  if (credential === null) return false
  if (credential.kind !== 'own') return true
  const auth = provider.auth
  const state = await (auth.signInState ? auth.signInState(own) : auth.signedIn(own)).catch(() => null)
  // A check that failed keeps what was known before.
  const folder = own.configDirs[provider.id]
  if (folder && state !== null) signInStates.set(signInKey(provider.id, folder), state)
  return state === true
}

/**
 * What the CLI last definitely said per sign-in folder (agent CLI and folder): signed in or not; absent while it has
 * not said. Every definite answer of signedInFor lands here, so the launch check (launchProblem) can stay
 * synchronous: the CLI is asked at boot, after a sign-in, a switch and a session's end (refreshSignIns), whenever the
 * UI asks, and in the background when a start finds nothing known.
 */
const signInStates = new Map<string, boolean>()
/** The CLIs a start that finds nothing known asks in the background (watchSignIns); none until the host sets them. */
let watched: { get(id: ProviderId): AgentProvider | undefined } | null = null
const asking = new Set<string>()

/** The CLIs to ask in the background when a start finds a space's sign-in not known yet. */
export function watchSignIns(providers: { get(id: ProviderId): AgentProvider | undefined }): void {
  watched = providers
}

function askInBackground(space: Pick<BrainSpace, 'runtime' | 'use'>, provider: ProviderId, key: string): void {
  if (!watched || asking.has(key)) return
  asking.add(key)
  void refreshSignIns([space], watched, provider).finally(() => asking.delete(key))
}
const signInKey = (provider: ProviderId, folder: string) => `${provider}\u0000${folder}`

/** The browser sign-in a space runs on for a CLI: its id and its agent's folder for it; null on anything else. */
function browserSignIn(space: Pick<BrainSpace, 'runtime' | 'use'>, provider: ProviderId): { id: string; folder: string } | null {
  const own = ownRuntimeOf(space)
  const id = space.use?.[provider]
  if (!own || !id || id === 'own') return null
  if (own.credential?.(provider)?.kind !== 'own') return null
  const folder = own.configDirs[provider]
  return folder ? { id, folder } : null
}

/**
 * Asks the CLIs afresh whether the spaces' agents are signed in to the browser sign-ins the spaces run on, forgetting
 * their cached answers first. Never rejects.
 */
export async function refreshSignIns(
  spaces: Array<Pick<BrainSpace, 'runtime' | 'use'>>, providers: { get(id: ProviderId): AgentProvider | undefined }, only?: ProviderId,
): Promise<void> {
  await Promise.all(spaces.flatMap((space) => (only ? [only] : PROVIDER_IDS).map(async (id) => {
    const provider = browserSignIn(space, id) ? providers.get(id) : undefined
    const own = ownRuntimeOf(space)
    if (!provider || !own) return
    provider.auth.invalidate(own)
    await signedInFor(space, provider).catch(() => false)
  })))
}

/**
 * Why a session of this provider can't start in the space for want of a sign-in: on a browser sign-in its agent has
 * not signed in to, that sign-in and where to do it (agent-runtime.ts signInHere); null when it is signed in.
 */
export async function signInProblem(
  space: Pick<BrainSpace, 'runtime' | 'use'>, provider: AgentProvider, store: SubscriptionNames,
): Promise<string | null> {
  if (await signedInFor(space, provider)) return null
  return signInHere(space.use?.[provider.id], provider.id, store)
}

/** Why a space without an agent of its own runtime starts nothing. */
const UNBOUND_PROBLEM = 'Bind an agent with its own runtime in Settings › Spaces.'

/**
 * Why a session of this provider can't start in the space now: it switches its subscriptions, its runtime's problem (an
 * unbound one's reason), or its agent's CLI definitely said it is not signed in to the browser sign-in it runs on
 * (signInStates; nothing known lets the start go ahead and asks in the background); null when it can.
 * Every start asks it: the pane, the chat, a worker, the runner and a resume.
 */
export function launchProblem(space: Pick<BrainSpace, 'switching' | 'runtime' | 'use'>, provider: ProviderId, store: SubscriptionNames = subscriptionStore): string | null {
  if (space.switching) return SWITCHING_PROBLEM
  const problem = space.runtime.problem(provider)
  if (problem) return problem
  const signIn = browserSignIn(space, provider)
  if (!signIn) return null
  const key = signInKey(provider, signIn.folder)
  const state = signInStates.get(key)
  // Not known (never asked, or the CLI could not say): the start goes ahead, its CLI's own error is the fallback.
  if (state === undefined) askInBackground(space, provider, key)
  return state === false ? signInHere(signIn.id, provider, store) : null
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
  color: SpaceColor
  use?: SpaceUse
  /** What its sessions start with and may do; null before the boot carried its agent's. */
  run: SpaceRun | null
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

export const spaceView = (space: BrainSpace): SpaceView => ({ id: space.id, name: space.name, main: space.main, agent: space.agent, agentName: sessionAgentName(space), upgrade: space.upgrade, shared: space.shared, color: space.color, use: space.use, run: space.run ?? null, problem: space.runtime.kind === 'own' ? null : space.runtime.problem('claude'), chrome: chromeOf(space) })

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
  run?: SpaceRun
  /** What its session files get from the plugins on in it (application/space-plugins.ts); absent = none of them. */
  plugins?: SpacePluginFiles
  /** The skills off in it (application/space-skills.ts); absent = none. */
  skills?: SkillOffLists
  /** Why it starts nothing when it opens unbound, after the agent upgrade's reason (a failed migration, unboundReasonOf). */
  unboundReason?: string
}

/** Where a non-main space keeps its local state. */
const spaceStateDir = (spaceId: string) => path.join(COCKPIT_HOME, 'spaces', spaceId)

/** Write the space's session files and open its clients. */
export function openBrainSpace(opts: OpenSpaceOptions): BrainSpace {
  const mcpToken = randomBytes(32).toString('hex')
  const host = { mcpUrl: opts.mcpUrl, hooksUrl: opts.hooksUrl, mcpToken }
  let use = opts.use
  let run = opts.run
  const openOwn = (agent: string | null, ownRuntime: boolean | undefined) => (agent && ownRuntime
    ? openSpaceRuntime(agent, generatedFile(opts.id), undefined, use, run)
    : null)
  // Bound anew when the space moves to another agent (rebind).
  let own = openOwn(opts.agent, opts.ownRuntime)
  // What its files were last written with: a change of its skills keeps its plugins, and the other way round.
  let plugins = opts.plugins
  let skills = opts.skills
  const write = (): SpaceFiles =>
    own ? writeRuntimeFiles(own, opts.id, opts.turnHookConfig, host, plugins, skills) : writeSpaceFiles(opts.id, opts.turnHookConfig, host, plugins, skills)
  const files = write()
  // The main space keeps the pre-spaces locations (projects.json, workspaces/)
  // so an existing home carries on unchanged; other spaces live under spaces/<id>/.
  const registry = opts.main
    ? new ProjectRegistry(MAIN_REGISTRY_FILE, COCKPIT_FOLDERS_DIR)
    : new ProjectRegistry(path.join(spaceStateDir(opts.id), 'projects.json'), path.join(COCKPIT_FOLDERS_DIR, opts.id))
  const unbound = (): SpaceRuntime => unboundSpaceRuntime(() => space.upgrade?.reason ?? opts.unboundReason ?? UNBOUND_PROBLEM)
  const space: BrainSpace = {
    id: opts.id,
    get use() { return use },
    set use(next) { use = next },
    get run() { return run },
    set run(next) { run = next },
    name: opts.name,
    agent: opts.agent,
    upgrade: opts.upgrade ?? null,
    main: opts.main,
    shared: opts.shared ?? null,
    color: opts.color ?? DEFAULT_SPACE_COLOR,
    // Without an agent of its own runtime nothing starts; the reason is read from the space as it is now.
    runtime: own ?? unbound(),
    ledgerKey: opts.main ? null : opts.id,
    url: opts.url,
    token: opts.token,
    mcpToken,
    files,
    projects: new BrainProjectsClient(opts.url, opts.token),
    workspaces: new BrainWorkspacesClient(opts.url, opts.token),
    registry,
    notes: new NotesWatcher({ loopbackUrl: opts.url, brainToken: opts.token }),
    get skillsOff() { return skills },
    rewriteFiles: (next) => { plugins = next; write() },
    rewriteSkills: (next) => { skills = next; write() },
    rebind: (agent, ownRuntime, next) => {
      own = openOwn(agent, ownRuntime)
      space.agent = agent
      space.runtime = own ?? unbound()
      plugins = next
      space.files = write()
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
    removeSpaceFiles(space.id)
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

  /** The changes of each space's session settings, one after the other (changeRun). */
  private readonly runChanges = new Map<string, Promise<unknown>>()

  /**
   * Change what a space's sessions start with and may do, a part of it (domain/space-run.ts changeSpaceRun) on its
   * settings as they are when the change before it is done: changes of one space run one at a time. `plugins` reads
   * what its plugins give its session files now; when it can't, nothing changes.
   */
  changeRun(space: BrainSpace, change: unknown, plugins: () => Promise<SpacePluginFiles | undefined>): Promise<{ run: SpaceRun } | { problem: string }> {
    const before = this.runChanges.get(space.id) ?? Promise.resolve()
    const next = before.catch(() => undefined).then(async () => {
      const changed = changeSpaceRun(space.run ?? runOfRecord(ownRuntimeOf(space)?.record ?? null), change)
      if ('problem' in changed) return changed
      await this.setRun(space, changed.run, await plugins())
      return changed
    })
    this.runChanges.set(space.id, next)
    return next
  }

  /**
   * Keep what a space's sessions start with and may do in the cockpit config, and open it on them (`plugins`: what its
   * plugins give its session files now). A running session keeps what it started with.
   */
  private async setRun(space: BrainSpace, run: SpaceRun, plugins?: SpacePluginFiles): Promise<void> {
    await updateCockpitConfig((config) => {
      if (!config) throw new Error('no cockpit config')
      return space.main
        ? { ...config, mainRun: run }
        : { ...config, spaces: (config.spaces ?? []).map((s) => (s.token === space.token ? { ...s, run } : s)) }
    })
    space.run = run
    if (space.agent) this.rebindSpace(space, space.agent, space.runtime.kind === 'own', plugins)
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
