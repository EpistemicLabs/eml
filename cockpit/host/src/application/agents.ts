import { AGENT_ID, newAgentRecord, parseCodexChoices, type AgentRecord, type AgentRecordV2, type CodexChoices } from '../domain/agent-runtime.js'
import type { ProviderId } from '../domain/agent-provider.js'
import type { FolderSet } from '../domain/folder-set.js'
import { startedOn, type LoginAccount, type SessionLogin } from '../domain/login.js'
import type { LoginAgents, Logins } from './logins.js'
import { KINDS, OWN, isUseValue, usualChoices, type AgentUse } from '../domain/subscription.js'
import { PROVIDER_IDS } from '../domain/agent-provider.js'
import type { SubscriptionAgents, SubscriptionStore } from './subscriptions.js'

/**
 * The agents of a home (Settings › Agents, the new-space dialog, `eml-cockpit agent create`): a new agent with its
 * own runtime, its login and switches, and a space moved from one agent to another with its chats.
 *
 * A new agent gets, in this order: its folders (one config folder per agent CLI and a temp folder, owner-only) with
 * its v2 record (domain/agent-runtime.ts newAgentRecord), its brain with its entry in the cockpit config marked
 * `runtime`, and its runtime opened in the running cockpit, so a space bound to it works without a restart. What a
 * later part refuses takes the earlier ones back (the brain itself stays in control.db, unbound).
 *
 * Its sign-in is kept in its own folders; the login its record names says which subscription that is
 * (domain/login.ts). The rules are the domain's; this keeps the records, the brains, the spaces and the chats in
 * step with them.
 */

export type AgentErrorCode =
  | 'INVALID_NAME' | 'INVALID_INPUT' | 'AGENT_EXISTS' | 'NO_SUCH_AGENT' | 'NO_SUCH_LOGIN' | 'NO_SUCH_SPACE'
  | 'NO_OWN_RUNTIME' | 'RECORD_V1' | 'RUNTIME_PROBLEM' | 'SESSIONS_RUNNING' | 'NO_SUCH_SUBSCRIPTION'

export class AgentError extends Error {
  constructor(readonly code: AgentErrorCode, message: string) {
    super(message)
  }
}

/** The agents' records and folders on disk (infrastructure/agent-records.ts, agent-folders.ts). */
export interface AgentRecords {
  /** The agent's own folder: its record, its config folders, its temp folder. */
  folderOf(agentId: string): string
  /** Whether the agent's folder is taken: there with more in it than the temp folder a session may have made. */
  exists(agentId: string): boolean
  /** Throws with what is wrong (missing, unreadable, invalid). */
  read(agentId: string): AgentRecord
  /** Makes the folders the record names, owner-only, then writes the record. */
  create(record: AgentRecordV2): void
  write(record: AgentRecord): void
  /** The agent's folder with all it holds. */
  remove(agentId: string): void
}

/** The agents' brains and their entries in the cockpit config (provision.ts, agents.ts). */
export interface AgentBrainStore {
  /** Ids a new agent may not take: the home's agents and the human's handle. */
  taken(): Promise<string[]>
  /** The agent's brain and its config entry, marked as running in a runtime of its own. */
  provision(agent: { id: string; name: string }): Promise<{ brainId: string; token: string }>
  /** Its config entry out again. */
  forget(agentId: string): Promise<void>
  /** The home's agents now, with their names and whether each runs in a runtime of its own. */
  list(): Array<{ id: string; name: string; ownRuntime: boolean }>
}

/** The running cockpit. */
export interface LiveAgents {
  /** The agent's brain joins the cockpit's agents, and each agent CLI writes its files into the agent's folders. */
  open(agentId: string, brain: { brainId: string; token: string }, record: AgentRecordV2): void
  /** The spaces bound to the agent read its record again and write their session files. */
  reopen(agentId: string): Promise<void>
  /** Whether each agent CLI the record names is signed in in the agent's folders. */
  signedIn(record: AgentRecord): Promise<Partial<Record<ProviderId, boolean>>>
  /** Per agent CLI the record names, the account signed in in the agent's folder; null where none is. */
  accounts(record: AgentRecord): Promise<Partial<Record<ProviderId, LoginAccount | null>>>
  /** The model endpoint Qwen Code runs with on the login the record names; null when the record names no Qwen Code folder or none is set. */
  qwenEndpoint(record: AgentRecord): ModelEndpoint | null
}

