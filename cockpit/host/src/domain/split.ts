/**
 * Split off: a new topic leaves the session it came up in for a task (and a session) of its own. How it
 * relates decides the link: spun off (its own task, linked to the one it came from as its origin),
 * sub-task (under the session's task, which can't close before it) or unrelated (its own task, no link;
 * the journal says where it came up). When decides whether a session starts now or the task waits in
 * Plan. This file plans the change; application/split-session.ts carries it out and keeps it undoable.
 *
 * A split always makes a task (or goes onto one that exists): from a session without a task it is an ordinary task
 * that holds the brief, and starting now starts its session on it. How it relates to the session's task is the shared
 * rule of domain/task-link.ts.
 */

import { planLink } from './task-link.js'
import { displayTitleOf, kebabTitle } from './task-title.js'

export type SplitRelation = 'spun' | 'sub' | 'unrelated'
export type SplitWhen = 'now' | 'park'
export const SPLIT_RELATIONS = ['spun', 'sub', 'unrelated'] as const satisfies readonly SplitRelation[]
export const SPLIT_WHENS: readonly SplitWhen[] = ['now', 'park']

/** The shape of a split's brief, whoever writes it: the session's agent when it offers a split, or application/split-brief.ts. */
export const BRIEF_TEMPLATE = [
  'Goal: one checkable sentence.',
  'Came up in: the task or session, and the date.',
  'Decided so far: what is settled, one line each.',
  'Open questions: what the new session has to find out or ask.',
  'Files, links, ids: what matters, exactly as they appeared.',
  'Not to redo: what was tried or ruled out.',
].join('\n')

export interface SplitSource {
  sessionId: string
  sessionTitle: string
  /** The session's task; null when it has none. */
  taskId: string | null
  taskTitle: string | null
}

export interface SplitRequest {
  title: string
  brief: string
  relation: SplitRelation
  when: SplitWhen
  /** The brain scope of the new task (project.<id>); null when the session has no project of the brain to give it. */
  scope: string | null
  /** The new task's owners (domain/task-owner.ts ownersFor). */
  owners: string[]
  /** An open task the topic already has: the split goes there instead of making a new one. */
  existing?: { id: string; title: string }
  /** The new task is handed to an agent alone (now or at a time): no session starts here, it stays planned. */
  handedOver?: boolean
  /** What the New task window sets on the new task: Done when, priority, due date (YYYY-MM-DD). Not used onto an existing task. */
  goal?: string
  priority?: string
  dueDate?: string
}

export interface SplitPlan {
  task: { title: string; display_title?: string; content: string; scope: string; status: 'active' | 'planned'; assignee_ids: string[]; parent_id?: string; goal?: string; priority?: string; due_date?: string } | null
  /** Link the new task to the session's task as the task it was spun off from (derived_from). */
  originLink: boolean
  journal: { created?: string; source?: string; existing?: string }
  /** Start a session on it now, in a pane next to the one it came from. */
  spawn: boolean
}

export type SplitRefusal = 'invalid' | 'sub_needs_task' | 'no_project'

export function planSplit(source: SplitSource, request: SplitRequest): { ok: true; plan: SplitPlan } | { ok: false; refusal: SplitRefusal } {
  const title = request.title.trim()
  const brief = request.brief.trim()
  const anchor = kebabTitle(title)
  if (!anchor || !brief) return { ok: false, refusal: 'invalid' }
  const display = displayTitleOf(title)
  const named = display ? { display_title: display } : {}
  const hasTask = source.taskId !== null
  const from = `${source.taskTitle ?? source.taskId} (session ${source.sessionTitle})`

  // Onto a task that exists: nothing new is made and its place stays; its journal says where it came up again.
  if (request.existing) {
    const spawn = request.when === 'now'
    return {
      ok: true,
      plan: {
        task: null,
        originLink: false,
        spawn,
        journal: {
          existing: spawn ? `Picked up again from ${hasTask ? from : `session ${source.sessionTitle}`}.` : `Came up again in ${hasTask ? from : `session ${source.sessionTitle}`}:\n\n${brief}`,
          ...(hasTask ? { source: `${title} continues in its task ${request.existing.title}.` } : {}),
        },
      },
    }
  }
  if (request.relation === 'sub' && !hasTask) return { ok: false, refusal: 'sub_needs_task' }
  // Handed to an agent alone: the runner or its schedule starts it, not a session here.
  const spawn = request.when === 'now' && !request.handedOver
  const status = spawn ? 'active' as const : 'planned' as const
  const body = `${title}\n\n${brief}`

  // A new task belongs to a project of the brain.
  const scope = request.scope
  if (scope === null) return { ok: false, refusal: 'no_project' }
  const owned = {
    scope, assignee_ids: request.owners,
    ...(request.goal?.trim() ? { goal: request.goal.trim() } : {}),
    ...(request.priority ? { priority: request.priority } : {}),
    ...(request.dueDate ? { due_date: request.dueDate } : {}),
  }

  if (!hasTask) {
    return {
      ok: true,
      plan: {
        task: { title: anchor, ...named, content: `${body}\n\nCame up in session ${source.sessionTitle}.`, ...owned, status },
        originLink: false,
        journal: {},
        spawn,
      },
    }
  }

  const link = planLink(request.relation, { taskId: source.taskId!, label: from }, title)
  return {
    ok: true,
    plan: {
      task: { title: anchor, ...named, content: body, ...owned, status, ...(link.parentId ? { parent_id: link.parentId } : {}) },
      originLink: link.originLink,
      journal: link.journal,
      spawn,
    },
  }
}
