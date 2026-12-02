import type { EmlApi } from '@engramprotocol/mcp-server'
import type { PluginSnapshot } from './space-plugins.js'
import type { Connection } from '../domain/space-plugins.js'
import { SIGN_IN_WAIT, signInAsk, signInGaps, signInWait, type SignInGap } from '../domain/sign-in-gate.js'
import { sameWaits, waitsBody, waitsOf } from '../domain/task-waits.js'
import { trackWaits } from './task-waits.js'

/**
 * The sign-in check before a run (domain/sign-in-gate.ts), as the task runner and the job runner ask it: the gaps of
 * a task's space for the servers its record names, and the do wait that asks its owner to sign in.
 */
export interface SignInGate {
  /** The gaps for these servers in the space now; none when the task names none. */
  gaps(spaceId: string, needs: readonly string[] | undefined): Promise<SignInGap[]>
  /**
   * Puts the do wait on the task for its owner (or `fallback` when it has none), with a journal line, once: a task
   * that has it already is left as it is, so a check every pass writes nothing new.
   */
  ask(brain: Pick<EmlApi, 'get' | 'post'>, taskId: string, gaps: readonly SignInGap[], fallback: string): Promise<boolean>
  /** Takes the wait off once the sign-ins are back, also when the owner signed in without marking it done. */
  clear(brain: Pick<EmlApi, 'get' | 'post'>, taskId: string): Promise<boolean>
}

/** Whether a task carries the sign-in check's wait. */
export const asksSignIn = (props: { waits?: unknown; waiting_on?: unknown } | null | undefined): boolean =>
  waitsOf(props ?? undefined).some((w) => w.id === SIGN_IN_WAIT)

export function createSignInGate(deps: {
  snapshot(): Promise<Pick<PluginSnapshot, 'manifests' | 'state'>>
  connections(): Promise<Connection[]>
  now?: () => number
}): SignInGate {
  const now = () => deps.now?.() ?? Date.now()
  return {
    async gaps(spaceId, needs) {
      if (!needs || needs.length === 0) return []
      const [snapshot, connections] = await Promise.all([deps.snapshot(), deps.connections()])
      return signInGaps(needs, spaceId, snapshot.state, snapshot.manifests, connections, now())
    },
    async ask(brain, taskId, gaps, fallback) {
      const { patch } = await trackWaits(brain, taskId, (task) => {
        const waits = waitsOf(task.properties ?? undefined)
        if (waits.some((w) => w.id === SIGN_IN_WAIT)) return null
        const owner = (task.properties?.assignee_ids as string[] | undefined)?.[0] ?? fallback
        const after = [...waits, signInWait(gaps, owner, new Date(now()).toISOString())]
        if (sameWaits(after, waits)) return null
        return { ...waitsBody(after), text: `Held before its run: ${signInAsk(gaps)}` }
      })
      return patch !== null
    },
    async clear(brain, taskId) {
      const { patch } = await trackWaits(brain, taskId, (task) => {
        const waits = waitsOf(task.properties ?? undefined)
        const after = waits.filter((w) => w.id !== SIGN_IN_WAIT)
        if (after.length === waits.length) return null
        return { ...waitsBody(after), text: 'The sign-ins its runs need are back: the run goes ahead.' }
      })
      return patch !== null
    },
  }
}
