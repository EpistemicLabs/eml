import type { SpaceUse } from './space-use.js'
import { createHash } from 'node:crypto'
import * as path from 'node:path'
import { PROVIDER_IDS, type ProviderId } from './agent-provider.js'
import { DEFAULT_CODEX, newAgentRecord, type AgentRecord, type AgentRecordV2, type CodexChoices } from './agent-runtime.js'
import { OWN, accountName, type AgentUse, type Subscription } from './subscription.js'
import { SHARED_CHAT_DIRS, freshestCredential, subscriptionFolderOf, type CredentialFacts } from './subscription-folders.js'

/**
 * The agent runtime migration: a home from before the runtime model (domain/agent-runtime.ts) gets every agent onto
 * it, and then one folder per subscription and agent CLI. This plans both, purely, from the home as it is;
 * application/runtime-migration.ts snapshots, applies the plan op by op with a journal, and undoes the layout run.
 *
 * The base run (planRuntimeMigration), per agent (a home can be mixed):
 *
 *   A  the only agent whose spaces run on a login: it adopts that login's folders (one per agent CLI) in place.
 *   B  several agents on one login's folders: the main space's agent (else the first in space order) adopts them;
 *      every other one gets the empty folders its record names. Its chats and its sign-in stay in the login's folders:
 *      the layout run takes them from there.
 *   C  an agent with a v1 record (`agent create` before version 2): the record becomes v2 with its skills and chrome,
 *      with empty Codex and Qwen folders. Its v1 MCP servers are plugins of its spaces already (the boot import).
 *
 * The layout run (planSubscriptionFolders) then makes <home>/subscriptions/<sub>/<cli>-config for every subscription,
 * carries the freshest sign-in and the user's config into it, shares the chats of every old folder
 * (domain/subscription-folders.ts) and gives each space without a choice one. Old folders are read, never changed.
 *
 * This is the only place that knows logins: the ids in the ledger and the config of 0.26/0.27 (read for it by
 * infrastructure/runtime-migration-legacy.ts). Runs of 0.26/0.27 and of the alpha.1 step to account folders may hold
 * ops this version no longer plans (renames, fresh login folders, logins, split agents, bindings, account folders,
 * chats moved) and spaces held for an answer; they are still read, resumed and, when an older version left them
 * undoing, taken back. A session the ledger keeps under no space (null) is the main space's; one whose space is gone
 * stays where it is, with the main agent, and is listed. Every op can run twice: the applier resumes from its journal.
 *
 * Domain layer: no I/O.
 */

export type MigrationKind = 'A' | 'B' | 'C'
export type MigrationStateName = 'none' | 'planned' | 'applied' | 'held' | 'failed' | 'undone'

export interface HomeLogin {
  id: string
  label: string
  configDirs: Record<ProviderId, string>
  /** The agent CLIs signed in in its folders now. */
  signedIn: ProviderId[]
}

export interface HomeAgent {
  id: string
  name: string
  /** Its config entry says it runs in a runtime of its own. */
  runtime: boolean
  /** Its record, null without one (or one that can't be read). */
  record: AgentRecord | null
}

export interface HomeSpace {
  id: string
  name: string
  main: boolean
  agent: string | null
  /** The login it names; null: the default. */
  login: string | null
  use?: SpaceUse
  onboarding?: boolean
}

export interface HomeSession {
  sessionId: string
  /** null: the main space (the ledger's key for it). */
  spaceId: string | null
  provider: ProviderId
  providerSessionId: string | null
  /** The login it started on; null: the home login, or its agent's own runtime. */
  loginId: string | null
}

export interface HeldSpace {
  space: string
  spaceName: string
  agent: string
  /** The agent's login, then the space's. */
  logins: string[]
}

