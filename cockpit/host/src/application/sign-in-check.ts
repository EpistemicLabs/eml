import { signInStateOf, type AgentProvider } from '../domain/agent-provider.js'
import type { FolderSet } from '../domain/folder-set.js'

/**
 * Whether a browser subscription is signed in on this computer (GET /api/providers/:cli/sign-in?subscription=), as
 * the page reads it: signed in or not when the CLI said so, null when it could not say (a status read that landed
 * while Claude Code rewrote its files, a timeout, the CLI updating), so the page never asks for a sign-in the CLI did
 * not say is missing.
 */
export interface SubscriptionSignInCheck {
  signedIn: boolean | null
  /** Who is signed in there, when signed in and the CLI names them. */
  account: string | null
  /** Who the subscription names; a sign-in to another account is shown, never blocked. */
  expected: string | null
}

/**
 * The check of a subscription's folder for this provider's CLI. A subscription without a folder for it is not signed
 * in, and the CLI is not asked; the account is read only once the CLI said signed in.
 */
export async function subscriptionSignInCheck(
  provider: Pick<AgentProvider, 'id' | 'auth'>,
  folders: FolderSet | null,
  expected: string | null,
): Promise<SubscriptionSignInCheck> {
  if (!folders?.configDirs[provider.id]) return { signedIn: false, account: null, expected }
  const signedIn = await signInStateOf(provider.auth, folders)
  const account = signedIn === true ? (await provider.auth.account(folders).catch(() => null))?.email ?? null : null
  return { signedIn, account, expected }
}
