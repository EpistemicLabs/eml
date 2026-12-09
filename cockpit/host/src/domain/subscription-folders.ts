import * as path from 'node:path'
import type { ProviderId } from './agent-provider.js'

/**
 * One folder per subscription per agent CLI on this computer: signed in once and used by every agent and space that
 * runs on that subscription. The chats are not kept in it: each CLI's chat folders are links to one shared folder per
 * CLI, so a space that switches subscription finds its chats in the folder it runs in next.
 *
 *   <home>/subscriptions/<sub>/<cli>-config     the sign-in, the CLI's own state, the cockpit's files for that CLI
 *   <home>/chats/<cli>/…                        the chats of every subscription folder of that CLI
 *   <home>/chats/<cli>/conflicts/<sha>/…        a chat met twice whose copies went apart, kept aside
 *
 * Domain layer: paths and rules, no I/O (infrastructure/subscription-folders.ts does the files).
 */

/** <home>/subscriptions: the folder of every subscription's folders. */
export const subscriptionsDirOf = (home: string): string => path.join(home, 'subscriptions')

/** <home>/subscriptions/<sub>/<cli>-config */
export const subscriptionFolderOf = (home: string, subscription: string, cli: ProviderId): string =>
  path.join(subscriptionsDirOf(home), subscription, `${cli}-config`)

/** <home>/chats/<cli>: the shared chat folders of one CLI, laid out as in its config folder. */
export const chatsDirOf = (home: string, cli: ProviderId): string => path.join(home, 'chats', cli)

/** The folders of a CLI's config folder that hold its chats: each is a link to the one in chatsDirOf. */
export const SHARED_CHAT_DIRS: Record<ProviderId, string[]> = {
  claude: ['projects', 'file-history'],
  codex: ['sessions'],
  qwen: ['projects'],
}

/** What a credential file says of its age, never its value: when it was last renewed (null: it does not say), and its mtime. */
export interface CredentialFacts {
  refreshedAt: number | null
  mtime: number | null
}

/** An old folder with a credential in it. */
export interface CredentialSource {
  folder: string
  facts: CredentialFacts
}

/**
 * The folder whose credential is carried into a subscription's folder: the one renewed last, then the one changed
 * last, then the first by path. A renewal makes the older copies' refresh tokens stale, so only the freshest counts.
 */
export function freshestCredential(sources: CredentialSource[]): string | null {
  const order = (value: number | null) => value ?? -Infinity
  const sorted = [...sources].sort((a, b) =>
    order(b.facts.refreshedAt) - order(a.facts.refreshedAt)
    || order(b.facts.mtime) - order(a.facts.mtime)
    || (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0))
  return sorted[0]?.folder ?? null
}

/**
 * What a chat file met in the shared folder (existing) and in an old folder (incoming) becomes:
 *   same           the same bytes: nothing to do
 *   take-incoming  the shared one is the start of the old one (the chat went on there): the old one is taken
 *   keep           the old one is the start of the shared one: the shared one stays
 *   conflict       they went apart: the old one is kept aside, under conflicts/
 */
export type ChatCollision = 'same' | 'take-incoming' | 'keep' | 'conflict'

export function chatCollision(existing: Uint8Array, incoming: Uint8Array): ChatCollision {
  const common = Math.min(existing.length, incoming.length)
  for (let i = 0; i < common; i++) if (existing[i] !== incoming[i]) return 'conflict'
  if (existing.length === incoming.length) return 'same'
  return existing.length < incoming.length ? 'take-incoming' : 'keep'
}