export interface MigrationHome {
  os: string
  /** <home>/agents */
  agentsDir: string
  logins: HomeLogin[]
  defaultLogin: string
  agents: HomeAgent[]
  /** In the config's order. */
  spaces: HomeSpace[]
  sessions: HomeSession[]
  /** Claude in Chrome by default today (the home login's Claude folder). */
  chrome: boolean
  /** The paths among the logins' folders and the agents' folders (and what each agent's folder holds) that exist. */
  existing: string[]
  /** Ids a new agent may not take (the home's agents and its human). */
  taken: string[]
  /** Spaces a run of 0.26/0.27 held for an answer: the step moves their sign-ins too. */
  held: HeldSpace[]
  /**
   * The agents an alpha.1 step to account folders in force planned (application/runtime-migration.ts): their main
   * folders are fresh, so the layout run never probes them.
   */
  stepped?: string[]
  /**
   * The agents a base run in force gave empty folders of their own beside a login's (kind B, nothing copied or moved),
   * by that login: their chats and sign-in are still in the login's folders.
   */
  fromLogin?: Record<string, string>
  /** The old folders a layout run in force shared the chats of, as `<cli>:<folder>` (sharedKey). */
  shared?: string[]
  /**
   * The folders a layout run in force carried a sign-in and config into. A folder there (the boot makes every
   * subscription's, empty) is not one carried into: a run refused, failed or undone carried nothing.
   */
  carried?: string[]
  /**
   * A layout run is in force: a space's choice is one made since (in Settings), never one the main folder ran before,
   * so the main folder is no source of it.
   */
  laidOut?: boolean
  /**
   * What the agents' records name beside their folders (domain/agent-runtime.ts use, start, ask): the cockpit-wide
   * choices of before (Settings › Models of before: the CLI new sessions started with, the permission mode) and the
   * subscriptions carried over from the logins (a setup-token, a Qwen Code endpoint), by login. Absent: the defaults.
   */
  choices?: MigrationChoices
}

export interface MigrationChoices {
  start: ProviderId
  ask: boolean
  /** Codex's network in the sandbox and reasoning effort of before (Settings › About), now each agent's. */
  codex?: CodexChoices
  /** The Claude Code subscription each login's setup-token became. */
  claudeByLogin: Record<string, string>
  /** The API each login's Qwen Code endpoint became. */
  qwenByLogin: Record<string, string>
}

/** What a migrated agent on a login runs on: the subscriptions carried over from it, else its own sign-ins. */
export function migratedChoices(choices: MigrationChoices | undefined, loginId: string | null): { use: AgentUse; start: ProviderId; ask: boolean; codex: CodexChoices } {
  return {
    use: {
      claude: (loginId && choices?.claudeByLogin[loginId]) || OWN,
      codex: OWN,
      qwen: (loginId && choices?.qwenByLogin[loginId]) || null,
    },
    start: choices?.start ?? 'claude',
    ask: choices?.ask ?? true,
    codex: { ...(choices?.codex ?? DEFAULT_CODEX) },
  }
}

export type MigrationOp =
  /** giveBackTo: the folder of `login` the agent's chats came from, where an undo gives them back. */
  | { op: 'mkdir'; agent: string; provider: ProviderId; dir: string; giveBackTo?: string; login?: string }
  | { op: 'copy-config'; provider: ProviderId; from: string; to: string }
  | { op: 'move-session'; sessionId: string; provider: ProviderId; providerSessionId: string | null; from: string; to: string }
  | { op: 'rename'; agent: string; login: string; from: string; to: string }
  | { op: 'fresh-folder'; login: string; dir: string }
  | { op: 'record'; record: AgentRecordV2 }
  | { op: 'login'; id: string; label: string }
  | { op: 'provision'; agent: string; name: string }
  | { op: 'bind'; space: string; agent: string }
  | { op: 'runtime'; agent: string }
  | { op: 'subscription'; subscription: Subscription }
  | { op: 'space-use'; space: string; use: SpaceUse; before?: Partial<Record<ProviderId, string>>; after?: Partial<Record<ProviderId, string>> }
  | { op: 'ledger'; sessionId: string; loginId: string | null }
  /** A browser sign-in's folder renamed into the agent's account folder for its subscription (same disk, never a copy). */
  | { op: 'account-folder'; agent: string; provider: ProviderId; subscription: string; from: string; to: string }
  /** A fresh main folder, owner-only; for Claude Code the real skills folder goes back into it from the account folder. */
  | { op: 'main-folder'; agent: string; provider: ProviderId; dir: string; account: string }
  /**
   * A subscription's folder (domain/subscription-folders.ts), with its chat links; the credential of `signInFrom` carried
   * in (null: none to carry), and the user's config of `configFrom` (that one first, then the others where a name is free).
   */
  | { op: 'subscription-folder'; subscription: string; provider: ProviderId; dir: string; signInFrom: string | null; configFrom: string[] }
  /** Every chat of an old folder hard-linked into the shared chat folder of its CLI; the old folder is never written. */
  | { op: 'share-chats'; provider: ProviderId; from: string }
  /** The user's config of `from` carried into an agent's empty folder, as into a subscription's (kind B, fromLogin). */
  | { op: 'carry-config'; provider: ProviderId; from: string[]; to: string }

