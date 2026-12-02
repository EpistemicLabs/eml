import type { AgentProvider, ProviderId } from '../domain/agent-provider.js'
import { HOME_LOGIN_ID, loginIdFor, removalProblem, validLoginLabel, type LoginAccount, type SessionLogin } from '../domain/login.js'

/**
 * Settings › Logins (domain/login.ts): the logins of the home, which space
 * runs on which, and each login's sign-ins. The rules are the domain's; this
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

/** A space as the logins see it. */
export interface LoginSpace {
  id: string
  name: string
  /** The login it names; null = the default. */
  named: string | null
  /** Its agent runs in a runtime of its own (agent-runtime.ts), which keeps its own folders. */
  ownRuntime: boolean
}

export interface LoginSpaces {
  list(): Promise<LoginSpace[]>
  /** Stores the login a space names and gives it to the space: its next sessions run on it, running ones keep theirs. */
  assign(spaceId: string, login: SessionLogin): Promise<void>
  /** A login got a new name: the spaces on it show it. */
  relabel(login: SessionLogin): void
}

export type LoginErrorCode = 'INVALID_LABEL' | 'NO_SUCH_LOGIN' | 'NO_SUCH_SPACE' | 'OWN_RUNTIME' | 'HOME_LOGIN' | 'LOGIN_IS_DEFAULT' | 'LOGIN_IN_USE'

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
  /** Ids of the spaces that run on it. */
  spaces: string[]
  providers: Partial<Record<ProviderId, { signedIn: boolean; account: LoginAccount | null }>>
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
}

export interface LoginsDeps {
  repository: LoginRepository
  folders: LoginFolders
  spaces: LoginSpaces
  providers: () => AgentProvider[]
}

const recordsOf = (book: LoginBook): LoginRecord[] => [{ id: HOME_LOGIN_ID, label: book.homeLabel }, ...book.added]

/** The spaces that run on a login: those naming it, and those naming none while it is the default. */
function spacesOn(id: string, defaultId: string, spaces: LoginSpace[]): LoginSpace[] {
  return spaces.filter((s) => s.named === id || (s.named === null && !s.ownRuntime && defaultId === id))
}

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

  const view = async (record: LoginRecord, book: LoginBook, spaces: LoginSpace[]): Promise<LoginView> => {
    const login = sessionLogin(record)
    const providers = await Promise.all(deps.providers().map(async (provider) => {
      const [signedIn, account] = await Promise.all([
        provider.auth.signedIn(login).catch(() => false),
        provider.auth.account(login).catch(() => null),
      ])
      return [provider.id, { signedIn, account: signedIn ? account : null }] as const
    }))
    return {
      id: record.id,
      label: record.label,
      home: record.id === HOME_LOGIN_ID,
      default: record.id === book.defaultId,
      spaces: spacesOn(record.id, book.defaultId, spaces).map((s) => s.id),
      providers: Object.fromEntries(providers),
    }
  }

  const viewOf = async (id: string): Promise<LoginView> => {
    const book = await deps.repository.read()
    return view(find(book, id), book, await deps.spaces.list())
  }

  return {
    async catalog() {
      const book = await deps.repository.read()
      return { logins: recordsOf(book).map(sessionLogin), defaultId: book.defaultId }
    },

    async list() {
      const book = await deps.repository.read()
      const spaces = await deps.spaces.list()
      return { logins: await Promise.all(recordsOf(book).map((r) => view(r, book, spaces))), defaultId: book.defaultId }
    },

    async create(raw) {
      const before = await deps.repository.read()
      const name = label(raw, before, null)
      const record = { id: loginIdFor(name, recordsOf(before).map((r) => r.id)), label: name }
      // Folders and the isolated config first: a login in the book is one its sessions can start on.
      deps.folders.create(record.id)
      try {
        for (const provider of deps.providers()) provider.prepareLogin(sessionLogin(record))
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
        // A space that named no login keeps the one it runs on: a new default is for new spaces, never a
        // switch of account under a space's running work and its resumable chats.
        const before = sessionLogin(find(book, book.defaultId))
        for (const space of await deps.spaces.list()) {
          if (space.named === null && !space.ownRuntime) await deps.spaces.assign(space.id, before)
        }
        await deps.repository.update((current) => ({ ...current, defaultId: id }))
      }
      return viewOf(id)
    },

    async remove(id) {
      const book = await deps.repository.read()
      const record = find(book, id)
      const using = spacesOn(id, book.defaultId, await deps.spaces.list())
      const problem = removalProblem(id, book.defaultId, using.map((s) => s.name))
      if (problem) throw new LoginError(id === HOME_LOGIN_ID ? 'HOME_LOGIN' : id === book.defaultId ? 'LOGIN_IS_DEFAULT' : 'LOGIN_IN_USE', problem)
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
  }
}
