import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace } from '../brain-space.js'
import {
  CLOSED_SHOWN_MS, fingerprintOf, stepLines, stepTree, stepsChanged, stepsSame, STEPS_UNREAD, treeText,
  type TreeRow, type TreeStep, type UnroutedTurn,
} from '../domain/step-tree.js'
import type { JournalEntry } from '../domain/journal-news.js'
import { childrenOf, parentOf, type TaskRelations } from '../domain/task-relations.js'
import type { JournalNews } from './journal-news.js'
import type { ToolAnswer } from './session-tools.js'

/**
 * The reads of a session's task for a prompt: where its steps stand (domain/step-tree.ts), and what is new in its journal
 * (application/journal-news.ts); and the whole tree for a step that asks for it (the read_tree tool).
 *
 * The task itself is read for every prompt, beside the lists of the tree when it has steps: its links say whether it has
 * steps, its journal holds the news. Without that read the steps still go, and no news.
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

/** What news of the task's journal went with a prompt: the task it was read of, the text the agent reads, and the entries it names. */
export interface JournalNewsRead {
  taskId: string
  text: string
  ids: string[]
}

/** What a read for a prompt found: where the steps stand (null: no steps), and what is new in the journal (null: nothing). */
export interface TaskRead {
  steps: StepsRead | null
  news: JournalNewsRead | null
}

export interface TaskReadsDeps {
  taskOf(sessionId: string): { taskId: string; space: BrainSpace } | null
  brain(space: BrainSpace): Brain | null
  /** The board holds steps of the task; false: it does not say, so the task's own links are read. */
  hasSteps(taskId: string): boolean
  /** Turns of this host's sessions that ended and are not in the journal yet. */
  unrouted(): UnroutedTurn[]
  /** A time as the user reads it, in their zone. */
  zoned(at: string): string
  now(): number
  log(line: string): void
  /** The news in the task's journal the session has not seen. */
  news: Pick<JournalNews, 'unseen'>
  readMs?: number
}

export interface TaskReads {
  /** Read for a prompt the session is given now; steps null: its task has no steps. `whole`: all of it, also when nothing changed. Never rejects. */
  forPrompt(sessionId: string, whole?: boolean): Promise<TaskRead>
  /** The session's conversation no longer holds what it read (compacted, stopped, failed). */
  forget(sessionId: string): void
  /** The whole tree of the session's task, from the root. */
  tree(sessionId: string): Promise<ToolAnswer>
}

const READ_MS = 2_000
const PAGE = 500
/** Closed tasks are read a page at a time, and from so many of a status on no further page: a space where more closes in a week shows the newest. */
export const CLOSED_PAGE = 100
const CLOSED_ROWS = 600
const MAX_UP = 32

/**
 * True when the brain answered and refused the read (a 4xx): an older server without the route or the parameter, or
 * an engram that is not there. Anything else (a timeout, no connection, a 5xx) is a brain that did not answer.
 */
export const refused = (err: unknown): boolean => {
  const status = (err as { status?: unknown } | null)?.status
  return typeof status === 'number' && status >= 400 && status < 500
}

/** A closed list, newest first, reaches back as far as a closed step shows. */
const reachesBack = (rows: readonly TreeRow[], limit: number, now: number): boolean =>
  rows.length < limit || now - Date.parse(rows.at(-1)?.updated_at ?? '') > CLOSED_SHOWN_MS

/**
 * A closed list, newest first, from its first page on (`first`, read with `limit`) as far back as a closed step shows,
 * and no further page once there are CLOSED_ROWS.
 */
export async function closedPages<R extends TreeRow>(first: readonly R[], limit: number, now: number, page: (offset: number) => Promise<R[]>): Promise<R[]> {
  const rows = [...first]
  for (let last = first, size = limit; !reachesBack(last, size, now) && rows.length < CLOSED_ROWS; size = CLOSED_PAGE) {
    last = await page(rows.length)
    rows.push(...last)
  }
  return rows
}

