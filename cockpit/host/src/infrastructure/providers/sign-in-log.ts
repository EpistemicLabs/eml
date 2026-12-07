import { createHash } from 'node:crypto'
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

/**
 * Whose sign-in it is, for the log: `agent:<id>` for an agent's own runtime, else `login:<hash>`. A login's id is made
 * from the name the user gave it, which may be a person's: only the first 8 hex of its SHA-256 go into the log, enough
 * to follow one login's lines.
 */
export const signInTargetName = (target: LoginTarget): string =>
  target.runtime ? `agent:${target.runtime.id}` : `login:${createHash('sha256').update(target.login.id).digest('hex').slice(0, 8)}`

/** The error of an attempt that its expiry ended after `ttlMs`, the sign-in's own limit. */
export const expiredText = (ttlMs: number): string => `This sign-in was open for more than ${Math.round(ttlMs / 60_000)} minutes.`

export function signInLine(id: string, target: string, outcome: SignInOutcome, startedAt: number, reason?: string | null): string {
  const after = outcome === 'started' ? '' : ` after ${Math.round((Date.now() - startedAt) / 1000)}s`
  // A link a CLI repeats in its error carries the sign-in's state: it never reaches the log.
  const why = outcome === 'failed' && reason ? `: ${redactSecrets(reason.replace(/\bhttps?:\/\/\S+/g, '<link>'))}` : ''
  return `[sign-in] ${id.slice(0, 8)} ${target} ${outcome}${after}${why}`
}
