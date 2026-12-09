import { PROVIDER_IDS, type ProviderId } from '../domain/agent-provider.js'
import type { SpaceUse } from '../domain/space-use.js'
import type { Subscription } from '../domain/subscription.js'
import { moveSessionChats, type SessionTranscripts, type SpaceSession } from './agents.js'

/**
 * A space switches what its CLIs run on (Settings › Subscriptions & APIs, and the first run's sign-in): the cockpit
 * config keeps the choice, and the space is opened again on it. No chat moves: every subscription folder of a CLI links
 * the same chat folders (infrastructure/subscription-folders.ts), so the space finds its chats in the folder it runs
 * in next.
 *
 *   choose   the user's choice: every subscription it names is there for its CLI; a browser sign-in it newly picks
 *            gets its folder, signed in or not (a start waits for the sign-in).
 *   apply    the switch itself; the first run calls it for a subscription it has just seen signed in.
 *
 * The switch runs in this order: lock the space (every start in it is refused, brain-space.ts launchProblem; a second
 * switch too) → refuse while a session of it runs → write the config → reopen the space → unlock. A space that cannot
 * be reopened after the write has its config put back and is reopened on what it had.
 *
 * settleSpaceSwitch settles a switch alpha.1 left half done (its intent on disk, when it still moved chats).
 */
export interface SpaceUseCase {
  choose(spaceId: string, use: SpaceUse): Promise<void>
  apply(spaceId: string, use: SpaceUse): Promise<void>
}

export type FolderMap = Partial<Record<ProviderId, string>>

/** A space as the switch sees it. */
export interface UseSpace {
  id: string
  /** How the session ledger keys it (brain-space.ts ledgerKey). */
  ledgerKey: string | null
  agent: string | null
  /** It runs in its agent's own runtime, and that runtime has a record. */
  ownRecord: boolean
}

export interface SpaceUseSpaces {
  get(spaceId: string): UseSpace | null
  /** Keep `use` in the cockpit config (mainUse, spaces[].use); undefined takes the choice out. */
  writeUse(spaceId: string, use: SpaceUse | undefined): Promise<void>
  /** Open the space again on `use`, with its session files written there. */
  reopen(spaceId: string, use: SpaceUse | undefined): Promise<void>
  /** While locked, nothing starts in the space (brain-space.ts launchProblem). */
  lock(spaceId: string, locked: boolean): void
}

/** What a switch of alpha.1 under way was doing, kept on disk until it was done (space-switch.json, owner-only). */
export interface SpaceSwitchIntent {
  space: string
  ledgerKey: string | null
  configKey: string
  before: { use: SpaceUse | null; folders: FolderMap }
  after: { use: SpaceUse; folders: FolderMap }
}

export interface SpaceSwitchIntents {
  read(): SpaceSwitchIntent | null
  write(intent: SpaceSwitchIntent): void
  clear(): void
}

export interface SpaceUseSessions {
  list(ledgerKey: string | null): SpaceSession[]
  running(sessionId: string): boolean
}

export interface SpaceUseDeps {
  spaces: SpaceUseSpaces
  subscriptions: { get(id: string): Pick<Subscription, 'cli' | 'kind' | 'name'> | undefined }
  /**
   * Makes a browser subscription's folder, where it signs in; the space is put on it before anyone signed in there,
   * and its starts are refused until someone did (brain-space.ts signInProblem).
   */
  subscriptionFolder(provider: ProviderId, subscriptionId: string): void
  /** The space's current selection (its `use`), undefined when it has none. */
  selected(spaceId: string): SpaceUse | undefined
  sessions: SpaceUseSessions
  /** Ids only. */
  log: (line: string) => void
}

export type SpaceUseErrorCode = 'NO_SUCH_SPACE' | 'NO_SUCH_SUBSCRIPTION' | 'SESSIONS_RUNNING' | 'RUNTIME_PROBLEM' | 'SWITCHING'

/** What a start in a space that switches is told (brain-space.ts launchProblem). */
export const SWITCHING_PROBLEM = 'This space is switching subscriptions; try again in a moment.'

export class SpaceUseError extends Error {
  constructor(readonly code: SpaceUseErrorCode, message: string) {
    super(message)
  }
}

const SESSIONS_RUNNING = 'Stop this space’s sessions before changing its subscriptions.'
const NO_RUNTIME = 'Bind an agent with its own runtime in Settings › Spaces first.'

const sameUse = (a: SpaceUse | null | undefined, b: SpaceUse | null | undefined): boolean =>
  PROVIDER_IDS.every((provider) => (a?.[provider] ?? null) === (b?.[provider] ?? null)) && Boolean(a) === Boolean(b)