export interface PlannedAgent {
  id: string
  name: string
  kind: MigrationKind
  /** The login its record names. */
  login: string
  from: string
  to: string
  signInNeeded: ProviderId[]
  spaces: string[]
  /** The Claude folder whose projects/<p>/memory files become notes: where it is before the migration, and after. */
  claude: { before: string | null; after: string | null }
  /** Its spaces carry the connectors they load today (A and B; a v1 record's agent has none). */
  connectors: boolean
  /** A v1 record's MCP servers, for the boot import that makes them plugins of its spaces. */
  v1McpServers?: string[]
}

export interface MigrationPlan {
  agents: PlannedAgent[]
  /** Spaces waiting for split or merge after this plan. */
  held: HeldSpace[]
  ops: MigrationOp[]
  /** Sessions whose space is gone. */
  orphans: string[]
  /** Why nothing can be done (a target taken): nothing is applied. */
  problems: string[]
  /** Why nothing is done yet (a space without an agent): the next start plans again. */
  waits: string[]
  /** What the user should know: who waits for an answer, what stays where it is. */
  notes: string[]
  /** The alpha.1 step to account folders: the browser sign-ins it moved into account folders. */
  accounts?: MovedAccount[]
  /** The layout run: the subscription folders it makes, and which need a sign-in. */
  subscriptions?: SubscriptionFolderNeed[]
}

/** A subscription folder the layout run makes (MigrationPlan.subscriptions, MigrationReport.subscriptions). */
export interface SubscriptionFolderNeed {
  subscription: string
  name: string
  cli: ProviderId
  dir: string
  /** The agent of the first space on it: the one its sign-in runs for (the page's sign-in names an agent); null: no space. */
  agent: string | null
  /**
   * Whether it is to be signed in once: a browser sign-in with no credential to carry, or Claude Code on macOS (its
   * keychain entry is keyed by the folder's path).
   */
  signInNeeded: boolean
}

/** How a layout run names an old folder it shared (MigrationHome.shared). */
export const sharedKey = (provider: ProviderId, folder: string): string => `${provider}:${folder}`

/** The order of a base run's ops. A run of 0.26/0.27 may hold more kinds (renames first); this version plans these. */
const BUCKETS = ['mkdir', 'copy-config', 'move-session', 'record', 'runtime', 'ledger'] as const

/** The home login's id in the config, the ledger and the records of 0.26/0.27. */
const HOME_LOGIN = 'home'

/**
 * The base run: each agent whose spaces ran on a login's folders gets a v2 record of its own. The agent of the main
 * space (else the first in space order) adopts that login's folders in place, as they are; every other agent on that
 * login gets the empty folders its record names: no config is copied and no chat moved, the layout run reads them in
 * the login's folders (planSubscriptionFolders, MigrationHome.fromLogin). A v1 record becomes v2. A space without an
 * agent, or naming a login that is gone, is noted and skipped; so is a space on another login than its agent's first
 * one (the layout run takes its sign-in). Nothing is held for an answer and nothing is renamed.
 */
