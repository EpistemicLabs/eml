import type { AgentProvider, ProviderId } from '../domain/agent-provider.js'
import { HOME_LOGIN_ID, accountsAgree, agentsOn, loginIdFor, removalProblem, spacesOn, spacesToPin, validLoginLabel, type LoginAccount, type LoginAgent, type LoginSpace, type RemovalProblemCode, type SessionLogin } from '../domain/login.js'

export type { LoginAgent, LoginSpace } from '../domain/login.js'

/**
 * Settings › Models › Logins (domain/login.ts): the logins of the home, which agent
 * (and which space of an agent without a runtime of its own) runs on which, and each login's sign-ins. The rules are the domain's; this
 * keeps the book, the folders and the spaces in step with them.
 */

export interface LoginRecord {
  id: string
  label: string
}

/** The logins as the home keeps them: the home login's name, the ones the user added, the default. */
export interface LoginBook {
  homeLabel: string
  added: LoginRecord[]
  defaultId: string
}

export interface LoginRepository {
  read(): Promise<LoginBook>
  /** Changes the book in one write; a throw in `change` leaves it as it was. */
  update(change: (book: LoginBook) => LoginBook): Promise<LoginBook>
}

/** A login's config folders on disk. */
export interface LoginFolders {
  configDirs(id: string): Record<ProviderId, string>
  /** Makes the folders of a login the user adds, owner-only. */
  create(id: string): void
  /** Deletes them, with every sign-in and conversation in them. */
  remove(id: string): void
}

export interface LoginSpaces {
  list(): Promise<LoginSpace[]>
  /** Stores the login a space names and gives it to the space: its next sessions run on it, running ones keep theirs. */
  assign(spaceId: string, login: SessionLogin): Promise<void>
  /** A login got a new name: the spaces on it show it. */
  relabel(login: SessionLogin): void
}

/** The agents as the logins see them: an agent's record names its login (application/agents.ts recordLogins). */
export interface LoginAgents {
  list(): Promise<LoginAgent[]>
  /** Stores the login an agent's record names: its next sessions run on that subscription, running ones keep theirs. */
  assign(agentId: string, login: SessionLogin): Promise<void>
  /** Per agent CLI its record names, the account signed in in its own folder; null where none is. */
  accounts(agentId: string): Promise<Partial<Record<ProviderId, LoginAccount | null>>>
}

export type LoginErrorCode = 'INVALID_LABEL' | 'NO_SUCH_LOGIN' | 'NO_SUCH_SPACE' | 'NO_SUCH_AGENT' | 'OWN_RUNTIME' | 'NO_OWN_RUNTIME' | RemovalProblemCode

export class LoginError extends Error {
  constructor(readonly code: LoginErrorCode, message: string) {
    super(message)
  }
}

export interface LoginView {
  id: string
  label: string
  home: boolean
  default: boolean
  /** Ids of the spaces that run on it (those whose agent has no runtime of its own). */
  spaces: string[]
  /** Ids of the agents whose record names it. */
  agents: string[]
  /** Why it can't be removed now (domain/login.ts removalProblem), for the UI to show; null when it can. */
  removalProblem: string | null
  providers: Partial<Record<ProviderId, LoginProviderView>>
}

/** A login's sign-in for one agent CLI. */
export interface LoginProviderView {
  /** Signed in in the login's own folder (a space whose agent has not moved to its own runtime yet). */
  signedIn: boolean
  account: LoginAccount | null
  /** What the agents on it report from their own folders, those signed in. */
  agents: Array<{ id: string; account: LoginAccount }>
  /** All of these (its own account and its agents') are one account (domain/login.ts accountsAgree). */
  accountsAgree: boolean
}

export interface Logins {
  /** Every login with its folders, the home login first, and the default's id. */
  catalog(): Promise<{ logins: SessionLogin[]; defaultId: string }>
  list(): Promise<{ logins: LoginView[]; defaultId: string }>
  create(label: unknown): Promise<LoginView>
  rename(id: string, label: unknown): Promise<LoginView>
  setDefault(id: string): Promise<LoginView>
  remove(id: string): Promise<void>
  assignSpace(spaceId: string, loginId: string): Promise<SessionLogin>
  /** The login an agent with a runtime of its own runs on: its sign-in is in the agent's folders, the login names the subscription. */
  assignAgent(agentId: string, loginId: string): Promise<SessionLogin>
}

export interface LoginsDeps {
  repository: LoginRepository
  folders: LoginFolders
  spaces: LoginSpaces
  agents: LoginAgents
  providers: () => AgentProvider[]
}

const recordsOf = (book: LoginBook): LoginRecord[] => [{ id: HOME_LOGIN_ID, label: book.homeLabel }, ...book.added]

