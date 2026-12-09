import type { ProviderId, SessionSpace } from './agent-provider.js'
import type { FolderSet } from './folder-set.js'

/**
 * A login: one subscription per agent CLI, kept once in the cockpit and picked
 * by any number of agents (decision cockpit-login-profiles; one subscription per
 * agent across all its spaces). An agent with a runtime of its own names its login
 * in its record and keeps that login's sign-in in its own folders; the login says
 * which subscription it is. A space whose agent has no runtime of its own yet
 * (until the migration gives it one) still names the login it runs on. It is a folder set
 * (domain/folder-set.ts), one config folder per agent CLI, each holding that CLI's own sign-in.
 * The home login uses the home's own config folders; it is the default until
 * the user makes another one the default, and it can't be removed.
 *
 * A space never falls back to another login: a CLI not signed in on the
 * space's login is not offered there, and a login that is gone stops the
 * space's sessions with a reason. An agent with a runtime of its own keeps
 * its own folders, whatever login its space names.
 *
 * Domain layer: types and rules, no I/O.
 */

/** The login with the home's original folders. */
export const HOME_LOGIN_ID = 'home'

/** Ids of logins the user adds; the home login's id is HOME_LOGIN_ID. */
export const LOGIN_ID = /^[a-z0-9][a-z0-9-]{0,62}$/

export const LOGIN_LABEL_MAX = 60

/** Whether a stored value can be a login's id; one that can't (a path, say) is never made into folders. */
export function isLoginId(value: unknown): value is string {
  return typeof value === 'string' && (value === HOME_LOGIN_ID || LOGIN_ID.test(value))
}

/** A login as sessions and providers see it. */
export interface SessionLogin extends FolderSet {
  id: string
  /** What the user recognises it by ("Work", "Private"); never a secret. */
  label: string
  /** The config folder per agent CLI; every login has one for each. */
  configDirs: Record<ProviderId, string>
}

/** Who a provider's sign-in in one login belongs to, for the account line; each part null when the CLI does not say. */
export interface LoginAccount {
  email: string | null
  /** The plan or account kind as the CLI names it ("max", "team", "chatgpt plus"); for an endpoint, its host. */
  plan: string | null
}

/**
 * Whether an agent CLI is offered, and may start, in a space: only when it is signed in on the space's login, so
 * a space never falls back to another login's sign-in. An agent's own runtime keeps its sign-ins apart from the
 * logins, so it is always offered there.
 */
export function offeredOn(space: Pick<SessionSpace, 'runtime'>, signedInOnLogin: boolean): boolean {
  return Boolean(space.runtime) || signedInOnLogin
}

/** A label the user typed, trimmed; an error message when it can't be one. */
export function validLoginLabel(raw: unknown, taken: string[]): { label: string } | { error: string } {
  const label = typeof raw === 'string' ? raw.trim() : ''
  if (!label) return { error: 'A login needs a name.' }
  if (label.length > LOGIN_LABEL_MAX) return { error: `A login's name has at most ${LOGIN_LABEL_MAX} characters.` }
  const same = taken.find((t) => t.toLowerCase() === label.toLowerCase())
  if (same !== undefined) return { error: `There is already a login named "${same}".` }
  return { label }
}

/** An id for a new login from its label: lower-case words, unique among the ids given. */
export function loginIdFor(label: string, taken: string[]): string {
  const base = label.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'login'
  const stem = base === HOME_LOGIN_ID ? `${base}-2` : base
  if (!taken.includes(stem)) return stem
  for (let n = 2; ; n++) if (!taken.includes(`${stem}-${n}`)) return `${stem}-${n}`
}

/**
 * The login a space runs on: the one it names, else the default. A name that
 * matches no login is a problem, not a fallback: the space's sessions stop
 * until the user picks a login.
 */
export function resolveSpaceLogin(
  named: string | undefined,
  logins: SessionLogin[],
  defaultId: string,
): { login: SessionLogin } | { problem: string } {
  const id = named ?? defaultId
  const login = logins.find((l) => l.id === id)
  if (login) return { login }
  return { problem: `This space's login "${id}" is gone; pick one in Settings › Spaces.` }
}