export function planRuntimeMigration(home: MigrationHome): MigrationPlan {
  const buckets = new Map<MigrationOp['op'], MigrationOp[]>(BUCKETS.map((b) => [b, []]))
  const add = (op: MigrationOp) => buckets.get(op.op)!.push(op)
  const agents: PlannedAgent[] = []
  const problems: string[] = []
  const notes: string[] = []
  const existing = new Set(home.existing)
  const loginOf = new Map(home.logins.map((l) => [l.id, l]))
  const agentOf = new Map(home.agents.map((a) => [a.id, a]))
  const spaces = [...home.spaces].sort((a, b) => Number(b.main) - Number(a.main))
  const spaceById = new Map(spaces.map((s) => [s.id, s]))
  const mainSpace = spaces.find((s) => s.main) ?? null
  const sessionsOf = (spaceId: string) => home.sessions.filter((s) => (s.spaceId ?? mainSpace?.id ?? null) === spaceId)
  const spaceLogin = (s: HomeSpace) => s.login ?? home.defaultLogin
  const folderOf = (id: string) => path.join(home.agentsDir, id)
  const labelOf = (id: string) => loginOf.get(id)?.label ?? id
  const orphans = home.sessions.filter((s) => s.spaceId !== null && !spaceById.has(s.spaceId)).map((s) => s.sessionId)
  const empty = (): MigrationPlan => ({ agents: [], held: [], ops: [], orphans, problems, waits: [], notes })

  for (const s of spaces) {
    if (!s.agent || !agentOf.has(s.agent)) notes.push(`Space "${s.name}" has no agent yet; it starts nothing until one is bound.`)
    else if (!agentOf.get(s.agent)!.runtime && !loginOf.has(spaceLogin(s))) notes.push(`Space "${s.name}" names the login "${spaceLogin(s)}", which is gone; its chats stay where they are.`)
  }

  /** What stands in the way of the agent's new CLI folders: one of them there already, or anything in its folder but its temp folder. */
  const inTheWay = (agentId: string, dirs: string[]): string[] => {
    const folder = folderOf(agentId)
    const free = new Set([path.join(folder, 'tmp'), path.join(folder, 'agent.json')])
    const there = dirs.filter((dir) => existing.has(dir))
    const other = [...existing].some((p) => path.dirname(p) === folder && !free.has(p) && !dirs.includes(p))
    return [
      ...there.map((dir) => `${dir} is there already; the migration makes new folders in a free place only.`),
      ...(other ? [`${folder} holds more than its temp folder; the migration makes new folders in a free place only.`] : []),
    ]
  }

  // The agents that run on a login's folders today, each with its spaces, on its first space's login.
  type Candidate = { id: string; name: string; spaces: HomeSpace[] }
  const candidates: Candidate[] = home.agents
    .filter((a) => !a.runtime)
    .map((a) => ({ id: a.id, name: a.name, spaces: spaces.filter((s) => s.agent === a.id) }))
    .filter((c) => c.spaces.length > 0 && loginOf.has(spaceLogin(c.spaces[0])))
  candidates.sort((a, b) => spaces.indexOf(a.spaces[0]) - spaces.indexOf(b.spaces[0]))
  const users = new Map<string, Candidate[]>()
  for (const c of candidates) {
    const login = spaceLogin(c.spaces[0])
    users.set(login, [...(users.get(login) ?? []), c])
  }

  for (const [loginId, onLogin] of users) {
    const login = loginOf.get(loginId)!
    const adopter = onLogin.find((c) => c.spaces.some((s) => s.main)) ?? onLogin[0]
    const kind: MigrationKind = onLogin.length === 1 ? 'A' : 'B'
    // The login's folders are adopted once: never when another agent's record names them already.
    const taken = home.agents.some((a) => a.record && PROVIDER_IDS.some((p) => a.record?.harnesses[p]?.configDir === login.configDirs[p]))
    for (const c of [adopter, ...onLogin.filter((o) => o !== adopter)]) {
      const folder = folderOf(c.id)
      const adopts = c === adopter && !taken
      const dirs = adopts
        ? { ...login.configDirs }
        : Object.fromEntries(PROVIDER_IDS.map((p) => [p, path.join(folder, `${p}-config`)])) as Record<ProviderId, string>
      if (!adopts) {
        const refused = inTheWay(c.id, PROVIDER_IDS.map((p) => dirs[p]))
        if (refused.length > 0) { problems.push(...refused); continue }
      }
      for (const p of PROVIDER_IDS) {
        if (adopts && existing.has(dirs[p])) continue
        // Where an undo gives its chats back: the login's folder for this CLI (made then, when the login had none).
        add({ op: 'mkdir', agent: c.id, provider: p, dir: dirs[p], giveBackTo: login.configDirs[p], login: loginId })
      }
      for (const s of c.spaces) {
        if (spaceLogin(s) !== loginId) { notes.push(`Space "${s.name}" ran on login "${labelOf(spaceLogin(s))}", its agent on "${labelOf(loginId)}"; the move to one folder per subscription takes its sign-in.`); continue }
        for (const session of sessionsOf(s.id)) if (session.loginId !== null) add({ op: 'ledger', sessionId: session.sessionId, loginId: null })
      }
      // The record keeps the login it came from: the step reads it to tell a space on another login apart.
      const record = newAgentRecord({ agentId: c.id, folder, skills: 'all', chrome: home.chrome, ...migratedChoices(home.choices, loginId) })
      for (const p of PROVIDER_IDS) record.harnesses[p] = { configDir: dirs[p] }
      add({ op: 'record', record: { ...record, login: loginId } })
      add({ op: 'runtime', agent: c.id })
      agents.push({
        id: c.id,
        name: c.name,
        kind,
        login: loginId,
        from: `login "${login.label}"`,
        to: folder,
        // Its spaces run on the login's subscription after the layout run (planSubscriptionFolders): nothing to sign in.
        signInNeeded: [],
        spaces: c.spaces.map((s) => s.id),
        claude: { before: adopts && existing.has(login.configDirs.claude) ? login.configDirs.claude : null, after: adopts ? dirs.claude : null },
        connectors: true,
      })
    }
  }

  // Kind C: a v1 record becomes v2.
  for (const a of home.agents) {
    if (!a.runtime) continue
    const record = a.record
    if (!record) { notes.push(`Agent "${a.name}" has a runtime of its own whose record can't be read; it is left as it is.`); continue }
    if (record.version !== 1) continue
    const folder = folderOf(a.id)
    const harnesses: AgentRecordV2['harnesses'] = { ...record.harnesses }
    for (const p of PROVIDER_IDS) {
      if (harnesses[p]) continue
      const dir = path.join(folder, `${p}-config`)
      if (!existing.has(dir)) add({ op: 'mkdir', agent: a.id, provider: p, dir })
      harnesses[p] = { configDir: dir }
    }
    add({ op: 'record', record: { version: 2, agentId: a.id, login: HOME_LOGIN, ...migratedChoices(home.choices, null), skills: record.skills, chrome: record.chrome, tempDir: record.tempDir, harnesses } })
    const claude = record.harnesses.claude?.configDir ?? null
    agents.push({
      id: a.id, name: a.name, kind: 'C', login: HOME_LOGIN, from: 'agent.json v1', to: folder, signInNeeded: [],
      spaces: spaces.filter((s) => s.agent === a.id).map((s) => s.id), claude: { before: claude, after: claude }, connectors: false, v1McpServers: record.mcpServers,
    })
  }

  if (orphans.length > 0) notes.push(`${orphans.length === 1 ? 'One chat whose space is gone stays where it is' : `${orphans.length} chats whose space is gone stay where they are`}, with the main agent: ${orphans.join(', ')}.`)
  if (problems.length > 0) return empty()
  return { agents, held: [], ops: BUCKETS.flatMap((b) => buckets.get(b)!), orphans, problems, waits: [], notes }
}

