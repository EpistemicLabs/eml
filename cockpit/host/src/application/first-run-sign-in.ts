import type { SignedInAccount } from '../domain/subscription.js'
import type { SpaceUse } from '../domain/space-use.js'
import { accountName } from '../domain/subscription.js'
import type { SubscriptionStore, Subscriptions } from './subscriptions.js'

/**
 * The first run's sign-in (onboarding.ts, the page's sign-in card): a fresh home's agent signs in to Claude Code for a
 * browser subscription, in that subscription's folder (subscriptions/<sub>/claude-config), never in its main folder.
 *
 *   target   the agent and the subscription the card signs in for: a new browser subscription with its folder, or the
 *            one an earlier try left that is not signed in yet (a reload, the card closed early).
 *   settle   once the agent is signed in for it: the subscription is named from the account, and the main space runs
 *            Claude Code on it (its `use`), and Codex on a browser sign-in to sign in to unless it names one. Before that the main space selects nothing new, so a first run left halfway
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

/** The subscriptions' folders for Claude Code (agent-runtime.ts subscriptionSignInTarget). */
export interface FirstRunFolders {
  /** Whether the subscription's folder is there. */
  has(subscriptionId: string): boolean
  /** Make the subscription's folder. */
  open(subscriptionId: string): void
  /** The sign-in in that folder: null when there is none (or no folder); the account null when Claude Code says nothing. */
  signedIn(subscriptionId: string): Promise<{ account: SignedInAccount | null } | null>
}

/** The main space as the first run sees it. */
export interface FirstRunMain {
  agent(): string | null
  /** Whether a Claude Code session can talk to its model in the main space now (brain-space.ts signedInFor). */
  signedIn(): Promise<boolean>
  /** What it runs on per CLI now: its selection, else what its agent's record names that a space can select. */
  use(): SpaceUse
  /** Whether it has a selection of its own (a CLI it names none for is off by choice). */
  chosen(): boolean
  /** Select per CLI what it runs on (application/space-use.ts: its chats move, the config's mainUse, its runtime opened on it). */
  setUse(use: SpaceUse): Promise<void>
}

export interface FirstRunSignInDeps {
  store: Pick<SubscriptionStore, 'list'>
  subscriptions: Pick<Subscriptions, 'addBrowserSignIn' | 'nameFromAccount'>
  folders: FirstRunFolders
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
      if (!deps.folders.has(sub.id)) continue
      const signedIn = await deps.folders.signedIn(sub.id)
      if (!signedIn) continue
      await deps.subscriptions.nameFromAccount(sub.id, signedIn.account)
      // Codex has a sign-in of its own too: it runs on a subscription, one to sign in to when the home has none.
      // A main space that chose none for Codex keeps none.
      const use = deps.main.use()
      const codexName = accountName('codex', null).name
      const codex = use.codex !== null || deps.main.chosen() ? use.codex
        : deps.store.list().find((item) => item.cli === 'codex' && item.kind === 'signin' && item.who === null && item.name === codexName)?.id
          ?? (await deps.subscriptions.addBrowserSignIn('codex', codexName)).id
      await deps.main.setUse({ ...use, claude: sub.id, codex })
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
      if (!deps.folders.has(id)) {
        deps.folders.open(id)
        deps.log(`first run: folder of subscription ${id} made for agent ${agent}`)
      }
      return { agent, subscription: id }
    },
  }
}
