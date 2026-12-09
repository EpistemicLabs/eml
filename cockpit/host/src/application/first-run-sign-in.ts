import type { SignedInAccount } from '../domain/subscription.js'
import type { SpaceUse } from '../domain/space-use.js'
import { accountName } from '../domain/subscription.js'
import type { SubscriptionStore, Subscriptions } from './subscriptions.js'

/**
 * The first run's sign-in (onboarding.ts, the page's sign-in card): a fresh home's agent signs in to Claude Code for a
 * browser subscription of its own, in its account folder for it (agents/<id>/accounts/<sub>/claude-config), never in
 * its main folder. The main folder stays the one for a setup-token or an API, which are passed in at launch.
 *
 *   target   the agent and the subscription the card signs in for: a new browser subscription with its account folder,
 *            or the one an earlier try left that is not signed in yet (a reload, the card closed early).
 *   settle   once the agent is signed in for it: the subscription is named from the account, and the main space runs
 *            Claude Code on it (its `use`). Before that the main space selects nothing new, so a first run left halfway
 *            never points the main space at a subscription that is not signed in; the placeholder stays in Settings ›
 *            Subscriptions & APIs and the next try reuses it.
 *
 * A home whose main space can run Claude Code already (signed in in its folder, a setup-token, an API) is left as it
 * is: neither makes a subscription.
 */
export interface FirstRunSignIn {
  target(): Promise<{ agent: string; subscription: string } | { signedIn: true }>
  /** Whether the main space can run Claude Code now, after naming and selecting a subscription that was signed in. */
  settle(): Promise<boolean>
}

/** An agent's account folders for browser subscriptions (agent-runtime.ts agentSignInTarget). */
export interface FirstRunAccounts {
  /** Whether the agent has an account folder for this subscription. */
  has(agentId: string, subscriptionId: string): boolean
  /** Make the agent's account folder for this subscription and name it in its record. */
  open(agentId: string, subscriptionId: string): void
  /** The sign-in in that folder: null when there is none (or no folder); the account null when Claude Code says nothing. */
  signedIn(agentId: string, subscriptionId: string): Promise<{ account: SignedInAccount | null } | null>
}

/** The main space as the first run sees it. */
export interface FirstRunMain {
  agent(): string | null
  /** Whether a Claude Code session can talk to its model in the main space now (brain-space.ts signedInFor). */
  signedIn(): Promise<boolean>
  /** What it runs on per CLI now: its selection, else what its agent's record names that a space can select. */
  use(): SpaceUse
  /** Select per CLI what it runs on (application/space-use.ts: its chats move, the config's mainUse, its runtime opened on it). */
  setUse(use: SpaceUse): Promise<void>
}

export interface FirstRunSignInDeps {
  store: Pick<SubscriptionStore, 'list'>
  subscriptions: Pick<Subscriptions, 'addBrowserSignIn' | 'nameFromAccount'>
  accounts: FirstRunAccounts
  main: FirstRunMain
  /** Ids only, never an email. */
  log: (line: string) => void
}

export class FirstRunError extends Error {
  constructor(readonly code: 'NO_AGENT', message: string) {
    super(message)
  }
}

/** What the first run's subscription is called until the account names it. */
const PLACEHOLDER = accountName('claude', null).name

export function createFirstRunSignIn(deps: FirstRunSignInDeps): FirstRunSignIn {
  /** The subscriptions a try left for the agent to sign in for: browser ones, named as the first run names them, no account yet. */
  const placeholders = () => deps.store.list().filter((s) => s.cli === 'claude' && s.kind === 'signin' && s.who === null && s.name === PLACEHOLDER)

  const settleNow = async (): Promise<boolean> => {
    if (await deps.main.signedIn()) return true
    const agent = deps.main.agent()
    if (!agent) return false
    for (const sub of placeholders()) {
      if (!deps.accounts.has(agent, sub.id)) continue
      const signedIn = await deps.accounts.signedIn(agent, sub.id)
      if (!signedIn) continue
      await deps.subscriptions.nameFromAccount(sub.id, signedIn.account)
      await deps.main.setUse({ ...deps.main.use(), claude: sub.id })
      deps.log(`first run: agent ${agent} signed in for subscription ${sub.id}; the main space runs Claude Code on it`)
      return deps.main.signedIn()
    }
    return false
  }

  // The card, the sign-in's end and the onboarding's poll may ask at once: one at a time, so one sign-in is settled once.
  let running: Promise<boolean> = Promise.resolve(false)
  const settle = (): Promise<boolean> => {
    const next = running.catch(() => false).then(settleNow)
    running = next
    return next
  }

  return {
    settle,
    async target() {
      if (await settle()) return { signedIn: true }
      const agent = deps.main.agent()
      if (!agent) throw new FirstRunError('NO_AGENT', 'The main space has no agent to sign in.')
      const id = placeholders()[0]?.id ?? (await deps.subscriptions.addBrowserSignIn('claude', PLACEHOLDER)).id
      if (!deps.accounts.has(agent, id)) {
        deps.accounts.open(agent, id)
        deps.log(`first run: account folder of agent ${agent} for subscription ${id} made`)
      }
      return { agent, subscription: id }
    },
  }
}
