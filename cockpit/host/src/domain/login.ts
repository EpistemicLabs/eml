import type { ProviderId } from './agent-provider.js'

/**
 * A login: one subscription per agent CLI, kept once in the cockpit and picked
 * by any number of spaces (decision cockpit-login-profiles). It is a set of
 * config folders, one per agent CLI, each holding that CLI's own sign-in.
 * The home login keeps the folders a home had before logins existed, so
 * nothing moves; it is the default until the user makes another one the
 * default, and it can't be removed.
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
export interface SessionLogin {
  id: string
  /** What the user recognises it by ("Qualimero", "Private"); never a secret. */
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

/** Where a session's files of one CLI live: its agent's own runtime folder when it has one, else its login's. */
export function folderFor(
  owner: { login: SessionLogin; runtime?: { configDirs: Partial<Record<ProviderId, string>> } | null },
  provider: ProviderId,
): string | null {
  if (owner.runtime) return owner.runtime.configDirs[provider] ?? null
  return owner.login.configDirs[provider]
}

/**
 * Whether an agent CLI is offered, and may start, in a space: only when it is signed in on the space's login, so
 * a space never falls back to another login's sign-in. An agent's own runtime keeps its sign-ins apart from the
 * logins, so it is always offered there.
 */
export function offeredOn(space: { runtime?: unknown }, signedInOnLogin: boolean): boolean {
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

/** The spaces that run on a login: those naming it, and those naming none while it is the default. */
export function spacesOn<S extends Pick<LoginSpace, 'named' | 'ownRuntime'>>(id: string, defaultId: string, spaces: S[]): S[] {
  return spaces.filter((s) => s.named === id || (s.named === null && !s.ownRuntime && defaultId === id))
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

/** Why a login can't be removed, or null when it can; `usedBySpaces` are the names of the spaces on it. */
export function removalProblem(id: string, defaultId: string, usedBySpaces: string[]): { code: RemovalProblemCode; message: string } | null {
  if (id === HOME_LOGIN_ID) return { code: 'HOME_LOGIN', message: "The home login can't be removed." }
  if (id === defaultId) return { code: 'LOGIN_IS_DEFAULT', message: "The default login can't be removed; make another login the default first." }
  if (usedBySpaces.length > 0) return { code: 'LOGIN_IN_USE', message: `The login is used by ${usedBySpaces.join(', ')}; give those spaces another login first.` }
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