type BrowserProvider = 'claude' | 'codex'
export type MigrationAccount = { email: string | null; plan: string | null }
const BROWSER_CLIS: BrowserProvider[] = ['claude', 'codex']

/** A browser sign-in the alpha.1 step moved into an account folder of its agent, or gave one (MigrationReport.accounts). */
export interface MovedAccount {
  agent: string
  agentName: string
  cli: BrowserProvider
  subscription: string
  name: string
  /** Its folder was renamed into the account folder; false: the account folder was there, or another agent has the folder. */
  moved: boolean
  from: string
  to: string
  /** The prediction: Claude Code on macOS signs in once more after a move (its keychain entry names the old path). */
  signInNeeded: boolean
}

/** Where an alpha.1 agent kept the folder of a browser subscription (read for the undo of its runs, and as a source). */
export const accountFolderOf = (agentsDir: string, agentId: string, subscription: string, cli: ProviderId): string =>
  path.join(agentsDir, agentId, 'accounts', subscription, `${cli}-config`)

const FOLDER_BUCKETS = ['subscription', 'subscription-folder', 'carry-config', 'share-chats', 'space-use'] as const
const NO_USE: SpaceUse = { claude: null, codex: null, qwen: null }

/**
 * The layout run, planned from the home as it is (application/runtime-migration.ts applies it): every subscription gets
 * its folder <home>/subscriptions/<sub>/<cli>-config, every old folder's chats are shared, and each space without a
 * choice gets one. Nothing is renamed, moved or deleted, and no record is written.
 *
 * A subscription's old folders are read where they are: a login's folder a space ran on, an agent's main folder (0.27),
 * every agent's account folder for it (alpha.1, from the record or found on disk). The freshest credential among them
 * is carried in (`facts`, freshestCredential); token and API subscriptions have none to carry, only the user's config.
 * A subscription with no old folder gets its folder at the boot, not from a run.
 *
 * A space without a choice gets what its agent ran on: a subscription its record names, else, on its own sign-in, the
 * one the CLI names in the folder the space ran in (`probe`; one there by email is reused, one it can't name gets a
 * placeholder named at the next sign-in, no answer none). A space of an agent a base run gave empty folders beside a
 * login's ran in that login's folders (fromLogin). The fresh main folder of an alpha.1 agent is never probed.
 *
 * The chats of an old folder are shared once (MigrationHome.shared), and again when a space runs there no more: the
 * folder a space given a choice now ran in. A folder without a chat folder is not shared. A subscription that is gone
 * gets no folder; its old folders are shared all the same.
 */