/** An OpenAI-compatible model endpoint (Qwen Code's sign-in in effect). */
export interface ModelEndpoint {
  baseUrl: string
  model: string
}

/** A space as the agents see it. */
export interface AgentSpace {
  id: string
  name: string
  agent: string | null
  /** How the session ledger keys the space. */
  ledgerKey: string | null
  /** The login it runs on while its agent has no runtime of its own. */
  loginId: string
}

export interface AgentSpaces {
  get(spaceId: string): AgentSpace | undefined
  /** Whether a session of the space runs now. */
  running(spaceId: string): boolean
  accountHomes?(spaceId: string, agentId: string): { from: SessionHome; to: SessionHome } | null
  /** Binds the space to the agent in the config and opens it on the agent's runtime: its session files follow. */
  bind(spaceId: string, agentId: string): Promise<void>
}

/** A session of a space as the ledger keeps it (session → space). */
export interface SpaceSession {
  sessionId: string
  provider: ProviderId
  providerSessionId: string | null
  /** The login whose folders keep its conversation; null for one in its agent's own runtime. */
  loginId: string | null
}

/** A session's transcript files of its agent CLI (infrastructure/session-transcripts.ts). */
export interface SessionTranscripts {
  /** The files and folders of the session's conversation in this config folder. */
  find(session: SpaceSession, configDir: string): string[]
  /** Renames one into the same place under `toDir` (the same disk, never a copy); false when one is there already. */
  move(file: string, fromDir: string, toDir: string): boolean
}

export interface SpaceSessionsDeps {
  sessions(ledgerKey: string | null): SpaceSession[]
  setLogin(sessionId: string, loginId: string | null): void
  transcripts: SessionTranscripts
}

/** Where an agent keeps a session: its config folders, and the login that names them (null: its own runtime). */
export interface SessionHome {
  configDirs: Partial<Record<ProviderId, string>>
  loginId: string | null
}

/** One chat file moved: where it was, and the folders it went from and to (so it can be moved back). */
export interface MovedChat { file: string; from: string; to: string }

/**
 * One session's chat files renamed from `fromDir` into the same place under `toDir`: a file the target has already is
 * never overwritten and stays where it was (`kept`), as does every file when there is no target folder. Nothing
 * without a source, or into the folder it is in. Credentials are never touched: only the transcripts move.
 */
export function moveSessionChats(transcripts: SessionTranscripts, session: SpaceSession, fromDir: string | undefined, toDir: string | undefined): { moved: MovedChat[]; kept: string[] } {
  const moved: MovedChat[] = []
  const kept: string[] = []
  if (!fromDir || fromDir === toDir) return { moved, kept }
  for (const file of transcripts.find(session, fromDir)) {
    if (toDir && transcripts.move(file, fromDir, toDir)) moved.push({ file, from: fromDir, to: toDir })
    else kept.push(file)
  }
  return { moved, kept }
}

/**
 * The chats of a space move with it from one agent to another (and, in the migration, from a login into an agent's
 * own folders): each session the ledger keeps under the space has its CLI's transcript renamed from where `from`
 * keeps it to the same place where `to` does (moveSessionChats), and the ledger names the login that keeps it now.
 */
export function moveSpaceSessions(
  deps: SpaceSessionsDeps,
  space: { ledgerKey: string | null },
  from: (session: SpaceSession) => SessionHome,
  to: (session: SpaceSession) => SessionHome,
): { moved: number; kept: string[] } {
  let moved = 0
  const kept: string[] = []
  for (const session of deps.sessions(space.ledgerKey)) {
    const source = from(session)
    const target = to(session)
    const fromDir = source.configDirs[session.provider]
    const toDir = target.configDirs[session.provider]
    if (!fromDir || fromDir === toDir) continue
    const result = moveSessionChats(deps.transcripts, session, fromDir, toDir)
    moved += result.moved.length
    kept.push(...result.kept)
    if (toDir && source.loginId !== target.loginId) deps.setLogin(session.sessionId, target.loginId)
  }
  return { moved, kept }
}

