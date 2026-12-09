import { agentSignInTarget } from './agent-runtime.js'
import { createSpaceUse, type SpaceUseCase } from './application/space-use.js'
import type { SpacePluginFiles } from './application/space-plugins.js'
import { foldersOnUse, ownRuntimeOf, type BrainSpaces } from './brain-space.js'
import type { AgentProvider, LoginTarget, ProviderId } from './domain/agent-provider.js'
import type { SessionLogin } from './domain/login.js'
import type { SubscriptionStore } from './application/subscriptions.js'
import { diskTranscripts } from './infrastructure/session-transcripts.js'
import type { LedgerEntry } from './session-ledger.js'

/** The folders a sign-in is read in: an agent's account folder in place of the login's. */
export function signInViewLogin(target: LoginTarget): SessionLogin {
  return target.runtime ? { ...target.login, configDirs: { ...target.login.configDirs, ...target.runtime.configDirs } } : target.login
}

export interface HostSpaceUseDeps {
  spaces: () => BrainSpaces
  store: Pick<SubscriptionStore, 'get'>
  providers: { get(id: ProviderId): AgentProvider | undefined }
  ledger: { list(projectId: undefined, spaceId: string | null): Array<Pick<LedgerEntry, 'provider' | 'providerSessionId' | 'loginId'> & { sessionId: string }> }
  /** Whether a session runs now, in a pane or in the chat. */
  running: (sessionId: string) => boolean
  /** What a space's plugins give its session files now. */
  plugins: (spaceId: string) => Promise<SpacePluginFiles>
}

/** The space switch (application/space-use.ts) on this home's spaces, cockpit config, ledger and transcripts. */
export function hostSpaceUse(deps: HostSpaceUseDeps): SpaceUseCase {
  const space = (id: string) => {
    const found = deps.spaces().get(id)
    if (!found) throw new Error('No such brain space')
    return found
  }
  return createSpaceUse({
    spaces: {
      get(id) {
        const found = deps.spaces().get(id)
        if (!found) return null
        const own = ownRuntimeOf(found)
        return { id: found.id, ledgerKey: found.ledgerKey, agent: found.agent, ownRecord: Boolean(own?.record), folders: own?.configDirs ?? {} }
      },
      foldersFor: (id, use) => foldersOnUse(space(id), use),
      writeUse: (id, use) => deps.spaces().writeUse(space(id), use),
      async reopen(id, use) { deps.spaces().reopenOnUse(space(id), use, await deps.plugins(id)) },
    },
    subscriptions: { get: (id) => deps.store.get(id) },
    async signedIn(agentId, provider, subscriptionId) {
      const cli = deps.providers.get(provider)
      const account = agentSignInTarget(agentId, { provider, id: subscriptionId, create: false })
      if (!cli || !account.runtime?.configDirs[provider]) return false
      return cli.auth.signedIn(signInViewLogin(account))
    },
    selected: (id) => deps.spaces().get(id)?.use,
    sessions: {
      list: (ledgerKey) => deps.ledger.list(undefined, ledgerKey)
        .map((s) => ({ sessionId: s.sessionId, provider: s.provider, providerSessionId: s.providerSessionId, loginId: s.loginId ?? null })),
      running: deps.running,
    },
    transcripts: diskTranscripts,
  })
}
