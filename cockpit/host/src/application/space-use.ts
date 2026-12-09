import * as path from 'node:path'
import { PROVIDER_IDS, type ProviderId } from '../domain/agent-provider.js'
import type { SpaceUse } from '../domain/space-use.js'
import type { Subscription } from '../domain/subscription.js'
import { moveSessionChats, type MovedChat, type SessionTranscripts, type SpaceSession } from './agents.js'

/**
 * A space switches what its CLIs run on (Settings › Subscriptions & APIs, and the first run's sign-in): its chats move
 * from the folders it runs in now to the ones of the new choice, the cockpit config keeps the choice, and the space is
 * opened again on it.
 *
 *   choose   the user's choice: every subscription it names is there for its CLI; a browser sign-in it newly picks
 *            gets the agent's account folder for it, signed in or not (a start waits for the sign-in).
 *   apply    the switch itself; the first run calls it for a subscription it has just seen signed in.
 *
 * A chat moves by rename on the same disk, never as a copy (SessionTranscripts). A file the target has already stays
 * where it was and is counted as kept.
 *
 * The switch runs in this order: lock the space (every start in it is refused, brain-space.ts launchProblem; a second
 * switch too) → refuse while a session of it runs → write the intent → move the chats → write the config → reopen the
 * space → clear the intent → unlock. A failure after the first move undoes it in reverse: the config back if it was
 * written, the chats back, the space reopened on what it had. A crash leaves the intent, which the next start settles
 * before the spaces open (settleSpaceSwitch).
 */
export interface SpaceUseCase {
  choose(spaceId: string, use: SpaceUse): Promise<{ kept: number }>
  apply(spaceId: string, use: SpaceUse): Promise<{ kept: number }>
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
  /** The folders its sessions run in now, per CLI. */
  folders: FolderMap
  /** Which entry of the cockpit config keeps its choice ('main', else a key of its entry); read back at the next start. */
  configKey: string
}

export interface SpaceUseSpaces {
  get(spaceId: string): UseSpace | null
  /** The folders its sessions would run in on `use` (agent-runtime.ts openSpaceRuntime). */
  foldersFor(spaceId: string, use: SpaceUse): FolderMap
  /** Keep `use` in the cockpit config (mainUse, spaces[].use); undefined takes the choice out. */
  writeUse(spaceId: string, use: SpaceUse | undefined): Promise<void>
  /** Open the space again on `use`, with its session files written there. */
  reopen(spaceId: string, use: SpaceUse | undefined): Promise<void>
  /** While locked, nothing starts in the space (brain-space.ts launchProblem). */
  lock(spaceId: string, locked: boolean): void
}

/** What a switch under way is doing, kept on disk until it is done (space-switch.json, owner-only). */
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
   * Makes the agent's folder for a browser subscription, where it signs in and its chats move to; the space is put on
   * it before the agent signed in there, and its starts are refused until it did (brain-space.ts signInProblem).
   */
  accountFolder(agentId: string, provider: ProviderId, subscriptionId: string): void
  /** The space's current selection (its `use`), undefined when it has none. */
  selected(spaceId: string): SpaceUse | undefined
  sessions: SpaceUseSessions
  transcripts: SessionTranscripts
  intents: SpaceSwitchIntents
  /** Ids and counts only. */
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

/** Moves the chats of a space's sessions from `from` to `to`, each move noted in `moved`; returns how many stayed. */
function moveChats(sessions: SpaceSession[], transcripts: SessionTranscripts, from: FolderMap, to: FolderMap, moved: MovedChat[]): number {
  let kept = 0
  for (const session of sessions) {
    const result = moveSessionChats(transcripts, session, from[session.provider], to[session.provider])
    moved.push(...result.moved)
    kept += result.kept.length
  }
  return kept
}

function moveBack(transcripts: SessionTranscripts, moved: MovedChat[]): void {
  for (const { file, from, to } of [...moved].reverse()) {
    transcripts.move(path.join(to, path.relative(from, file)), to, from)
  }
}

const sameUse = (a: SpaceUse | null | undefined, b: SpaceUse | null | undefined): boolean =>
  PROVIDER_IDS.every((provider) => (a?.[provider] ?? null) === (b?.[provider] ?? null)) && Boolean(a) === Boolean(b)