/**
 * The cockpit-wide choices an agent without a runtime of its own runs on: the CLI new sessions
 * start with, and whether they ask before risky actions (off only when every agent CLI acts without asking).
 */
export interface CockpitWideChoices {
  read(): { start: ProviderId; ask: boolean }
  write(change: { start?: ProviderId; ask?: boolean }): void
}

export interface AgentsDeps {
  records: AgentRecords
  brains: AgentBrainStore
  live: LiveAgents
  spaces: AgentSpaces
  sessions: SpaceSessionsDeps
  logins: Pick<Logins, 'catalog' | 'assignAgent'>
  /** The subscriptions agents run on (Settings › Subscriptions & APIs). */
  subscriptions: Pick<SubscriptionStore, 'list' | 'get'>
  /** A login's folders by its id (paths.ts loginById). */
  loginFolders: (loginId: string) => FolderSet
  /** The agent's id from its name (core slugifyIdentityName, as the first-run setup makes it). */
  slugify: (name: string) => string
  /** What an agent without a runtime of its own starts with and whether it asks. */
  cockpitWide: CockpitWideChoices
}

/** What Settings › Agents shows of an agent's runtime. */
export interface AgentDetails {
  ownRuntime: boolean
  /** The login its record names; null without a v2 record. */
  login: string | null
  chrome: boolean | null
  skills: 'all' | string[] | null
  /** Per agent CLI its record names: signed in in its folders; null without a readable record. */
  signedIn: Partial<Record<ProviderId, boolean>> | null
  /** The endpoint Qwen Code runs with on its login; null when it has none or no Qwen Code folder. */
  qwenEndpoint: ModelEndpoint | null
  /** Per agent CLI what it runs on (a subscription's id, 'own', null); null without a v2 record. */
  use: AgentUse | null
  /** The agent CLI its new sessions start with; null without a v2 record. */
  start: ProviderId | null
  /** Ask before risky actions; null without a v2 record. */
  ask: boolean | null
  /** Its Codex network in the sandbox and reasoning effort; null without a v2 record. */
  codex: CodexChoices | null
  /** Per agent CLI whether a session can start on what it names now; null without a v2 record. */
  ready: Partial<Record<ProviderId, boolean>> | null
  /** Per agent CLI the sign-in in its own folder (Claude Code, Codex); null without a readable record. */
  accounts: Partial<Record<ProviderId, LoginAccount | null>> | null
  /** Why its sessions can't start now; null when they can. */
  problem: string | null
}

/** What Settings › Agents changes of what an agent runs on: per CLI, the CLI it starts with, whether it asks. */
export interface AgentChoices {
  use?: unknown
  start?: unknown
  ask?: unknown
  /** A part or all of its Codex settings. */
  codex?: unknown
}

export interface Agents {
  details(agentId: string): Promise<AgentDetails>
  createAgent(input: { name: unknown; login?: unknown; skills?: 'all' | string[] }): Promise<{ id: string; name: string }>
  setAgentLogin(agentId: string, loginId: string): Promise<SessionLogin>
  setAgentChoices(agentId: string, choices: AgentChoices): Promise<void>
  setAgentSwitches(agentId: string, switches: { chrome?: unknown; skills?: unknown }): Promise<void>
  moveSpaceToAgent(spaceId: string, agentId: string): Promise<void>
}

const AGENT_NAME_MAX = 60

const isSkills = (value: unknown): value is 'all' | string[] =>
  value === 'all' || (Array.isArray(value) && value.every((v) => typeof v === 'string' && v.length > 0))

const ownDirs = (record: AgentRecord): Partial<Record<ProviderId, string>> =>
  Object.fromEntries(Object.entries(record.harnesses).map(([id, h]) => [id, h.configDir]))

