/**
 * An installed cockpit runs only with an EML account login. The account
 * service confirms the login at start and every few hours; while it cannot be
 * reached, the last confirmation holds for OFFLINE_GRACE_MS. Locked, the host
 * answers only the account routes, so the page can show the sign-in, and starts
 * no session.
 */

export const OFFLINE_GRACE_MS = 30 * 24 * 60 * 60 * 1000

/** What the account service said about the login: confirmed, refused (401), or no answer that tells. */
export type LoginCheck = 'valid' | 'refused' | 'unreachable'

export function lockedAfter(input: { signedIn: boolean, check: LoginCheck, verifiedAt: number | null, now: number }): boolean {
  if (!input.signedIn || input.check === 'refused') return true
  if (input.check === 'valid') return false
  return input.verifiedAt === null || input.now - input.verifiedAt > OFFLINE_GRACE_MS
}

/**
 * Whether a request to `url` needs the login: every API route except the account's own and /api/about.
 * /api/about (the version, nothing of the user's) stays open: the page of the version before an update
 * waits on it for the new version, and reloads into the sign-in only once it sees it.
 */
export function accountRequired(url: string): boolean {
  return url.startsWith('/api/') && !/^\/api\/(account|about)(\/|\?|$)/.test(url)
}
