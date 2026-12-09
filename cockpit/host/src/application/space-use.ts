import * as path from 'node:path'
import { PROVIDER_IDS, type ProviderId } from '../domain/agent-provider.js'
import type { SpaceUse } from '../domain/space-use.js'
import type { Subscription } from '../domain/subscription.js'
import type { SessionTranscripts, SpaceSession } from './agents.js'

/**
 * A space switches what its CLIs run on (Settings › Spaces › "Runs on", and the first run's sign-in): its chats move
 * from the folders it runs in now to the ones of the new choice, the cockpit config keeps the choice, and the space is
 * opened again on it.
 *
 *   choose   the user's choice: every subscription it names is there for its CLI, and a browser sign-in it newly
 *            picks is signed in in the agent's account folder for it.
 *   apply    the switch itself; the first run calls it for a subscription it has just seen signed in.
 *
 * A chat moves by rename on the same disk, never as a copy (SessionTranscripts). A file the target has already stays
 * where it was and is counted as kept.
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
}

export interface SpaceUseSpaces {
  get(spaceId: string): UseSpace | null
  /** The folders its sessions would run in on `use` (agent-runtime.ts openSpaceRuntime). */
  foldersFor(spaceId: string, use: SpaceUse): FolderMap
  /** Keep `use` in the cockpit config (mainUse, spaces[].use). */
  writeUse(spaceId: string, use: SpaceUse): Promise<void>
  /** Open the space again on `use`, with its session files written there. */
  reopen(spaceId: string, use: SpaceUse): Promise<void>
}

export interface SpaceUseSessions {
  list(ledgerKey: string | null): SpaceSession[]
  running(sessionId: string): boolean
}

export interface SpaceUseDeps {
  spaces: SpaceUseSpaces
  subscriptions: { get(id: string): Pick<Subscription, 'cli' | 'kind' | 'name'> | undefined }
  /** Whether the agent is signed in in its account folder for this browser subscription. */
  signedIn(agentId: string, provider: ProviderId, subscriptionId: string): Promise<boolean>
  /** The space's current selection (its `use`), undefined when it has none. */
  selected(spaceId: string): SpaceUse | undefined
  sessions: SpaceUseSessions
  transcripts: SessionTranscripts
}

export type SpaceUseErrorCode = 'NO_SUCH_SPACE' | 'NO_SUCH_SUBSCRIPTION' | 'SESSIONS_RUNNING' | 'RUNTIME_PROBLEM'

export class SpaceUseError extends Error {
  constructor(readonly code: SpaceUseErrorCode, message: string) {
    super(message)
  }
}

const SESSIONS_RUNNING = 'Stop this space’s sessions before changing its subscriptions.'
const NO_RUNTIME = 'Bind an agent with its own runtime in Settings › Spaces first.'

/** One chat file moved, so it can be moved back. */
interface Moved { file: string; from: string; to: string }

export function createSpaceUse(deps: SpaceUseDeps): SpaceUseCase {
  const spaceOf = (spaceId: string): UseSpace => {
    const space = deps.spaces.get(spaceId)
    if (!space) throw new SpaceUseError('NO_SUCH_SPACE', 'No such brain space')
    return space
  }

  /** Moves the space's chats from `from` to `to`; returns what moved and how many stayed. */
  const moveChats = (space: UseSpace, from: FolderMap, to: FolderMap, moved: Moved[]): number => {
    let kept = 0
    for (const session of deps.sessions.list(space.ledgerKey)) {
      const fromDir = from[session.provider]
      const toDir = to[session.provider]
      if (!fromDir || fromDir === toDir) continue
      for (const file of deps.transcripts.find(session, fromDir)) {
        if (toDir && deps.transcripts.move(file, fromDir, toDir)) moved.push({ file, from: fromDir, to: toDir })
        else kept += 1
      }
    }
    return kept
  }

  const moveBack = (moved: Moved[]) => {
    for (const { file, from, to } of [...moved].reverse()) {
      deps.transcripts.move(path.join(to, path.relative(from, file)), to, from)
    }
  }

  const apply = async (spaceId: string, use: SpaceUse): Promise<{ kept: number }> => {
    const space = spaceOf(spaceId)
    if (!space.agent || !space.ownRecord) throw new SpaceUseError('RUNTIME_PROBLEM', NO_RUNTIME)
    const after = deps.spaces.foldersFor(spaceId, use)
    const moved: Moved[] = []
    let kept: number
    try {
      kept = moveChats(space, space.folders, after, moved)
      await deps.spaces.writeUse(spaceId, use)
    } catch (err) {
      moveBack(moved)
      throw err
    }
    await deps.spaces.reopen(spaceId, use)
    return { kept }
  }

  return {
    apply,
    async choose(spaceId, use) {
      const space = spaceOf(spaceId)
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
        if (!space.agent || !await deps.signedIn(space.agent, provider, id).catch(() => false)) {
          throw new SpaceUseError('RUNTIME_PROBLEM', `Sign in to “${subscription.name}” before saving.`)
        }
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
