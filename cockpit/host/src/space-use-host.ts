import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { agentSignInTarget } from './agent-runtime.js'
import { createSpaceUse, settleSpaceSwitch, type SpaceSwitchIntent, type SpaceSwitchIntents, type SpaceUseCase } from './application/space-use.js'
import { readCockpitConfig } from './config.js'
import { parseSpaceUse } from './domain/space-use.js'
import { COCKPIT_HOME } from './paths.js'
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
  log: (line: string) => void
  intents?: SpaceSwitchIntents
}

/** Where a switch under way keeps its intent (application/space-use.ts), owner-only. */
export const spaceSwitchFile = (): string => path.join(COCKPIT_HOME, 'space-switch.json')

/** The intent on disk; a file that cannot be read as one is no intent. */
export function fileSpaceSwitchIntents(file: string = spaceSwitchFile()): SpaceSwitchIntents {
  return {
    read() {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SpaceSwitchIntent>
        return typeof raw.space === 'string' && typeof raw.configKey === 'string' && raw.before && raw.after ? raw as SpaceSwitchIntent : null
      } catch {
        return null
      }
    },
    write(intent) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(intent, null, 2), { mode: 0o600 })
      fs.renameSync(tmp, file)
    },
    clear() { fs.rmSync(file, { force: true }) },
  }
}

/** Which config entry keeps a space's choice: 'main', else a hash of its token (the intent never holds a token). */
export function spaceConfigKey(space: { main: boolean; token: string }): string {
  return space.main ? 'main' : `token:${createHash('sha256').update(space.token).digest('hex')}`
}

/** At start, before the spaces open: settle a switch a crash cut off (application/space-use.ts settleSpaceSwitch). */
export function settleHostSpaceSwitch(deps: Pick<HostSpaceUseDeps, 'ledger' | 'log' | 'intents'>): Promise<'none' | 'cleared' | 'moved-back'> {
  return settleSpaceSwitch({
    intents: deps.intents ?? fileSpaceSwitchIntents(),
    async configUse(configKey) {
      const config = await readCockpitConfig()
      if (configKey === 'main') return parseSpaceUse(config?.mainUse)
      return parseSpaceUse(config?.spaces?.find((s) => spaceConfigKey({ main: false, token: s.token }) === configKey)?.use)
    },
    sessions: { list: (ledgerKey) => sessionsOf(deps.ledger, ledgerKey) },
    transcripts: diskTranscripts,
    log: deps.log,
  })
}

const sessionsOf = (ledger: HostSpaceUseDeps['ledger'], ledgerKey: string | null) => ledger.list(undefined, ledgerKey)
  .map((s) => ({ sessionId: s.sessionId, provider: s.provider, providerSessionId: s.providerSessionId, loginId: s.loginId ?? null }))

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
        return { id: found.id, ledgerKey: found.ledgerKey, agent: found.agent, ownRecord: Boolean(own?.record), folders: own?.configDirs ?? {}, configKey: spaceConfigKey(found) }
      },
      foldersFor: (id, use) => foldersOnUse(space(id), use),
      writeUse: (id, use) => deps.spaces().writeUse(space(id), use),
      async reopen(id, use) { deps.spaces().reopenOnUse(space(id), use, await deps.plugins(id)) },
      lock(id, locked) {
        const found = deps.spaces().get(id)
        if (found) found.switching = locked
      },
    },
    subscriptions: { get: (id) => deps.store.get(id) },
    async signedIn(agentId, provider, subscriptionId) {
      const cli = deps.providers.get(provider)
      const account = agentSignInTarget(agentId, { provider, id: subscriptionId, create: false })
      if (!cli || !account.runtime?.configDirs[provider]) return false
      return cli.auth.signedIn(signInViewLogin(account))
    },
    selected: (id) => deps.spaces().get(id)?.use,
    sessions: { list: (ledgerKey) => sessionsOf(deps.ledger, ledgerKey), running: deps.running },
    transcripts: diskTranscripts,
    intents: deps.intents ?? fileSpaceSwitchIntents(),
    log: deps.log,
  })
}