/** Every open task of the space, and those closed lately. */
export async function treeRows(brain: Brain, now: number): Promise<TreeRow[]> {
  const list = async (status: string): Promise<TreeRow[]> => {
    const closed = status !== 'planned' && status !== 'active'
    const limit = closed ? CLOSED_PAGE : PAGE
    const query = { type: 'task', status, with_parent: 'true', order_by: 'updated_at', limit: String(limit) }
    const page = async (extra: Record<string, string>): Promise<TreeRow[]> => {
      const read = async (offset: number) => (await brain.get('/list', { ...query, ...extra, offset: String(offset) }) as { engrams?: TreeRow[] }).engrams ?? []
      if (closed) return closedPages(await read(0), limit, now, read)
      const rows: TreeRow[] = []
      for (;;) {
        const found = await read(rows.length)
        rows.push(...found)
        if (found.length < limit) return rows
      }
    }
    // A server from before latest_result refuses it: the newest note is the result when it is a handoff.
    return page({ with_latest_result: 'true' }).catch((err: unknown) => { if (!refused(err)) throw err; return page({ with_latest_note: 'true' }) })
  }
  const rows = (await Promise.all(['planned', 'active', 'resolved', 'invalidated', 'superseded'].map(list))).flat()
  return [...rows, ...await ancestors(brain, rows)]
}

/** The closed tasks above open ones that the lists leave out: an open step is found also below one that closed long ago. */
export async function ancestors(brain: Brain, rows: readonly TreeRow[], cache = new Map<string, TreeRow | null>()): Promise<TreeRow[]> {
  const listed = new Map(rows.map((r) => [r.id, r]))
  const found: TreeRow[] = []
  const seen = new Set<string>()
  let wanted = rows.filter((r) => r.status === 'planned' || r.status === 'active').map((r) => r.parent_id)
  for (let up = 0; up < MAX_UP; up++) {
    const ids = [...new Set(wanted.filter((id): id is string => Boolean(id) && !seen.has(id!)))]
    if (ids.length === 0) break
    ids.forEach((id) => seen.add(id))
    const links = (await Promise.all(ids.map(async (id): Promise<TreeRow | null> => {
      const known = listed.get(id) ?? cache.get(id)
      if (known !== undefined) return known
      const task = await (brain.get(`/engram/${encodeURIComponent(id)}`, { with_relations: 'true' }) as Promise<TaskRelations & TreeRow>)
        .catch((err: unknown) => { if (!refused(err)) throw err; return err as { status: number } })
      // Only a task that is not there stays gone; another refusal may pass.
      if (!('id' in task)) {
        if (task.status === 404) cache.set(id, null)
        return null
      }
      // It is not shown itself: only its place in the tree is needed.
      const link = { id: task.id, title: task.title, status: task.status, parent_id: parentOf(task), updated_at: '' }
      cache.set(id, link)
      return link
    }))).filter((t) => t !== null)
    found.push(...links.filter((t) => !listed.has(t.id)))
    wanted = links.map((t) => t.parent_id)
  }
  return found
}