export function createSpaceUse(deps: SpaceUseDeps): SpaceUseCase {
  const switching = new Set<string>()
  const spaceOf = (spaceId: string): UseSpace => {
    const space = deps.spaces.get(spaceId)
    if (!space) throw new SpaceUseError('NO_SUCH_SPACE', 'No such brain space')
    return space
  }

  const apply = async (spaceId: string, use: SpaceUse): Promise<{ kept: number }> => {
    if (switching.has(spaceId)) throw new SpaceUseError('SWITCHING', SWITCHING_PROBLEM)
    switching.add(spaceId)
    deps.spaces.lock(spaceId, true)
    try {
      const space = spaceOf(spaceId)
      const sessions = deps.sessions.list(space.ledgerKey)
      if (sessions.some((s) => deps.sessions.running(s.sessionId))) throw new SpaceUseError('SESSIONS_RUNNING', SESSIONS_RUNNING)
      if (!space.agent || !space.ownRecord) throw new SpaceUseError('RUNTIME_PROBLEM', NO_RUNTIME)
      const before = deps.selected(spaceId)
      const after = deps.spaces.foldersFor(spaceId, use)
      deps.intents.write({
        space: spaceId, ledgerKey: space.ledgerKey, configKey: space.configKey,
        before: { use: before ?? null, folders: space.folders }, after: { use, folders: after },
      })
      const moved: MovedChat[] = []
      let written = false
      let kept: number
      try {
        kept = moveChats(sessions, deps.transcripts, space.folders, after, moved)
        await deps.spaces.writeUse(spaceId, use)
        written = true
        await deps.spaces.reopen(spaceId, use)
      } catch (err) {
        await rollBack(spaceId, before, moved, written)
        throw err
      }
      deps.intents.clear()
      deps.log(`space ${spaceId}: switched subscriptions, ${moved.length} chat file(s) moved, ${kept} kept`)
      return { kept }
    } finally {
      switching.delete(spaceId)
      deps.spaces.lock(spaceId, false)
    }
  }

  /**
   * Takes a failed switch back: the config, the chats, the space reopened on what it had. A config that cannot be put
   * back keeps the new choice, and then the chats stay with it, so config and chats always agree.
   */
  const rollBack = async (spaceId: string, before: SpaceUse | undefined, moved: MovedChat[], written: boolean) => {
    if (written) {
      try {
        await deps.spaces.writeUse(spaceId, before)
      } catch {
        deps.log(`space ${spaceId}: switch failed and its config could not be put back; ${moved.length} chat file(s) stay with the new choice`)
        deps.intents.clear()
        return
      }
    }
    moveBack(deps.transcripts, moved)
    await deps.spaces.reopen(spaceId, before).catch(() => {
      deps.log(`space ${spaceId}: switch taken back, but the space could not be reopened`)
    })
    deps.intents.clear()
    deps.log(`space ${spaceId}: switch failed and was taken back, ${moved.length} chat file(s) moved back`)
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
        if (subscription.kind !== 'signin' || id === selected?.[provider] || !space.agent) continue
        deps.accountFolder(space.agent, provider, id)
      }
      try {
        return await apply(spaceId, use)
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
 * At start, before the spaces open: a switch a crash cut off is settled. With the config still on the old choice the
 * chats go back to the folders of before; with the new one written, only the intent is cleared.
 */
export async function settleSpaceSwitch(deps: SettleSpaceSwitchDeps): Promise<'none' | 'cleared' | 'moved-back'> {
  const intent = deps.intents.read()
  if (!intent) return 'none'
  if (sameUse(await deps.configUse(intent.configKey), intent.after.use)) {
    deps.intents.clear()
    deps.log(`space ${intent.space}: an interrupted switch had written its choice; intent cleared`)
    return 'cleared'
  }
  const moved: MovedChat[] = []
  moveChats(deps.sessions.list(intent.ledgerKey), deps.transcripts, intent.after.folders, intent.before.folders, moved)
  deps.intents.clear()
  deps.log(`space ${intent.space}: an interrupted switch was taken back, ${moved.length} chat file(s) moved back`)
  return 'moved-back'
}