export function planSubscriptionFolders(
  home: MigrationHome,
  subscriptions: Subscription[],
  probe: (cli: BrowserProvider, folder: string) => MigrationAccount | null | undefined,
  facts: (cli: ProviderId, folder: string) => CredentialFacts | null,
  since: string,
): MigrationPlan {
  const buckets = new Map<string, MigrationOp[]>(FOLDER_BUCKETS.map((b) => [b, []]))
  const push = (op: MigrationOp) => buckets.get(op.op)!.push(op)
  const cockpitHome = path.dirname(home.agentsDir)
  const known = new Map(subscriptions.map((sub) => [sub.id, sub]))
  /** The subscriptions in the order their folders are planned: the store's, then the new ones. */
  const order = subscriptions.map((sub) => sub.id)
  const held = new Map(home.held.map((h) => [h.space, h]))
  const existing = new Set(home.existing)
  const stepped = new Set(home.stepped ?? [])
  const fromLogin = home.fromLogin ?? {}
  const shared = new Set(home.shared ?? [])
  const carried = new Set(home.carried ?? [])
  /** The old folders of each subscription, in the order met. */
  const sources = new Map<string, string[]>()
  const addSource = (sub: string, folder: string | undefined) => {
    if (!folder || !existing.has(folder)) return
    const list = sources.get(sub) ?? []
    if (!list.includes(folder)) sources.set(sub, [...list, folder])
  }
  /** The folders a space given a choice now ran in: shared again. */
  const left = new Set<string>()
  /** The agent of the first space on each subscription. */
  const agentOn = new Map<string, string>()
  const chosenBy = (sub: string, agent: string) => { if (!agentOn.has(sub)) agentOn.set(sub, agent) }
  const loginFolder = (cli: ProviderId, dir: string) => home.logins.some((login) => login.configDirs[cli] === dir)
  const subscriptionFor = (cli: BrowserProvider, folder: string, account: MigrationAccount | undefined): Subscription => {
    const email = account?.email?.toLowerCase() ?? null
    const id = 'sub-' + createHash('sha256').update(`${cli}:${email ?? folder}`).digest('hex').slice(0, 12)
    const previous = [...known.values()].find((sub) => sub.cli === cli && sub.kind === 'signin' && (sub.id === id || (email !== null && sub.who?.toLowerCase() === email)))
    if (previous) return previous
    const named = accountName(cli, account ?? null)
    const subscription: Subscription = { id, cli, kind: 'signin', label: named.label, who: named.who, name: named.name, since }
    known.set(id, subscription)
    order.push(id)
    push({ op: 'subscription', subscription })
    return subscription
  }

  for (const homeAgent of home.agents) {
    const record = homeAgent.record
    if (record?.version !== 2) continue
    const id = record.agentId
    // A kind-B agent's folders were made empty beside its login's: they get the user's config of the login's folders.
    const login = fromLogin[id] !== undefined ? home.logins.find((item) => item.id === fromLogin[id]) : undefined
    for (const cli of login ? PROVIDER_IDS : []) {
      const to = record.harnesses[cli]?.configDir
      const from = login!.configDirs[cli]
      if (to && existing.has(to) && existing.has(from) && !carried.has(to)) push({ op: 'carry-config', provider: cli, from: [from], to })
    }
    for (const cli of PROVIDER_IDS) {
      for (const [sub, { configDir }] of Object.entries(record.accounts?.[cli] ?? {})) if (known.get(sub)?.cli === cli) addSource(sub, configDir)
    }
    /** Where a space without a choice ran per CLI. */
    const sourceOf = (space: HomeSpace, cli: ProviderId): string | undefined => {
      const main = record.harnesses[cli]?.configDir
      // After the alpha.1 step a space without a choice runs on the agent's record: in its main folder.
      if (stepped.has(id)) return main
      const heldSpace = held.get(space.id)
      const loginId = heldSpace?.logins[1] ?? space.login ?? home.defaultLogin
      const viaLogin = heldSpace || fromLogin[id] !== undefined || (loginId !== record.login && loginFolder(cli, main ?? ''))
      const login = viaLogin ? home.logins.find((item) => item.id === loginId) : undefined
      return login?.configDirs[cli] ?? main
    }
    for (const space of home.spaces.filter((item) => item.agent === id && !item.onboarding)) {
      if (space.use) {
        for (const cli of PROVIDER_IDS) {
          const sub = space.use[cli]
          const chosen = sub ? known.get(sub) : undefined
          if (!sub || chosen?.cli !== cli) continue
          // Where it ran before: a browser sign-in in alpha.1's account folder; a token or an API in the main folder,
          // and only before any layout run (a choice made since never ran there).
          addSource(sub, record.accounts?.[cli]?.[sub]?.configDir ?? (chosen.kind !== 'signin' && !home.laidOut ? record.harnesses[cli]?.configDir : undefined))
          chosenBy(sub, id)
        }
        continue
      }
      const use: SpaceUse = { ...NO_USE }
      const heldSpace = held.get(space.id)
      const loginId = heldSpace?.logins[1] ?? space.login ?? home.defaultLogin
      for (const cli of PROVIDER_IDS) {
        const alternate = !stepped.has(id) && (heldSpace || (loginId !== record.login && loginFolder(cli, record.harnesses[cli]?.configDir ?? '')))
        const selected = (alternate ? migratedChoices(home.choices, loginId).use : record.use)[cli]
        const folder = sourceOf(space, cli)
        if (selected && selected !== OWN && known.get(selected)?.cli === cli) {
          use[cli] = selected
          addSource(selected, folder)
          continue
        }
        // Once the alpha.1 step ran for the agent, its main folder is fresh: on macOS it would still answer through the
        // keychain entry of the folder that left. The space runs on nothing until one is picked.
        if (selected !== OWN || !folder || stepped.has(id) || !BROWSER_CLIS.includes(cli as BrowserProvider)) continue
        const account = probe(cli as BrowserProvider, folder)
        if (account === null) continue
        const subscription = subscriptionFor(cli as BrowserProvider, folder, account)
        use[cli] = subscription.id
        addSource(subscription.id, folder)
      }
      const before: Partial<Record<ProviderId, string>> = {}
      const after: Partial<Record<ProviderId, string>> = {}
      for (const cli of PROVIDER_IDS) {
        const was = sourceOf(space, cli)
        if (was) { before[cli] = was; left.add(sharedKey(cli, was)) }
        const sub = use[cli]
        if (sub) { after[cli] = subscriptionFolderOf(cockpitHome, sub, cli); chosenBy(sub, id) }
      }
      push({ op: 'space-use', space: space.id, use, before, after })
    }
  }

  const needs: SubscriptionFolderNeed[] = []
  for (const id of order) {
    const sub = known.get(id)!
    const dir = subscriptionFolderOf(cockpitHome, id, sub.cli)
    const configFrom = sources.get(id) ?? []
    // Carried into by a run in force already; or nothing of before to carry: the boot makes its folder (index.ts).
    if (carried.has(dir) || configFrom.length === 0) continue
    const signInFrom = sub.kind === 'signin'
      ? freshestCredential(configFrom.flatMap((folder) => { const found = facts(sub.cli, folder); return found ? [{ folder, facts: found }] : [] }))
      : null
    push({ op: 'subscription-folder', subscription: id, provider: sub.cli, dir, signInFrom, configFrom })
    needs.push({ subscription: id, name: sub.name, cli: sub.cli, dir, agent: agentOn.get(id) ?? null, signInNeeded: sub.kind === 'signin' && (signInFrom === null || (sub.cli === 'claude' && home.os === 'darwin')) })
  }

  // Every old folder: the logins', each agent's main and account folders, and account folders found on disk.
  const old: Array<[ProviderId, string]> = [
    ...home.logins.flatMap((login) => PROVIDER_IDS.map((cli): [ProviderId, string] => [cli, login.configDirs[cli]])),
    ...home.agents.flatMap(({ record }) => (record ? PROVIDER_IDS.flatMap((cli): Array<[ProviderId, string]> => [
      ...(record.harnesses[cli] ? [[cli, record.harnesses[cli].configDir] as [ProviderId, string]] : []),
      ...(record.version === 2 ? Object.values(record.accounts?.[cli] ?? {}).map(({ configDir }): [ProviderId, string] => [cli, configDir]) : []),
    ]) : [])),
    ...home.existing.flatMap((dir): Array<[ProviderId, string]> => {
      const cli = accountFolderCli(home.agentsDir, dir)
      return cli ? [[cli, dir]] : []
    }),
  ]
  const planned = new Set<string>()
  for (const [cli, folder] of old) {
    const key = sharedKey(cli, folder)
    if (planned.has(key) || !existing.has(folder) || !SHARED_CHAT_DIRS[cli].some((name) => existing.has(path.join(folder, name)))) continue
    if (shared.has(key) && !left.has(key)) continue
    planned.add(key)
    push({ op: 'share-chats', provider: cli, from: folder })
  }

  return {
    ops: FOLDER_BUCKETS.flatMap((b) => buckets.get(b)!),
    agents: [], held: [], orphans: [], problems: [], waits: [], notes: [],
    ...(needs.length > 0 ? { subscriptions: needs } : {}),
  }
}