/** The v2 record of an agent the home has, or why it has none. */
function v2Record(deps: Pick<AgentsDeps, 'records' | 'brains'>, agentId: string): AgentRecordV2 {
  const agent = deps.brains.list().find((a) => a.id === agentId)
  if (!agent) throw new AgentError('NO_SUCH_AGENT', 'No such agent')
  if (!agent.ownRuntime) throw new AgentError('NO_OWN_RUNTIME', 'This agent has no runtime of its own yet.')
  let record: AgentRecord
  try {
    record = deps.records.read(agentId)
  } catch (err) {
    throw new AgentError('RUNTIME_PROBLEM', (err as Error).message)
  }
  if (record.version !== 2) throw new AgentError('RECORD_V1', "This agent's record is from before version 2; the migration brings it up first.")
  return record
}

/** The agents as the logins see them (application/logins.ts LoginAgents): the login each v2 record names. */
export function recordLogins(deps: Pick<AgentsDeps, 'records' | 'brains' | 'live'>): LoginAgents {
  return {
    async list() {
      return deps.brains.list().map((agent) => {
        let login: string | null = null
        if (agent.ownRuntime) {
          try {
            const record = deps.records.read(agent.id)
            login = record.version === 2 ? record.login : null
          } catch { /* the runtime reports its own problem */ }
        }
        return { id: agent.id, name: agent.name, login }
      })
    },
    async assign(agentId, login) {
      const record = v2Record(deps, agentId)
      deps.records.write({ ...record, login: login.id })
      await deps.live.reopen(agentId)
    },
    async accounts(agentId) {
      try {
        return await deps.live.accounts(deps.records.read(agentId))
      } catch {
        // No readable record: the runtime reports its own problem.
        return {}
      }
    },
  }
}

/** The agents as the subscriptions see them (application/subscriptions.ts SubscriptionAgents): what each v2 record names. */
export function recordSubscriptionAgents(deps: Pick<AgentsDeps, 'records' | 'brains' | 'live'>): SubscriptionAgents {
  return {
    async list() {
      return deps.brains.list().map((agent) => {
        if (agent.ownRuntime) {
          try {
            const record = deps.records.read(agent.id)
            if (record.version === 2) return { id: agent.id, name: agent.name, use: record.use, start: record.start }
          } catch { /* the runtime reports its own problem */ }
        }
        return { id: agent.id, name: agent.name, use: null, start: null }
      })
    },
    async accounts(agentId) {
      try {
        return await deps.live.accounts(deps.records.read(agentId))
      } catch {
        return {}
      }
    },
  }
}

