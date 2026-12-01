import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace } from '../brain-space.js'
import {
  CLOSED_SHOWN_MS, fingerprintOf, stepLines, stepsBelow, stepsChanged, stepsSame, STEPS_UNREAD, treeText,
  type TreeRow, type TreeStep, type UnroutedTurn,
} from '../domain/step-tree.js'
import { parentOf, type TaskRelations } from '../domain/task-relations.js'
import type { ToolAnswer } from './session-tools.js'

/**
 * The reads of a task's steps (domain/step-tree.ts): what goes with a prompt to a session on a main task, and the whole
 * tree for a step that asks for it (the read_tree tool).
 *
 * A prompt waits at most READ_MS for its read. Without an answer it goes all the same, and says that the steps could not
 * be read. What a session read last is kept in memory while its conversation holds it: after a compaction, a turn that
 * was stopped or failed, or a restart of the host it reads everything again.
 */

type Brain = Pick<EmlApi, 'get'>

/** What went with a prompt: the text the agent reads, and the line the chat shows of it. */
export interface StepsRead {
  text: string
  /** The steps that were read; 0: they could not be read. */
  count: number
  /** Where they stand, for the line that opens; the last full read's when nothing changed. */
  lines: string[]
  same: boolean
  at: number
}

export interface StepReadsDeps {
  taskOf(sessionId: string): { taskId: string; space: BrainSpace } | null
  brain(space: BrainSpace): Brain | null
  /** Whether the task has steps, as the board last read it; null: not known, so it is read. */
  hasSteps(taskId: string): boolean | null
  /** Turns of this host's sessions that ended and are not in the journal yet. */
  unrouted(): UnroutedTurn[]
  /** A time as the user reads it, in their zone. */
  zoned(at: string): string
  now(): number
  log(line: string): void
  readMs?: number
}

export interface StepReads {
  /** Read for a prompt the session is given now; null: its task has no steps. Never rejects. */
  forPrompt(sessionId: string): Promise<StepsRead | null>
  /** The session's conversation no longer holds what it read (compacted, stopped, failed). */
  forget(sessionId: string): void
  /** The whole tree of the session's task, from the root. */
  tree(sessionId: string): Promise<ToolAnswer>
}

export const READ_MS = 2_000
const PAGE = 500
const CLOSED_PAGE = 200
const MAX_UP = 32

const refused = (err: unknown): boolean => {
  const status = (err as { status?: number })?.status
  return status !== undefined && status >= 400 && status < 500
}

/** Every open task of the space, and those closed lately. */
export async function treeRows(brain: Brain, now: number): Promise<TreeRow[]> {
  const list = async (status: string): Promise<TreeRow[]> => {
    const closed = status !== 'planned' && status !== 'active'
    const limit = closed ? CLOSED_PAGE : PAGE
    const query = { type: 'task', status, with_parent: 'true', order_by: 'updated_at', limit: String(limit) }
    const page = async (extra: Record<string, string>) => {
      const rows: TreeRow[] = []
      for (let offset = 0; ; offset += limit) {
        const found = (await brain.get('/list', { ...query, ...extra, offset: String(offset) }) as { engrams?: TreeRow[] }).engrams ?? []
        rows.push(...found)
        if (found.length < limit || (closed && now - Date.parse(found.at(-1)?.updated_at ?? '') > CLOSED_SHOWN_MS)) return rows
      }
    }
    // A server from before latest_result refuses it: the newest note is the result when it is a handoff.
    return page({ with_latest_result: 'true' }).catch((err: unknown) => { if (!refused(err)) throw err; return page({ with_latest_note: 'true' }) })
  }
  return (await Promise.all(['planned', 'active', 'resolved', 'invalidated'].map(list))).flat()
}

export function createStepReads(deps: StepReadsDeps): StepReads {
  const last = new Map<string, { taskId: string; print: string; at: number; lines: string[] }>()

  const below = async (brain: Brain, taskId: string): Promise<TreeStep[]> =>
    stepsBelow(taskId, await treeRows(brain, deps.now()), deps.unrouted(), deps.now())

  const within = <T>(work: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('no answer in time')), deps.readMs ?? READ_MS) })
    return Promise.race([work, late]).finally(() => clearTimeout(timer))
  }

  return {
    async forPrompt(sessionId) {
      const on = deps.taskOf(sessionId)
      if (!on || deps.hasSteps(on.taskId) === false) return null
      const at = deps.now()
      try {
        const brain = deps.brain(on.space)
        if (!brain) return null
        const steps = await within(below(brain, on.taskId))
        if (steps.length === 0) return null
        const lines = stepLines(steps, deps.zoned)
        const print = fingerprintOf(steps)
        const before = last.get(sessionId)
        const same = before?.taskId === on.taskId && before.print === print
        if (!same) last.set(sessionId, { taskId: on.taskId, print, at, lines })
        return { text: same ? stepsSame(deps.zoned(new Date(before!.at).toISOString())) : stepsChanged(lines), count: steps.length, lines, same, at }
      } catch (err) {
        deps.log(`[steps] of ${on.taskId.slice(0, 8)} not read for ${sessionId.slice(0, 8)}: ${(err as Error).message}`)
        last.delete(sessionId)
        return { text: STEPS_UNREAD, count: 0, lines: [], same: false, at }
      }
    },

    forget(sessionId) { last.delete(sessionId) },

    async tree(sessionId) {
      const on = deps.taskOf(sessionId)
      const brain = on ? deps.brain(on.space) : null
      if (!on || !brain) return { text: 'This session has no task to read a tree of.', isError: true }
      try {
        const get = (id: string) => brain.get(`/engram/${encodeURIComponent(id)}`, { with_relations: 'true' }) as Promise<TaskRelations & TreeRow>
        let root = await get(on.taskId)
        const seen = new Set([root.id])
        for (let up = parentOf(root); up && !seen.has(up) && seen.size < MAX_UP; up = parentOf(root)) {
          seen.add(up)
          root = await get(up)
        }
        return { text: treeText({ id: root.id, name: root.properties?.display_title ?? root.title ?? root.id }, await below(brain, root.id), on.taskId, deps.zoned), isError: false }
      } catch (err) {
        deps.log(`[steps] tree of ${on.taskId.slice(0, 8)} not read: ${(err as Error).message}`)
        return { text: 'The tree could not be read just now. Try again; if it fails again, do not act on anything live or shared and ask your user.', isError: true }
      }
    },
  }
}
