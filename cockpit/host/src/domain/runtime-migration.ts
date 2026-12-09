import type { SpaceUse } from './space-use.js'
import { createHash } from 'node:crypto'
import * as path from 'node:path'
import { PROVIDER_IDS, type ProviderId } from './agent-provider.js'
import { AGENT_ID, DEFAULT_CODEX, newAgentRecord, type AgentRecord, type AgentRecordV2, type CodexChoices } from './agent-runtime.js'
import { loginIdFor, startedOn } from './login.js'
import { OWN, accountName, type AgentUse, type Subscription } from './subscription.js'

/**
 * The agent runtime migration: a home from before the runtime model (domain/agent-runtime.ts) gets every agent onto
 * it. This plans it, purely, from the home as it is; application/runtime-migration.ts snapshots, applies the plan op
 * by op with a journal, and undoes it. Per agent (a home can be mixed):
 *
 *   A  the only agent whose spaces run on a login: that login's folders (one per agent CLI) are renamed into
 *      agents/<id>/<cli>-config, on the same disk, never copied; the login keeps its id and label and gets fresh empty
 *      folders (for what the cockpit still writes per login: the turn-hook config, the files of spaces on it).
 *   B  several agents on one login's folders: the main space's agent (else the first in space order) takes the rename;
 *      every other one gets new folders, the user's config copied from an explicit list (never a credential: it signs
 *      in once), and its own chats moved in (application/agents.ts moveSpaceSessions does the same for one space).
 *   C  an agent with a v1 record (`agent create` before version 2): the record becomes v2 with its skills and chrome,
 *      on a login of its own named after it (its folder holds its sign-in already), with empty Codex and Qwen
 *      folders. Its v1 MCP servers are plugins of its spaces already (the boot import); it carries no connectors.
 *
 * An agent whose spaces name different logins takes its first space's login; each other space is held: it stays as it
 * is, its sessions refused, its login's folders untouched, until the user answers split (the space gets an agent of
 * its own on its login) or merge (it joins the agent, its chats moved into the agent's folders). Another agent on a
 * held login waits with it. A session the ledger keeps under no space (null) is the main space's; one whose space is
 * gone stays where it is, with the main agent, and is listed.
 *
 * Ops are ordered so a crash between two leaves the home usable after a resume: renames first (nothing may make a
 * folder at a rename's target before it), fresh login folders, folders made and config copied, chats moved (a login's
 * folder read where its rename put it), records, logins, the agents' brains and bindings, the config marks, the ledger.
 * Every op can run twice: the applier resumes from its journal.
 *
 * Domain layer: no I/O.
 */

export type MigrationKind = 'A' | 'B' | 'C'
export type MigrationStateName = 'none' | 'planned' | 'applied' | 'held' | 'failed' | 'undone'
export type HeldChoice = 'split' | 'merge'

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
  adoptInPlace?: boolean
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
  /** Spaces held by an earlier run, waiting for an answer. */
  held: HeldSpace[]
  decisions: Record<string, HeldChoice>
  /**
   * The agents a step to subscriptions per space in force planned (application/runtime-migration.ts): their main
   * folders are fresh, so the step never probes or moves them again.
   */
  stepped?: string[]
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
  /** The step to subscriptions per space: the browser sign-ins it moved into account folders. */
  accounts?: MovedAccount[]
}

// Renames first: nothing may make a folder at a rename's target before it, and every later op reads a login's
// folders where the rename put them (`at`).
const BUCKETS = ['rename', 'fresh-folder', 'mkdir', 'copy-config', 'move-session', 'record', 'login', 'provision', 'bind', 'runtime', 'ledger'] as const

const slug = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