export function createAgents(deps: AgentsDeps): Agents {
  const agentOf = (agentId: string) => deps.brains.list().find((a) => a.id === agentId)

  /** Where the agent keeps a session of `space` before the move: its own folders, else the login the session ran on. */
  const keptBy = (agentId: string | null) => {
    if (agentId && agentOf(agentId)?.ownRuntime) {
      const home: SessionHome = { configDirs: ownDirs(readRecord(agentId)), loginId: null }
      return () => home
    }
    return (session: SpaceSession): SessionHome => {
      const loginId = startedOn(session.loginId)
      return { configDirs: deps.loginFolders(loginId).configDirs, loginId }
    }
  }
  /** Where the agent will keep the space's sessions: its own folders, else the login the space runs on. */
  const keepsFor = (agentId: string, space: AgentSpace): SessionHome =>
    agentOf(agentId)?.ownRuntime
      ? { configDirs: ownDirs(readRecord(agentId)), loginId: null }
      : { configDirs: deps.loginFolders(space.loginId).configDirs, loginId: space.loginId }

  const readRecord = (agentId: string): AgentRecord => {
    try {
      return deps.records.read(agentId)
    } catch (err) {
      throw new AgentError('RUNTIME_PROBLEM', `Agent "${agentId}": ${(err as Error).message}`)
    }
  }

  /** The endpoint of the API a record names for Qwen Code, without its key. */
  const apiEndpoint = (id: string | null): ModelEndpoint | null => (id && id !== OWN ? deps.subscriptions.get(id)?.endpoint ?? null : null)

  /** Per CLI the record names: whether a session can start on it now. */
  const readyOf = (record: AgentRecordV2, signedIn: Partial<Record<ProviderId, boolean>>): Partial<Record<ProviderId, boolean>> =>
    Object.fromEntries(PROVIDER_IDS.filter((id) => record.harnesses[id]).map((id) => {
      const value = record.use[id]
      const ready = value === null ? false : value === OWN ? signedIn[id] === true : deps.subscriptions.get(value)?.cli === id
      return [id, ready]
    }))

  /** The agents' choices now, for the usual ones of a new agent. */
  const choicesNow = () => deps.brains.list().flatMap((a) => {
    if (!a.ownRuntime) return []
    try {
      const record = deps.records.read(a.id)
      return record.version === 2 ? [{ use: record.use, start: record.start }] : []
    } catch {
      return []
    }
  })

  return {
    async details(agentId) {
      const agent = agentOf(agentId)
      if (!agent) throw new AgentError('NO_SUCH_AGENT', 'No such agent')
      const none = { use: null, start: null, ask: null, codex: null, ready: null, accounts: null }
      if (!agent.ownRuntime) return { ownRuntime: false, login: null, chrome: null, skills: null, signedIn: null, qwenEndpoint: null, ...none, ...deps.cockpitWide.read(), problem: null }
      let record: AgentRecord
      try {
        record = deps.records.read(agentId)
      } catch (err) {
        return { ownRuntime: true, login: null, chrome: null, skills: null, signedIn: null, qwenEndpoint: null, ...none, problem: (err as Error).message }
      }
      const [signedIn, accounts] = await Promise.all([deps.live.signedIn(record), deps.live.accounts(record)])
      const v2 = record.version === 2 ? record : null
      return {
        ownRuntime: true,
        login: record.login,
        chrome: record.chrome,
        skills: record.skills,
        signedIn,
        qwenEndpoint: v2 ? apiEndpoint(v2.use.qwen) : deps.live.qwenEndpoint(record),
        use: v2?.use ?? null,
        start: v2?.start ?? null,
        ask: v2?.ask ?? null,
        codex: v2?.codex ?? null,
        ready: v2 ? readyOf(v2, signedIn) : null,
        accounts,
        problem: null,
      }
    },

    async createAgent(input) {
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (!name || name.length > AGENT_NAME_MAX) throw new AgentError('INVALID_NAME', `An agent's name has 1–${AGENT_NAME_MAX} characters.`)
      const id = deps.slugify(name)
      if (!id || !AGENT_ID.test(id)) throw new AgentError('INVALID_NAME', 'An agent\'s name needs at least one Latin letter or digit.')
      if ((await deps.brains.taken()).includes(id) || deps.records.exists(id)) throw new AgentError('AGENT_EXISTS', `There is already an agent or a person named "${id}".`)
      // The login stays internal (the migration's undo reads it): the one named, else the default.
      const { logins, defaultId } = await deps.logins.catalog()
      const login = input.login === undefined || input.login === null ? defaultId : input.login
      if (typeof login !== 'string' || !logins.some((l) => l.id === login)) throw new AgentError('NO_SUCH_LOGIN', 'There is no such login.')
      // It runs on the usual subscriptions and starts with the usual CLI, asking before risky actions.
      const usual = usualChoices(deps.subscriptions.list(), choicesNow())
      const record = newAgentRecord({ agentId: id, login, folder: deps.records.folderOf(id), skills: input.skills ?? 'all', use: usual.use, start: usual.start, ask: true })
      try {
        deps.records.create(record)
      } catch (err) {
        deps.records.remove(id)
        throw err
      }
      let brain: { brainId: string; token: string }
      try {
        brain = await deps.brains.provision({ id, name })
      } catch (err) {
        deps.records.remove(id)
        throw err
      }
      try {
        deps.live.open(id, brain, record)
      } catch (err) {
        await deps.brains.forget(id)
        deps.records.remove(id)
        throw err
      }
      return { id, name }
    },

    async setAgentLogin(agentId, loginId) {
      return deps.logins.assignAgent(agentId, loginId)
    },

    async setAgentChoices(agentId, choices) {
      const { use, start, ask, codex } = choices
      if (use === undefined && start === undefined && ask === undefined && codex === undefined) throw new AgentError('INVALID_INPUT', 'Give use, start, ask, codex or more.')
      if (start !== undefined && !(PROVIDER_IDS as readonly unknown[]).includes(start)) throw new AgentError('INVALID_INPUT', `start must be one of ${PROVIDER_IDS.join(', ')}.`)
      if (ask !== undefined && typeof ask !== 'boolean') throw new AgentError('INVALID_INPUT', 'ask must be true or false.')
      const agent = agentOf(agentId)
      if (agent && !agent.ownRuntime && use === undefined && codex === undefined) {
        // An agent without a runtime of its own runs on the cockpit-wide choices: changing them changes them for every such agent.
        deps.cockpitWide.write({ ...(start !== undefined ? { start: start as ProviderId } : {}), ...(ask !== undefined ? { ask: ask as boolean } : {}) })
        return
      }
      if (use !== undefined && (!use || typeof use !== 'object' || Array.isArray(use))) throw new AgentError('INVALID_INPUT', 'use must name what each agent CLI runs on.')
      const record = v2Record(deps, agentId)
      const nextCodex = codex === undefined ? { codex: record.codex } : parseCodexChoices(codex, record.codex)
      if ('problem' in nextCodex) throw new AgentError('INVALID_INPUT', `${nextCodex.problem}.`)
      const next: AgentUse = { ...record.use }
      for (const [cli, value] of Object.entries((use ?? {}) as Record<string, unknown>)) {
        if (!(PROVIDER_IDS as readonly string[]).includes(cli)) throw new AgentError('INVALID_INPUT', `There is no agent CLI "${cli}".`)
        const id = cli as ProviderId
        if (!isUseValue(id, value)) {
          throw new AgentError('INVALID_INPUT', `${value === OWN && !KINDS[id].includes('own') ? 'This agent CLI has no sign-in of its own' : 'That is no subscription'}.`)
        }
        if (typeof value === 'string' && value !== OWN && deps.subscriptions.get(value)?.cli !== id) throw new AgentError('NO_SUCH_SUBSCRIPTION', 'There is no such subscription.')
        next[id] = value
      }
      deps.records.write({ ...record, use: next, codex: nextCodex.codex, ...(start !== undefined ? { start: start as ProviderId } : {}), ...(ask !== undefined ? { ask: ask as boolean } : {}) })
      await deps.live.reopen(agentId)
    },

    async setAgentSwitches(agentId, switches) {
      const { chrome, skills } = switches
      if (chrome === undefined && skills === undefined) throw new AgentError('INVALID_INPUT', 'Give chrome, skills or both.')
      if (chrome !== undefined && typeof chrome !== 'boolean') throw new AgentError('INVALID_INPUT', 'chrome must be true or false.')
      if (skills !== undefined && !isSkills(skills)) throw new AgentError('INVALID_INPUT', 'skills must be "all" or a list of names.')
      const record = v2Record(deps, agentId)
      deps.records.write({ ...record, ...(chrome !== undefined ? { chrome } : {}), ...(skills !== undefined ? { skills } : {}) })
      await deps.live.reopen(agentId)
    },

    async moveSpaceToAgent(spaceId, agentId) {
      const space = deps.spaces.get(spaceId)
      if (!space) throw new AgentError('NO_SUCH_SPACE', 'No such brain space')
      if (!agentOf(agentId)) throw new AgentError('NO_SUCH_AGENT', 'No such agent')
      if (space.agent === agentId) return
      if (deps.spaces.running(spaceId)) throw new AgentError('SESSIONS_RUNNING', 'Sessions are running in this space. Stop them first.')
      const homes = deps.spaces.accountHomes?.(spaceId, agentId)
      const from = homes ? () => homes.from : keptBy(space.agent)
      const to = homes?.to ?? keepsFor(agentId, space)
      // Where each session was, for the way back: the move rewrites the login the ledger names.
      const before = new Map(deps.sessions.sessions(space.ledgerKey).map((s) => [s.sessionId, from(s)]))
      const was = (session: SpaceSession) => before.get(session.sessionId) ?? from(session)
      moveSpaceSessions(deps.sessions, space, was, () => to)
      try {
        await deps.spaces.bind(spaceId, agentId)
      } catch (err) {
        moveSpaceSessions(deps.sessions, space, () => to, was)
        throw err
      }
    },
  }
}