/** The CLI of an alpha.1 account folder (<agents>/<id>/accounts/<sub>/<cli>-config); null for any other path. */
function accountFolderCli(agentsDir: string, dir: string): ProviderId | null {
  const parts = path.relative(agentsDir, dir).split(path.sep)
  if (parts.length !== 4 || parts[1] !== 'accounts' || parts[0].startsWith('..')) return null
  const cli = PROVIDER_IDS.find((id) => parts[3] === `${id}-config`)
  return cli ?? null
}

/** The report the UI and the CLI show (GET /api/runtime-migration). */
export interface MigrationReport {
  state: MigrationStateName
  at?: string
  agents: Array<{ id: string; name: string; kind: MigrationKind; from: string; to: string; signInNeeded: string[] }>
  /** Always empty: no space waits for an answer any more. */
  held: Array<{ space: string; spaceName: string; logins: string[] }>
  /** The browser sign-ins the alpha.1 step moved into account folders. */
  accounts: MovedAccount[]
  /** The subscription folders the layout run made, and which need a sign-in. */
  subscriptions: SubscriptionFolderNeed[]
  memoryNotes: number
  unmatched: string[]
  problems: string[]
}

export function migrationReport(input: {
  state: MigrationStateName
  at?: string
  plan: MigrationPlan | null
  memory?: { notes: number; unmatched: string[] }
  problems?: string[]
}): MigrationReport {
  const plan = input.plan
  return {
    state: input.state,
    ...(input.at ? { at: input.at } : {}),
    agents: (plan?.agents ?? []).map((a) => ({ id: a.id, name: a.name, kind: a.kind, from: a.from, to: a.to, signInNeeded: a.signInNeeded })),
    // Nothing waits for an answer any more; the field stays for the readers of 0.26/0.27's shape.
    held: [],
    accounts: plan?.accounts ?? [],
    subscriptions: plan?.subscriptions ?? [],
    memoryNotes: input.memory?.notes ?? 0,
    unmatched: input.memory?.unmatched ?? [],
    problems: [...(plan?.problems ?? []), ...(plan?.waits ?? []), ...(input.problems ?? []), ...(plan?.notes ?? [])],
  }
}