export function createLogins(deps: LoginsDeps): Logins {
  const sessionLogin = (record: LoginRecord): SessionLogin => ({ id: record.id, label: record.label, configDirs: deps.folders.configDirs(record.id) })

  const find = (book: LoginBook, id: string): LoginRecord => {
    const record = recordsOf(book).find((r) => r.id === id)
    if (!record) throw new LoginError('NO_SUCH_LOGIN', 'There is no such login.')
    return record
  }

  const label = (raw: unknown, book: LoginBook, self: string | null): string => {
    const valid = validLoginLabel(raw, recordsOf(book).filter((r) => r.id !== self).map((r) => r.label))
    if ('error' in valid) throw new LoginError('INVALID_LABEL', valid.error)
    return valid.label
  }

  const view = async (record: LoginRecord, book: LoginBook, spaces: LoginSpace[], agents: LoginAgent[]): Promise<LoginView> => {
    const login = sessionLogin(record)
    const on = spacesOn(record.id, book.defaultId, spaces)
    const agentsOnIt = agentsOn(record.id, agents)
    const none: Partial<Record<ProviderId, LoginAccount | null>> = {}
    const agentAccounts = await Promise.all(agentsOnIt.map(async (a) => ({ id: a.id, accounts: await deps.agents.accounts(a.id).catch(() => none) })))
    const providers = await Promise.all(deps.providers().map(async (provider) => {
      const [signedIn, account] = await Promise.all([
        provider.auth.signedIn(login).catch(() => false),
        provider.auth.account(login).catch(() => null),
      ])
      const own = signedIn ? account : null
      const agents = agentAccounts.flatMap((a) => {
        const reported = a.accounts[provider.id]
        return reported ? [{ id: a.id, account: reported }] : []
      })
      const view: LoginProviderView = { signedIn, account: own, agents, accountsAgree: accountsAgree([...(own ? [own] : []), ...agents.map((a) => a.account)]) }
      return [provider.id, view] as const
    }))
    return {
      id: record.id,
      label: record.label,
      home: record.id === HOME_LOGIN_ID,
      default: record.id === book.defaultId,
      spaces: on.map((s) => s.id),
      agents: agentsOnIt.map((a) => a.id),
      removalProblem: removalProblem(record.id, book.defaultId, on.map((s) => s.name), agentsOnIt.map((a) => a.name))?.message ?? null,
      providers: Object.fromEntries(providers),
    }
  }

  const viewOf = async (id: string): Promise<LoginView> => {
    const book = await deps.repository.read()
    return view(find(book, id), book, await deps.spaces.list(), await deps.agents.list())
  }

  return {
    async catalog() {
      const book = await deps.repository.read()
      return { logins: recordsOf(book).map(sessionLogin), defaultId: book.defaultId }
    },

    async list() {
      const book = await deps.repository.read()
      const [spaces, agents] = await Promise.all([deps.spaces.list(), deps.agents.list()])
      return { logins: await Promise.all(recordsOf(book).map((r) => view(r, book, spaces, agents))), defaultId: book.defaultId }
    },

    async create(raw) {
      const before = await deps.repository.read()
      const name = label(raw, before, null)
      const record = { id: loginIdFor(name, recordsOf(before).map((r) => r.id)), label: name }
      // Folders and the isolated config first: a login in the book is one its sessions can start on.
      deps.folders.create(record.id)
      try {
        for (const provider of deps.providers()) provider.prepareFolderSet(sessionLogin(record))
        await deps.repository.update((book) => {
          // Checked again in the write: another login may have taken the name or the id meanwhile.
          if (recordsOf(book).some((r) => r.id === record.id)) throw new LoginError('INVALID_LABEL', `There is already a login named "${record.label}".`)
          return { ...book, added: [...book.added, { id: record.id, label: label(raw, book, null) }] }
        })
      } catch (err) {
        // Folders a login that took the id meanwhile holds stay.
        const now = await deps.repository.read().catch(() => null)
        if (now && !recordsOf(now).some((r) => r.id === record.id)) deps.folders.remove(record.id)
        throw err
      }
      return viewOf(record.id)
    },

    async rename(id, raw) {
      await deps.repository.update((book) => {
        find(book, id)
        const named = label(raw, book, id)
        return id === HOME_LOGIN_ID
          ? { ...book, homeLabel: named }
          : { ...book, added: book.added.map((r) => (r.id === id ? { ...r, label: named } : r)) }
      })
      const changed = await viewOf(id)
      deps.spaces.relabel(sessionLogin(changed))
      return changed
    },

    async setDefault(id) {
      const book = await deps.repository.read()
      find(book, id)
      if (book.defaultId !== id) {
        const before = sessionLogin(find(book, book.defaultId))
        for (const space of spacesToPin(book.defaultId, id, await deps.spaces.list())) await deps.spaces.assign(space.id, before)
        await deps.repository.update((current) => ({ ...current, defaultId: id }))
      }
      return viewOf(id)
    },

    async remove(id) {
      const book = await deps.repository.read()
      const record = find(book, id)
      const using = spacesOn(id, book.defaultId, await deps.spaces.list())
      const agents = agentsOn(id, await deps.agents.list())
      const problem = removalProblem(id, book.defaultId, using.map((s) => s.name), agents.map((a) => a.name))
      if (problem) throw new LoginError(problem.code, problem.message)
      await deps.repository.update((current) => ({ ...current, added: current.added.filter((r) => r.id !== id) }))
      deps.folders.remove(id)
      for (const provider of deps.providers()) provider.auth.invalidate(sessionLogin(record))
    },

    async assignSpace(spaceId, loginId) {
      const space = (await deps.spaces.list()).find((s) => s.id === spaceId)
      if (!space) throw new LoginError('NO_SUCH_SPACE', 'No such brain space')
      if (space.ownRuntime) throw new LoginError('OWN_RUNTIME', "This space's agent runs with its own sign-ins; it takes no login.")
      const login = sessionLogin(find(await deps.repository.read(), loginId))
      await deps.spaces.assign(spaceId, login)
      return login
    },

    async assignAgent(agentId, loginId) {
      const agent = (await deps.agents.list()).find((a) => a.id === agentId)
      if (!agent) throw new LoginError('NO_SUCH_AGENT', 'No such agent')
      if (agent.login === null) throw new LoginError('NO_OWN_RUNTIME', "This agent has no runtime of its own yet; its spaces name the login they run on.")
      const login = sessionLogin(find(await deps.repository.read(), loginId))
      await deps.agents.assign(agentId, login)
      return login
    },
  }
}