export function createSpaceUse(deps: SpaceUseDeps): SpaceUseCase {
  const switching = new Set<string>()
  const spaceOf = (spaceId: string): UseSpace => {
    const space = deps.spaces.get(spaceId)
    if (!space) throw new SpaceUseError('NO_SUCH_SPACE', 'No such brain space')
    return space
  }

  const apply = async (spaceId: string, use: SpaceUse): Promise<void> => {
    if (switching.has(spaceId)) throw new SpaceUseError('SWITCHING', SWITCHING_PROBLEM)
    switching.add(spaceId)
    deps.spaces.lock(spaceId, true)
    try {
      const space = spaceOf(spaceId)
      if (deps.sessions.list(space.ledgerKey).some((s) => deps.sessions.running(s.sessionId))) throw new SpaceUseError('SESSIONS_RUNNING', SESSIONS_RUNNING)
      if (!space.agent || !space.ownRecord) throw new SpaceUseError('RUNTIME_PROBLEM', NO_RUNTIME)
      const before = deps.selected(spaceId)
      await deps.spaces.writeUse(spaceId, use)
      try {
        await deps.spaces.reopen(spaceId, use)
      } catch (err) {
        await rollBack(spaceId, before)
        throw err
      }
      deps.log(`space ${spaceId}: switched subscriptions`)
    } finally {
      switching.delete(spaceId)
      deps.spaces.lock(spaceId, false)
    }
  }

  /** A space that could not be reopened on the new choice: the config back, the space reopened on what it had. */
  const rollBack = async (spaceId: string, before: SpaceUse | undefined) => {
    try {
      await deps.spaces.writeUse(spaceId, before)
    } catch {
      deps.log(`space ${spaceId}: switch failed and its config could not be put back`)
      return
    }
    await deps.spaces.reopen(spaceId, before).catch(() => {
      deps.log(`space ${spaceId}: switch taken back, but the space could not be reopened`)
    })
    deps.log(`space ${spaceId}: switch failed and was taken back`)
  }

  return {
    apply,
    async choose(spaceId, use) {
      const space = spaceOf(spaceId)
      if (switching.has(spaceId)) throw new SpaceUseError('SWITCHING', SWITCHING_PROBLEM)
      if (deps.sessions.list(space.ledgerKey).some((s) => deps.sessions.running(s.sessionId))) {
        throw new SpaceUseError('SESSIONS_RUNNING', SESSIONS_RUNNING)
      }
      const selected = deps.selected(spaceId)
      for (const provider of PROVIDER_IDS) {
        const id = use[provider]
        if (!id) continue
        const subscription = deps.subscriptions.get(id)
        if (subscription?.cli !== provider) {
          throw new SpaceUseError('NO_SUCH_SUBSCRIPTION', 'Choose a subscription for the matching CLI.')
        }
        if (subscription.kind !== 'signin' || id === selected?.[provider]) continue
        deps.subscriptionFolder(provider, id)
      }
      try {
        await apply(spaceId, use)
      } catch (err) {
        if (err instanceof SpaceUseError) throw err
        throw new SpaceUseError('RUNTIME_PROBLEM', (err as Error).message)
      }
    },
  }
}

export interface SettleSpaceSwitchDeps {
  intents: SpaceSwitchIntents
  /** What the cockpit config keeps for the entry the intent names. */
  configUse(configKey: string): Promise<SpaceUse | undefined>
  sessions: Pick<SpaceUseSessions, 'list'>
  transcripts: SessionTranscripts
  log: (line: string) => void
}

/**
 * At start, before the spaces open: a switch of alpha.1 a crash cut off is settled. With the config still on the old
 * choice the chats go back to the folders of before; with the new one written, only the intent is cleared. Kept one
 * release: this version writes no intent.
 */
export async function settleSpaceSwitch(deps: SettleSpaceSwitchDeps): Promise<'none' | 'cleared' | 'moved-back'> {
  const intent = deps.intents.read()
  if (!intent) return 'none'
  if (sameUse(await deps.configUse(intent.configKey), intent.after.use)) {
    deps.intents.clear()
    deps.log(`space ${intent.space}: an interrupted switch had written its choice; intent cleared`)
    return 'cleared'
  }
  let moved = 0
  for (const session of deps.sessions.list(intent.ledgerKey)) {
    moved += moveSessionChats(deps.transcripts, session, intent.after.folders[session.provider], intent.before.folders[session.provider]).moved.length
  }
  deps.intents.clear()
  deps.log(`space ${intent.space}: an interrupted switch was taken back, ${moved} chat file(s) moved back`)
  return 'moved-back'
}
