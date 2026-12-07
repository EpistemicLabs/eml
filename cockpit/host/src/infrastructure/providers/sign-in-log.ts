import type { LoginTarget } from '../../domain/agent-provider.js'
import { redactSecrets } from '../../diagnostics/redact.js'

/**
 * One line in the host's log per sign-in event, so a sign-in that went wrong can be followed afterwards: the
 * attempt's short id, whose sign-in it is, how it ended and after how long. Never the page's link, a pasted code or a
 * token; a failure's reason goes without links and through redactSecrets first.
 */

export type SignInOutcome = 'started' | 'done' | 'failed' | 'cancelled' | 'expired' | 'replaced' | 'no-link'

export type SignInLog = (line: string) => void

export const defaultSignInLog: SignInLog = (line) => { process.stderr.write(`${line}\n`) }

/** Whose sign-in it is, for the log: the agent's own runtime, else the login. */
export const signInTargetName = (target: LoginTarget): string => target.runtime?.id ?? target.login.id

export function signInLine(id: string, target: string, outcome: SignInOutcome, startedAt: number, reason?: string | null): string {
  const after = outcome === 'started' ? '' : ` after ${Math.round((Date.now() - startedAt) / 1000)}s`
  // A link a CLI repeats in its error carries the sign-in's state: it never reaches the log.
  const why = outcome === 'failed' && reason ? `: ${redactSecrets(reason.replace(/\bhttps?:\/\/\S+/g, '<link>'))}` : ''
  return `[sign-in] ${id.slice(0, 8)} ${target} ${outcome}${after}${why}`
}