/** An id for a split agent: the agent's and the space's, unique and valid. */
function splitId(agent: string, spaceName: string, taken: Set<string>): string {
  const base = `${agent}-${slug(spaceName) || 'space'}`.slice(0, 56).replace(/-+$/, '')
  if (!taken.has(base) && AGENT_ID.test(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
}

export function planRuntimeMigration(home: MigrationHome): MigrationPlan {
  const buckets = new Map<MigrationOp['op'], MigrationOp[]>(BUCKETS.map((b) => [b, []]))
  const add = (op: MigrationOp) => buckets.get(op.op)!.push(op)
  const agents: PlannedAgent[] = []
  const problems: string[] = []
  const waits: string[] = []
  const notes: string[] = []
  const existing = new Set(home.existing)
  const loginOf = new Map(home.logins.map((l) => [l.id, l]))
  const agentOf = new Map(home.agents.map((a) => [a.id, a]))
  const spaces = [...home.spaces].sort((a, b) => Number(b.main) - Number(a.main))
  const mainSpace = spaces.find((s) => s.main) ?? null
  const spaceById = new Map(spaces.map((s) => [s.id, s]))
  const spaceLogin = (s: HomeSpace) => s.login ?? home.defaultLogin
  const folderOf = (id: string) => path.join(home.agentsDir, id)
  const labelOf = (id: string) => loginOf.get(id)?.label ?? id
  const sessionsOf = (spaceId: string) => home.sessions.filter((s) => (s.spaceId ?? mainSpace?.id ?? null) === spaceId)
  const orphans = home.sessions.filter((s) => s.spaceId !== null && !spaceById.has(s.spaceId)).map((s) => s.sessionId)
  const empty = (): MigrationPlan => ({ agents: [], held: home.held.filter((h) => spaceById.has(h.space)), ops: [], orphans, problems, waits, notes })

  for (const s of spaces) {
    if (!s.agent || !agentOf.has(s.agent)) waits.push(`Space "${s.name}" has no agent yet; the migration waits until the agent upgrade has bound it.`)
    else if (!agentOf.get(s.agent)!.runtime && !loginOf.has(spaceLogin(s))) waits.push(`Space "${s.name}" names the login "${spaceLogin(s)}", which is gone; pick one in Settings › Spaces first.`)
  }
  if (waits.length > 0 && !home.adoptInPlace) return empty()
  if (home.adoptInPlace) notes.push(...waits.splice(0))

  /** What stands in the way of the agent's new CLI folders: one of them there already, or anything in its folder but its temp folder. */
  const inTheWay = (agentId: string, dirs: string[]): string[] => {
    const folder = folderOf(agentId)
    const free = new Set([path.join(folder, 'tmp'), path.join(folder, 'agent.json')])
    const there = dirs.filter((dir) => existing.has(dir))
    const other = [...existing].some((p) => path.dirname(p) === folder && !free.has(p) && !dirs.includes(p))
    return [
      ...there.map((dir) => `${dir} is there already; the migration renames into a free place only.`),
      ...(other ? [`${folder} holds more than its temp folder; the migration renames into a free place only.`] : []),
    ]
  }

  // Held spaces of an earlier run: answered, or still waiting.
  const stillHeld: HeldSpace[] = []
  const splits: Array<{ held: HeldSpace; id: string; name: string }> = []
  const takenIds = new Set([...home.taken, ...home.agents.map((a) => a.id)])
  for (const held of home.adoptInPlace ? [] : home.held) {
    const s = spaceById.get(held.space)
    if (!s) continue
    const choice = home.decisions[held.space]
    if (choice === 'merge') {
      const record = agentOf.get(held.agent)?.record
      if (record?.version !== 2) { problems.push(`Agent "${held.agent}" has no runtime of its own to take space "${held.spaceName}".`); continue }
      for (const session of sessionsOf(held.space)) {
        const from = loginOf.get(startedOn(session.loginId))?.configDirs[session.provider]
        const to = record.harnesses[session.provider]?.configDir
        if (from && to) add({ op: 'move-session', sessionId: session.sessionId, provider: session.provider, providerSessionId: session.providerSessionId, from, to })
        add({ op: 'ledger', sessionId: session.sessionId, loginId: null })
      }
    } else if (choice === 'split') {
      const id = splitId(held.agent, held.spaceName, takenIds)
      takenIds.add(id)
      splits.push({ held, id, name: `${agentOf.get(held.agent)?.name ?? held.agent} (${held.spaceName})` })
    } else {
      stillHeld.push(held)
    }
  }

  // The agents that run on a login's folders today, each with its spaces (a split space under its new agent).
  const heldIds = new Set(home.adoptInPlace ? [] : home.held.map((h) => h.space))
  type Candidate = { id: string; name: string; spaces: HomeSpace[]; split: boolean }
  const candidates: Candidate[] = home.agents
    .filter((a) => !a.runtime)
    .map((a) => ({ id: a.id, name: a.name, split: false, spaces: spaces.filter((s) => s.agent === a.id && !heldIds.has(s.id)) }))
    .filter((c) => c.spaces.length > 0 && loginOf.has(spaceLogin(c.spaces[0])))
  for (const split of splits) candidates.push({ id: split.id, name: split.name, split: true, spaces: [spaceById.get(split.held.space)!] })
  const order = (c: Candidate) => spaces.indexOf(c.spaces[0])
  candidates.sort((a, b) => order(a) - order(b))

  // Pass 1: each takes its first space's login; a space on another login is held, and blocks that login.
  const newlyHeld: HeldSpace[] = []
  const loginOfCandidate = new Map<string, string>()
  for (const c of candidates) {
    const login = spaceLogin(c.spaces[0])
    loginOfCandidate.set(c.id, login)
    for (const s of c.spaces.slice(1)) {
      if (!home.adoptInPlace && spaceLogin(s) !== login) newlyHeld.push({ space: s.id, spaceName: s.name, agent: c.id, logins: [login, spaceLogin(s)] })
    }
  }
  const blocked = new Set([...stillHeld, ...newlyHeld].map((h) => h.logins[1]))
  // Pass 2: an agent on a blocked login waits with it (and holds nothing of its own).
  const deferred = new Set(candidates.filter((c) => blocked.has(loginOfCandidate.get(c.id)!)).map((c) => c.id))
  for (const c of candidates) {
    if (!deferred.has(c.id)) continue
    const waitsFor = [...stillHeld, ...newlyHeld].find((h) => h.logins[1] === loginOfCandidate.get(c.id))
    notes.push(`Agent "${c.name}" stays on login "${labelOf(loginOfCandidate.get(c.id)!)}" until space "${waitsFor?.spaceName}" is split or merged.`)
  }
  const held = home.adoptInPlace ? home.held : [...stillHeld, ...newlyHeld.filter((h) => !deferred.has(h.agent))]
  const heldNow = new Set(held.map((h) => h.space))

  const users = new Map<string, Candidate[]>()
  for (const c of candidates) {
    if (deferred.has(c.id)) continue
    const login = loginOfCandidate.get(c.id)!
    users.set(login, [...(users.get(login) ?? []), c])
  }

  for (const [loginId, onLogin] of users) {
    const login = loginOf.get(loginId)!
    const renamer = onLogin.find((c) => c.spaces.some((s) => s.main)) ?? onLogin[0]
    const kind: MigrationKind = onLogin.length === 1 ? 'A' : 'B'
    for (const c of [renamer, ...onLogin.filter((o) => o !== renamer)]) {
      const folder = folderOf(c.id)
      const dirs = Object.fromEntries(PROVIDER_IDS.map((p) => [p, path.join(folder, `${p}-config`)])) as Record<ProviderId, string>
      const refused = inTheWay(c.id, PROVIDER_IDS.map((p) => dirs[p]))
      if (refused.length > 0) { problems.push(...refused); continue }
      const adopts = home.adoptInPlace === true && c === renamer &&
        !home.agents.some((a) => a.record && PROVIDER_IDS.some((p) => a.record?.harnesses[p]?.configDir === login.configDirs[p]))
      const renames = !home.adoptInPlace && c === renamer
      if (adopts) Object.assign(dirs, login.configDirs)
      for (const p of PROVIDER_IDS) {
        if (adopts && existing.has(dirs[p])) continue
        if (renames && existing.has(login.configDirs[p])) {
          add({ op: 'rename', agent: c.id, login: loginId, from: login.configDirs[p], to: dirs[p] })
          add({ op: 'fresh-folder', login: loginId, dir: login.configDirs[p] })
        } else {
          // Where an undo gives its chats back: the login's folder for this CLI (made then, when the login had none).
          add({ op: 'mkdir', agent: c.id, provider: p, dir: dirs[p], giveBackTo: login.configDirs[p], login: loginId })
          if (!renames && !adopts && existing.has(login.configDirs[p])) add({ op: 'copy-config', provider: p, from: login.configDirs[p], to: dirs[p] })
        }
      }
      for (const s of c.spaces.filter((x) => !heldNow.has(x.id) && (!home.adoptInPlace || spaceLogin(x) === loginId))) {
        for (const session of sessionsOf(s.id)) {
          const started = startedOn(session.loginId)
          if (!((renames || adopts) && started === loginId)) {
            const source = loginOf.get(started)
            if (!source || blocked.has(started)) { notes.push(`The chat ${session.sessionId} stays in the folders of login "${labelOf(started)}".`); continue }
            add({ op: 'move-session', sessionId: session.sessionId, provider: session.provider, providerSessionId: session.providerSessionId, from: source.configDirs[session.provider], to: dirs[session.provider] })
          }
          if (session.loginId !== null) add({ op: 'ledger', sessionId: session.sessionId, loginId: null })
        }
      }
      const record = newAgentRecord({ agentId: c.id, login: loginId, folder, skills: 'all', chrome: home.chrome, ...migratedChoices(home.choices, loginId) })
      if (adopts) {
        for (const p of PROVIDER_IDS) record.harnesses[p] = { configDir: dirs[p] }
      }
      add({ op: 'record', record })
      if (c.split) {
        add({ op: 'provision', agent: c.id, name: c.name })
        add({ op: 'bind', space: c.spaces[0].id, agent: c.id })
      } else {
        add({ op: 'runtime', agent: c.id })
      }
      const keychain = renames && home.os === 'darwin' && login.signedIn.includes('claude') ? ['claude' as ProviderId] : []
      agents.push({
        id: c.id,
        name: c.name,
        kind,
        login: loginId,
        from: `login "${login.label}"`,
        to: folder,
        // A copy never carries a sign-in; macOS keeps Claude Code's in the keychain by the folder's path.
        signInNeeded: adopts ? [] : renames ? keychain : [...login.signedIn],
        spaces: c.spaces.map((s) => s.id),
        claude: { before: (renames || adopts) && existing.has(login.configDirs.claude) ? login.configDirs.claude : null, after: renames || adopts ? dirs.claude : null },
        connectors: true,
      })
    }
  }

  // Kind C: a v1 record becomes v2 on a login of its own.
  const loginIds = home.logins.map((l) => l.id)
  const labels = home.logins.map((l) => l.label.toLowerCase())
  for (const a of home.agents) {
    if (!a.runtime) continue
    const record = a.record
    if (!record) { notes.push(`Agent "${a.name}" has a runtime of its own whose record can't be read; it is left as it is.`); continue }
    if (record.version !== 1) continue
    const id = loginIdFor(a.name, loginIds)
    loginIds.push(id)
    const label = labels.includes(a.name.toLowerCase()) ? `${a.name} (agent)` : a.name
    labels.push(label.toLowerCase())
    const folder = folderOf(a.id)
    const harnesses: AgentRecordV2['harnesses'] = { ...record.harnesses }
    for (const p of PROVIDER_IDS) {
      if (harnesses[p]) continue
      const dir = path.join(folder, `${p}-config`)
      if (!existing.has(dir)) add({ op: 'mkdir', agent: a.id, provider: p, dir })
      harnesses[p] = { configDir: dir }
    }
    if (!home.adoptInPlace) add({ op: 'login', id, label })
    add({ op: 'record', record: { version: 2, agentId: a.id, login: home.adoptInPlace ? 'home' : id, ...migratedChoices(home.choices, null), skills: record.skills, chrome: record.chrome, tempDir: record.tempDir, harnesses } })
    const claude = record.harnesses.claude?.configDir ?? null
    agents.push({
      id: a.id, name: a.name, kind: 'C', login: id, from: 'agent.json v1', to: folder, signInNeeded: [],
      spaces: spaces.filter((s) => s.agent === a.id).map((s) => s.id), claude: { before: claude, after: claude }, connectors: false, v1McpServers: record.mcpServers,
    })
  }

  if (orphans.length > 0) notes.push(`${orphans.length === 1 ? 'One chat whose space is gone stays where it is' : `${orphans.length} chats whose space is gone stay where they are`}, with the main agent: ${orphans.join(', ')}.`)
  for (const h of held) notes.push(`Space "${h.spaceName}" runs on login "${labelOf(h.logins[1])}", its agent on "${labelOf(h.logins[0])}": split it into an agent of its own, or merge it into its agent.`)
  if (problems.length > 0) return { ...empty(), held: [] }
  // A folder a rename takes away is read where the rename put it.
  const renamed = new Map(buckets.get('rename')!.map((o) => [(o as { from: string }).from, (o as { to: string }).to]))
  const at = (dir: string) => renamed.get(dir) ?? dir
  const ops = BUCKETS.flatMap((b) => buckets.get(b)!).map((op) => (op.op === 'move-session' || op.op === 'copy-config' ? { ...op, from: at(op.from) } : op))
  return { agents, held, ops, orphans, problems, waits, notes }
}

type BrowserProvider = 'claude' | 'codex'
export type MigrationAccount = { email: string | null; plan: string | null }
const BROWSER_CLIS: BrowserProvider[] = ['claude', 'codex']

/** A browser sign-in the step moved into an account folder of its agent, or gave one (MigrationReport.accounts). */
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

/** Where an agent keeps the folder of a browser subscription. */
export const accountFolderOf = (agentsDir: string, agentId: string, subscription: string, cli: ProviderId): string =>
  path.join(agentsDir, agentId, 'accounts', subscription, `${cli}-config`)

const STEP_BUCKETS = ['subscription', 'account-folder', 'mkdir', 'main-folder', 'copy-config', 'move-session', 'record', 'space-use', 'ledger'] as const

/**
 * The step to subscriptions per space, planned from the home as it is (application/runtime-migration.ts applies it):
 * every browser sign-in an agent (v2 record) keeps in its main folder, or in a login's folder one of its spaces ran on,
 * moves by rename into agents/<id>/accounts/<sub>/<cli>-config, with every chat in it; the agent gets a fresh main
 * folder (its user config copied, never a credential), which serves its setup-token and API spaces only. Each space
 * that has no choice yet gets one per CLI.
 *
 * What moves is read from the record and the spaces' choices: an account of the record whose folder is the main folder
 * or a login's, and, for a space without a choice whose agent ran a CLI on its own sign-in, the folder that space ran
 * in. Only then is the CLI asked who is signed in there (`probe`): an account it names becomes a subscription (one
 * there by email is reused); one it can't name (no answer, no email) is moved anyway under a placeholder subscription
 * named at the next sign-in; none leaves the folder as it is. The fresh main folder is never probed: on macOS it still
 * answers through the keychain entry of the folder that left. A folder another agent has is not moved: the space gets
 * the same subscription with an empty account folder, to sign in once. An account folder that is there already takes
 * the chats; the old sign-in stays in the main folder, unused.
 *
 * Chats of the agent's spaces end up in the folder their choice names: those that ran in a moved folder and run on a
 * setup-token, an API or nothing go back to the fresh main folder.
 */
export function planSpaceSubscriptions(
  home: MigrationHome,
  subscriptions: Subscription[],
  probe: (cli: BrowserProvider, folder: string) => MigrationAccount | null | undefined,
  since: string,
): MigrationPlan {
  const buckets = new Map<string, MigrationOp[]>(STEP_BUCKETS.map((b) => [b, []]))
  const push = (op: MigrationOp) => buckets.get(op.op)!.push(op)
  const known = new Map(subscriptions.map((sub) => [sub.id, sub]))
  const held = new Map(home.held.map((h) => [h.space, h]))
  const existing = new Set(home.existing)
  const mainSpace = home.spaces.find((space) => space.main)?.id
  const notes: string[] = []
  const accounts: MovedAccount[] = []
  const owners = new Map<string, string>()
  for (const { record } of home.agents) {
    if (record?.version !== 2) continue
    for (const cli of PROVIDER_IDS) {
      for (const { configDir } of [...Object.values(record.accounts?.[cli] ?? {}), ...(record.harnesses[cli] ? [record.harnesses[cli]] : [])]) {
        if (!owners.has(configDir)) owners.set(configDir, record.agentId)
      }
    }
  }
  const loginFolder = (cli: ProviderId, dir: string) => home.logins.some((login) => login.configDirs[cli] === dir)
  const subscriptionFor = (cli: BrowserProvider, folder: string, account: MigrationAccount | undefined): Subscription => {
    const email = account?.email?.toLowerCase() ?? null
    const id = 'sub-' + createHash('sha256').update(`${cli}:${email ?? folder}`).digest('hex').slice(0, 12)
    const previous = [...known.values()].find((sub) => sub.cli === cli && sub.kind === 'signin' && (sub.id === id || (email !== null && sub.who?.toLowerCase() === email)))
    if (previous) return previous
    const named = accountName(cli, account ?? null)
    const subscription: Subscription = { id, cli, kind: 'signin', label: named.label, who: named.who, name: named.name, since }
    known.set(id, subscription)
    push({ op: 'subscription', subscription })
    return subscription
  }

  /** Folders renamed by this plan, of every agent: where their content is once the renames ran. */
  const renamed = new Map<string, string>()
  const where = (dir: string) => renamed.get(dir) ?? dir
  const stepped = new Set(home.stepped ?? [])
  // First every agent's account folders, so that a chat is read where any agent's rename put its folder.
  const planned = home.agents.flatMap((homeAgent) => {
    const record = homeAgent.record
    if (record?.version !== 2) return []
    const id = record.agentId
    const spaces = home.spaces.filter((space) => space.agent === id && !space.onboarding)
    const nextAccounts: NonNullable<AgentRecordV2['accounts']> = Object.fromEntries(Object.entries(record.accounts ?? {}).map(([cli, map]) => [cli, { ...map }]))
    const harnesses = { ...record.harnesses }
    /** The choice each space without one gets, and the folder its chats are in now per CLI. */
    const chosen = new Map<string, SpaceUse>()
    const sourceOf = (space: HomeSpace, cli: ProviderId, session?: HomeSession): string | undefined => {
      const main = record.harnesses[cli]?.configDir
      if (space.use) {
        const sub = space.use[cli]
        return (sub ? record.accounts?.[cli]?.[sub]?.configDir : undefined) ?? main
      }
      // After the step a space without a choice runs on the agent's record: in its main folder.
      if (stepped.has(id)) return main
      const heldSpace = held.get(space.id)
      const loginId = heldSpace?.logins[1] ?? space.login ?? home.defaultLogin
      const alternate = heldSpace || (loginId !== record.login && loginFolder(cli, main ?? '')) ? home.logins.find((login) => login.id === (session?.loginId ?? loginId)) : undefined
      return alternate?.configDirs[cli] ?? main
    }

    for (const cli of BROWSER_CLIS) {
      const main = record.harnesses[cli]?.configDir
      if (!main) continue
      // The folders whose sign-in moves, with the subscription each becomes.
      const sources = new Map<string, string>()
      for (const [sub, { configDir }] of Object.entries(record.accounts?.[cli] ?? {})) {
        if (configDir === main || loginFolder(cli, configDir)) sources.set(configDir, sub)
      }
      for (const space of spaces) {
        if (space.use) continue
        const use = chosen.get(space.id) ?? { claude: null, codex: null, qwen: null }
        chosen.set(space.id, use)
        const heldSpace = held.get(space.id)
        const loginId = heldSpace?.logins[1] ?? space.login ?? home.defaultLogin
        const alternate = !stepped.has(id) && (heldSpace || (loginId !== record.login && loginFolder(cli, main)))
        const legacy = alternate ? migratedChoices(home.choices, loginId).use : record.use
        const selected = legacy[cli]
        const folder = sourceOf(space, cli)
        if (selected && selected !== OWN && known.get(selected)?.cli === cli) { use[cli] = selected; continue }
        // Once the step ran for the agent, its main folder is fresh: on macOS it would still answer through the
        // keychain entry of the folder that left. The space runs on nothing until one is picked.
        if (selected !== OWN || !folder || stepped.has(id)) continue
        const adopted = sources.get(folder)
        if (adopted) { use[cli] = adopted; continue }
        const account = probe(cli, folder)
        if (account === null) continue
        const subscription = subscriptionFor(cli, folder, account)
        sources.set(folder, subscription.id)
        use[cli] = subscription.id
      }
      for (const [folder, sub] of sources) {
        const target = accountFolderOf(home.agentsDir, id, sub, cli)
        if (folder === target) continue
        const name = known.get(sub)?.name ?? sub
        const entry = { agent: id, agentName: homeAgent.name, cli, subscription: sub, name, from: folder, to: target }
        nextAccounts[cli] = { ...nextAccounts[cli], [sub]: { configDir: target } }
        if (owners.has(folder) && owners.get(folder) !== id) {
          if (!existing.has(target)) push({ op: 'mkdir', agent: id, provider: cli, dir: target })
          accounts.push({ ...entry, moved: false, signInNeeded: true })
          notes.push(`${homeAgent.name}: the ${cli === 'claude' ? 'Claude Code' : 'Codex'} folder ${folder} belongs to agent "${owners.get(folder)}"; sign in once more to “${name}”.`)
          continue
        }
        if (existing.has(target)) {
          accounts.push({ ...entry, moved: false, signInNeeded: false })
          notes.push(`${homeAgent.name}: the account folder ${target} is there already; the chats move there, and the old sign-in stays in its main folder, unused.`)
          continue
        }
        push({ op: 'account-folder', agent: id, provider: cli, subscription: sub, from: folder, to: target })
        renamed.set(folder, target)
        accounts.push({ ...entry, moved: true, signInNeeded: cli === 'claude' && home.os === 'darwin' })
        if (folder === main) {
          const fresh = path.join(home.agentsDir, id, `${cli}-config`)
          push({ op: 'main-folder', agent: id, provider: cli, dir: fresh, account: target })
          push({ op: 'copy-config', provider: cli, from: target, to: fresh })
          harnesses[cli] = { configDir: fresh }
        }
      }
    }
    return [{ record, spaces, chosen, nextAccounts, harnesses, sourceOf }]
  })

  // Then every chat of each agent's spaces to the folder its space's choice names, read where the renames put it.
  for (const { record, spaces, chosen, nextAccounts, harnesses, sourceOf } of planned) {
    for (const space of spaces) {
      const use = space.use ?? chosen.get(space.id) ?? { claude: null, codex: null, qwen: null }
      const from: Partial<Record<ProviderId, string>> = {}
      const to: Partial<Record<ProviderId, string>> = {}
      for (const cli of PROVIDER_IDS) {
        const sub = use[cli]
        const target = (sub ? nextAccounts[cli]?.[sub]?.configDir : undefined) ?? harnesses[cli]?.configDir
        from[cli] = sourceOf(space, cli)
        to[cli] = target
        if (!target) continue
        for (const session of home.sessions.filter((item) => (item.spaceId ?? mainSpace) === space.id && item.provider === cli)) {
          const source = sourceOf(space, cli, session)
          if (source && where(source) !== target) push({ op: 'move-session', ...session, from: where(source), to: target })
          if (session.loginId !== null) push({ op: 'ledger', sessionId: session.sessionId, loginId: null })
        }
      }
      if (!space.use) push({ op: 'space-use', space: space.id, use, before: from, after: to })
    }
    const next: AgentRecordV2 = { ...record, harnesses, ...(Object.keys(nextAccounts).length > 0 ? { accounts: nextAccounts } : {}) }
    if (JSON.stringify(next) !== JSON.stringify(record)) push({ op: 'record', record: next })
  }

  return {
    ops: STEP_BUCKETS.flatMap((b) => buckets.get(b)!),
    agents: [], held: [], orphans: [], problems: [], waits: [], notes,
    ...(accounts.length > 0 ? { accounts } : {}),
  }
}

/**
 * The spaces whose folders a plan renames, moves chats out of or into, or binds: those of the agents it names, those
 * on a login whose folders it takes, and those of the chats it moves. None of them may run a session while it runs.
 */
export function touchedSpaces(plan: MigrationPlan, home: Pick<MigrationHome, 'spaces' | 'sessions' | 'defaultLogin'>): string[] {
  const agents = new Set<string>()
  const logins = new Set<string>()
  const spaces = new Set<string>()
  const main = home.spaces.find((s) => s.main)?.id
  for (const op of plan.ops) {
    if (op.op === 'record') agents.add(op.record.agentId)
    else if ('agent' in op) agents.add(op.agent)
    if (op.op === 'rename' || op.op === 'fresh-folder' || (op.op === 'mkdir' && op.login)) logins.add(op.login!)
    if (op.op === 'bind') spaces.add(op.space)
    if (op.op === 'move-session' || op.op === 'ledger') {
      const session = home.sessions.find((x) => x.sessionId === op.sessionId)
      const space = session ? session.spaceId ?? main : undefined
      if (space) spaces.add(space)
    }
  }
  for (const s of home.spaces) if ((s.agent && agents.has(s.agent)) || logins.has(s.login ?? home.defaultLogin)) spaces.add(s.id)
  return [...spaces]
}

/** The report the UI and the CLI show (GET /api/runtime-migration). */
export interface MigrationReport {
  state: MigrationStateName
  at?: string
  agents: Array<{ id: string; name: string; kind: MigrationKind; from: string; to: string; signInNeeded: string[] }>
  held: Array<{ space: string; spaceName: string; logins: string[] }>
  /** The browser sign-ins the step to subscriptions per space moved into account folders. */
  accounts: MovedAccount[]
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
    held: (plan?.held ?? []).map((h) => ({ space: h.space, spaceName: h.spaceName, logins: h.logins })),
    accounts: plan?.accounts ?? [],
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
