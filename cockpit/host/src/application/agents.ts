import { AGENT_ID, newAgentRecord, type AgentRecord, type AgentRecordV2 } from '../domain/agent-runtime.js'
import type { ProviderId } from '../domain/agent-provider.js'
import type { FolderSet } from '../domain/folder-set.js'
import { startedOn, type LoginAccount, type SessionLogin } from '../domain/login.js'
import type { LoginAgents, Logins } from './logins.js'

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
  | 'NO_OWN_RUNTIME' | 'RECORD_V1' | 'RUNTIME_PROBLEM' | 'SESSIONS_RUNNING'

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

/**
 * The chats of a space move with it from one agent to another (and, in the migration, from a login into an agent's
 * own folders): each session the ledger keeps under the space has its CLI's transcript renamed from where `from`
 * keeps it to the same place where `to` does, and the ledger names the login that keeps it now. A file the target
 * has already is never overwritten and stays where it was (`kept`), as does a session whose CLI the target has no
 * folder for. Credentials are never touched: only the transcripts move.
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
    for (const file of deps.transcripts.find(session, fromDir)) {
      if (toDir && deps.transcripts.move(file, fromDir, toDir)) moved += 1
      else kept.push(file)
    }
    if (toDir && source.loginId !== target.loginId) deps.setLogin(session.sessionId, target.loginId)
  }
  return { moved, kept }
}

export interface AgentsDeps {
  records: AgentRecords
  brains: AgentBrainStore
  live: LiveAgents
  spaces: AgentSpaces
  sessions: SpaceSessionsDeps
  logins: Pick<Logins, 'catalog' | 'assignAgent'>
  /** A login's folders by its id (paths.ts loginById). */
  loginFolders: (loginId: string) => FolderSet
  /** The agent's id from its name (core slugifyIdentityName, as the first-run setup makes it). */
  slugify: (name: string) => string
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
  /** Why its sessions can't start now; null when they can. */
  problem: string | null
}

export interface Agents {
  details(agentId: string): Promise<AgentDetails>
  createAgent(input: { name: unknown; login: unknown; skills?: 'all' | string[] }): Promise<{ id: string; name: string }>
  setAgentLogin(agentId: string, loginId: string): Promise<SessionLogin>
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

  return {
    async details(agentId) {
      const agent = agentOf(agentId)
      if (!agent) throw new AgentError('NO_SUCH_AGENT', 'No such agent')
      if (!agent.ownRuntime) return { ownRuntime: false, login: null, chrome: null, skills: null, signedIn: null, qwenEndpoint: null, problem: null }
      let record: AgentRecord
      try {
        record = deps.records.read(agentId)
      } catch (err) {
        return { ownRuntime: true, login: null, chrome: null, skills: null, signedIn: null, qwenEndpoint: null, problem: (err as Error).message }
      }
      const known = record.version === 2 && (await deps.logins.catalog()).logins.some((l) => l.id === record.login)
      return {
        ownRuntime: true,
        login: record.login,
        chrome: record.chrome,
        skills: record.skills,
        signedIn: await deps.live.signedIn(record),
        qwenEndpoint: deps.live.qwenEndpoint(record),
        problem: record.version === 2 && !known ? `Its login "${record.login}" is gone; pick another one in Settings › Agents.` : null,
      }
    },

    async createAgent(input) {
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (!name || name.length > AGENT_NAME_MAX) throw new AgentError('INVALID_NAME', `An agent's name has 1–${AGENT_NAME_MAX} characters.`)
      const id = deps.slugify(name)
      if (!id || !AGENT_ID.test(id)) throw new AgentError('INVALID_NAME', 'An agent\'s name needs at least one Latin letter or digit.')
      if ((await deps.brains.taken()).includes(id) || deps.records.exists(id)) throw new AgentError('AGENT_EXISTS', `There is already an agent or a person named "${id}".`)
      const { logins } = await deps.logins.catalog()
      if (typeof input.login !== 'string' || !logins.some((l) => l.id === input.login)) throw new AgentError('NO_SUCH_LOGIN', 'There is no such login.')
      const record = newAgentRecord({ agentId: id, login: input.login, folder: deps.records.folderOf(id), skills: input.skills ?? 'all' })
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
      const from = keptBy(space.agent)
      const to = keepsFor(agentId, space)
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