export function createTaskReads(deps: TaskReadsDeps): TaskReads {
  /** Grows when a session's conversation no longer holds what it read: a read that runs meanwhile does not count as read. */
  const forgotten = new Map<string, number>()
  /** Tasks that had steps when they were read: should the brain not answer, their agent is told. */
  const withSteps = new Set<string>()
  const last = new Map<string, { taskId: string; print: string; at: number; lines: string[] }>()

  const below = async (brain: Brain, taskId: string): Promise<TreeStep[]> =>
    stepTree(await treeRows(brain, deps.now()), deps.unrouted(), deps.now())(taskId)

  const within = <T>(work: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('no answer in time')), deps.readMs ?? READ_MS) })
    return Promise.race([work, late]).finally(() => clearTimeout(timer))
  }

  type Task = TaskRelations & { entries?: JournalEntry[] }

  /** Where the steps stand; `task`: the read of the task itself, which says whether it has steps where the board does not. */
  const stepsFor = async (sessionId: string, on: { taskId: string }, brain: Brain, task: Promise<Task>, whole: boolean): Promise<StepsRead | null> => {
    const at = deps.now()
    const before = last.get(sessionId)
    const generation = forgotten.get(sessionId) ?? 0
    let hasSteps = withSteps.has(on.taskId) || deps.hasSteps(on.taskId)
    try {
      const steps = await within((async () => {
        // Most tasks have no steps: their own links say so, without a list.
        if (!hasSteps) hasSteps = childrenOf(await task).length > 0
        return hasSteps ? below(brain, on.taskId) : []
      })())
      if (steps.length === 0) return null
      withSteps.add(on.taskId)
      const lines = stepLines(steps, deps.zoned)
      const print = fingerprintOf(steps)
      const held = (forgotten.get(sessionId) ?? 0) === generation
      const same = !whole && held && before?.taskId === on.taskId && before.print === print
      if (!same && held) last.set(sessionId, { taskId: on.taskId, print, at, lines })
      return { text: same ? stepsSame(deps.zoned(new Date(before!.at).toISOString())) : stepsChanged(lines), count: steps.length, lines, same, at }
    } catch (err) {
      deps.log(`[steps] of ${on.taskId.slice(0, 8)} not read for ${sessionId.slice(0, 8)}: ${(err as Error).message}`)
      last.delete(sessionId)
      // Whether it has steps is not known: the agent is not sent after some that may not be there.
      if (!hasSteps) return null
      return { text: STEPS_UNREAD, count: 0, lines: [], same: false, at }
    }
  }

  return {
    async forPrompt(sessionId, whole = false) {
      const on = deps.taskOf(sessionId)
      const brain = on ? deps.brain(on.space) : null
      if (!on || !brain) return { steps: null, news: null }
      const task = within(brain.get(`/engram/${encodeURIComponent(on.taskId)}`, { with_relations: 'true' }) as Promise<Task>)
      const [steps, read] = await Promise.all([
        stepsFor(sessionId, on, brain, task, whole),
        task.catch((err: unknown) => {
          deps.log(`[news] journal of ${on.taskId.slice(0, 8)} not read for ${sessionId.slice(0, 8)}: ${(err as Error).message}`)
          return null
        }),
      ])
      const news = read ? deps.news.unseen(sessionId, on.taskId, read.entries ?? []) : null
      return { steps, news: news ? { taskId: on.taskId, text: news.text, ids: news.ids } : null }
    },

    forget(sessionId) {
      last.delete(sessionId)
      forgotten.set(sessionId, (forgotten.get(sessionId) ?? 0) + 1)
    },

    async tree(sessionId) {
      const on = deps.taskOf(sessionId)
      const brain = on ? deps.brain(on.space) : null
      if (!on || !brain) return { text: 'This session has no task to read a tree of.', isError: true }
      try {
        const get = (id: string) => brain.get(`/engram/${encodeURIComponent(id)}`, { with_relations: 'true' }) as Promise<TaskRelations & TreeRow>
        let root = await get(on.taskId)
        const seen = new Set([root.id])
        let top = true
        for (let up = parentOf(root); up && !seen.has(up) && seen.size < MAX_UP; up = parentOf(root)) {
          seen.add(up)
          const above = await get(up).catch((err: unknown) => { if ((err as { status?: number })?.status !== 404) throw err; return null })
          top = above !== null
          if (!above) break
          root = above
        }
        return { text: treeText({ id: root.id, name: root.properties?.display_title ?? root.title ?? root.id, top }, await below(brain, root.id), on.taskId, deps.zoned, new Date(deps.now()).toISOString()), isError: false }
      } catch (err) {
        deps.log(`[steps] tree of ${on.taskId.slice(0, 8)} not read: ${(err as Error).message}`)
        return { text: 'The tree could not be read just now. Try again; if it fails again, do not act on anything live or shared and ask your user.', isError: true }
      }
    },
  }
}