/** Claude Code's name for a project's folder under projects/: the path with every other character a dash. */
export const claudeProjectName = (folder: string): string => folder.replace(/[^a-zA-Z0-9]/g, '-')

/** One Claude project folder with memory files: its name, the files, and the conversations it keeps. */
export interface MemoryProject {
  name: string
  files: string[]
  /** The ids of its transcripts (<id>.jsonl). */
  transcripts: string[]
}

/** A folder a space's project runs in, with the brain scope of that project (null: a folder-only one). */
export interface SpaceFolder {
  space: string
  folder: string
  scope: string | null
}

export interface MemoryNote {
  space: string
  scope: string
  title: string
  file: string
}

/**
 * The space each memory file belongs to: the one whose project runs in the folder the Claude project is named after,
 * else the one space whose chats it keeps. A file of no space or of several is listed, not guessed.
 */
export function matchMemoryFiles(projects: MemoryProject[], folders: SpaceFolder[], sessions: HomeSession[], mainSpace: string): { notes: MemoryNote[]; unmatched: string[] } {
  const notes: MemoryNote[] = []
  const unmatched: string[] = []
  for (const project of projects) {
    const byFolder = folders.filter((f) => claudeProjectName(f.folder) === project.name)
    const byFolderSpaces = [...new Set(byFolder.map((f) => f.space))]
    let target: { space: string; scope: string } | null = null
    if (byFolderSpaces.length === 1) {
      target = { space: byFolderSpaces[0], scope: byFolder.find((f) => f.scope)?.scope ?? 'global' }
    } else if (byFolderSpaces.length === 0) {
      const ids = new Set(project.transcripts)
      const bySession = [...new Set(sessions.filter((s) => ids.has(s.providerSessionId ?? s.sessionId)).map((s) => s.spaceId ?? mainSpace))]
      if (bySession.length === 1) target = { space: bySession[0], scope: 'global' }
    }
    for (const file of project.files) {
      if (!target) { unmatched.push(file); continue }
      const at = file.indexOf(`${project.name}${path.sep}memory${path.sep}`)
      const rel = at >= 0 ? file.slice(at + project.name.length + '/memory/'.length) : path.basename(file)
      notes.push({ space: target.space, scope: target.scope, title: `Claude memory: ${project.name}/${rel}`, file })
    }
  }
  return { notes, unmatched }
}