/** A space as the logins see it. */
export interface LoginSpace {
  id: string
  name: string
  /** The login it names; null = the default. */
  named: string | null
  /** Its agent runs in a runtime of its own, which keeps its own folders. */
  ownRuntime: boolean
}

/**
 * The spaces that run on a login: those naming it, and those naming none while it is the default. A space whose
 * agent has a runtime of its own runs on its agent's login (agentsOn), whatever it names.
 */
export function spacesOn<S extends Pick<LoginSpace, 'named' | 'ownRuntime'>>(id: string, defaultId: string, spaces: S[]): S[] {
  return spaces.filter((s) => !s.ownRuntime && (s.named === id || (s.named === null && defaultId === id)))
}

/** An agent as the logins see it. */
export interface LoginAgent {
  id: string
  name: string
  /** The login its record names; null for an agent without a runtime of its own (its spaces name theirs). */
  login: string | null
}

/**
 * Whether the accounts reported for one login are one account: a login is one subscription, so the agents on it (and
 * its own sign-in) should all report the same. Told apart by email (case aside), an endpoint by its host; an account
 * that names neither contradicts none.
 */
export function accountsAgree(accounts: LoginAccount[]): boolean {
  const keys = new Set(accounts.map((a) => a.email?.toLowerCase() ?? a.plan).filter((key): key is string => !!key))
  return keys.size <= 1
}

/** The agents that run on a login: those whose record names it. */
export function agentsOn<A extends Pick<LoginAgent, 'login'>>(id: string, agents: A[]): A[] {
  return agents.filter((a) => a.login === id)
}

/**
 * The spaces to pin on the current default before another login becomes the default: those that name no login
 * and run on one. They keep the login they run on; a new default is for new spaces, never a switch of account
 * under a space's running work and its resumable chats.
 */
export function spacesToPin<S extends Pick<LoginSpace, 'named' | 'ownRuntime'>>(currentDefault: string, newDefault: string, spaces: S[]): S[] {
  if (currentDefault === newDefault) return []
  return spaces.filter((s) => s.named === null && !s.ownRuntime)
}

export type RemovalProblemCode = 'HOME_LOGIN' | 'LOGIN_IS_DEFAULT' | 'LOGIN_IN_USE'

/**
 * Why a login can't be removed, or null when it can; `usedBySpaces` are the names of the spaces on it, `usedByAgents`
 * the names of the agents on it.
 */
export function removalProblem(id: string, defaultId: string, usedBySpaces: string[], usedByAgents: string[] = []): { code: RemovalProblemCode; message: string } | null {
  if (id === HOME_LOGIN_ID) return { code: 'HOME_LOGIN', message: "The home login can't be removed." }
  if (id === defaultId) return { code: 'LOGIN_IS_DEFAULT', message: "The default login can't be removed; make another login the default first." }
  // The card names a login's agents beside it ("Used by …"): a reason that is only them does not name them again.
  if (usedBySpaces.length === 0 && usedByAgents.length > 0) return { code: 'LOGIN_IN_USE', message: 'To remove it, give its agents another login first.' }
  if (usedBySpaces.length > 0) {
    const users = [usedBySpaces.join(', '), ...(usedByAgents.length ? [`${usedByAgents.length === 1 ? 'agent' : 'agents'} ${usedByAgents.join(', ')}`] : [])]
    const what = usedByAgents.length ? 'those spaces and agents' : 'those spaces'
    return { code: 'LOGIN_IN_USE', message: `The login is used by ${users.join(' and ')}; give ${what} another login first.` }
  }
  return null
}

/** The login a session started on: the one its record names, else the home login (a record from before logins, or of an agent's own runtime). */
export function startedOn(loginId: string | null | undefined): string {
  return loginId ?? HOME_LOGIN_ID
}

/**
 * Whether a session that started on one login may resume in its space now:
 * only on the same login, so a space never runs on an account it no longer
 * names. Its earlier conversation stays readable in the old login's folder.
 */
export function resumeProblem(loginId: string | null, spaceLogin: string): string | null {
  if (startedOn(loginId) === spaceLogin) return null
  return 'This chat ran on another login than the one its space uses now; start a new chat to continue on this one.'
}
