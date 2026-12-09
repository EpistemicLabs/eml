import { AccountApiError, fetchWithLogin, readAccountFile, writeAccountFile } from './account.js'
import { lockedAfter, type LoginCheck } from './domain/account-gate.js'

/**
 * The host's account gate (domain/account-gate.ts): whether this cockpit is
 * locked until someone signs in with an EML account. It asks the account
 * service (GET /v1/session) at start and every CHECK_INTERVAL_MS, and notes
 * each confirmation as verifiedAt in <home>/account. A cockpit run from source
 * is never locked.
 */

export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

export interface AccountGate {
  locked(): boolean
  /** Whether this cockpit needs an account login at all: an installed one does, one run from source never. */
  required(): boolean
  /** Asks the service about the login; resolves with whether the cockpit is locked now. */
  check(): Promise<boolean>
  /** A sign-in just confirmed a login. */
  signedIn(): void
  /** The login was ended here. */
  signedOut(): void
}

export function createAccountGate(opts: { managed: boolean, now?: () => number, log?: (line: string) => void }): AccountGate {
  const now = opts.now ?? Date.now
  const verifiedAt = () => {
    const at = readAccountFile()?.verifiedAt
    return at ? Date.parse(at) : null
  }
  // Until the first answer, the file decides: a confirmation inside the grace period holds.
  let locked = opts.managed && lockedAfter({ signedIn: readAccountFile() !== null, check: 'unreachable', verifiedAt: verifiedAt(), now: now() })

  async function ask(): Promise<LoginCheck> {
    try {
      const res = await fetchWithLogin('/v1/session')
      return res.status === 200 ? 'valid' : 'unreachable'
    } catch (err) {
      return err instanceof AccountApiError && err.code === 'NOT_SIGNED_IN' ? 'refused' : 'unreachable'
    }
  }

  return {
    locked: () => locked,
    required: () => opts.managed,
    async check() {
      if (!opts.managed) return false
      const file = readAccountFile()
      const check = file ? await ask() : 'refused'
      const at = now()
      if (check === 'valid' && file) writeAccountFile({ ...file, verifiedAt: new Date(at).toISOString() })
      const next = lockedAfter({ signedIn: file !== null, check, verifiedAt: verifiedAt(), now: at })
      if (next !== locked) opts.log?.(`account: ${next ? 'locked until an EML account signs in' : 'signed in, unlocked'} (${check})`)
      locked = next
      return locked
    },
    signedIn() { locked = false },
    signedOut() { locked = opts.managed },
  }
}
