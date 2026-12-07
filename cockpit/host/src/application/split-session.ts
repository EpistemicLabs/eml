import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace } from '../brain-space.js'
import { planSplit, type SplitRefusal, type SplitRelation, type SplitWhen } from '../domain/split.js'
import { innerModeSwitch, type CommandRefusal, type Submitted, type TaskCommand, type TaskCommandStore } from './task-commands.js'
import type { ModeRefusal, ModeRequest } from '../domain/mode-switch.js'
import type { DeliveryOutcome } from '../domain/session-delivery.js'
import { retryHelps } from './task-lease.js'
import { ownersFor, projectScope, type OwnedTask } from '../domain/task-owner.js'

/**
 * Split off a topic from a session (domain/split.ts plans it): make the task and its link, write both
 * journals, and start the new session in a pane next to the one it came from. It happens at once, so
 * the pane can open; Undo stays open for SPLIT_UNDO_MS, drops the new task (invalidated) and ends the
 * new session. The command lives in the task commands' file, under its operation id, so a retry does
 * the work once and the one undo route serves it.
 *
 * A task has one live session at a time (domain/task-lease.ts): a split onto an existing task that a session holds
 * starts none. The brief goes to that session as a message and the page opens it (`routed`); Undo then leaves that
 * session alone. A holder that cannot take the message, or a session still starting on the task, refuses the split.
 *
 * A split always makes a task (or goes onto one). Set autonomous (now or at a time), the new task's agent works on it
 * on its own: it stays planned, no session starts here, and the switch runs as one inside the split (its opId plus
 * ":hand", application/task-commands.ts), checked before anything is written. Undo drops it with the task.
 */

export const SPLIT_UNDO_MS = 5 * 60 * 1000

export interface SplitInput {
  opId: string
  sessionId: string
  title: string
  brief: string
  relation: SplitRelation
  when: SplitWhen
  /** The registry project the new task and session belong to. */
  projectId: string
  /** An open task to split onto instead of making a new one. */
  existingTaskId?: string
  /** Set the new task autonomous (now or at a time), as the mode route takes it. */
  switchTo?: ModeRequest
  /** Set on the new task (the New task window): Done when, priority, due date (YYYY-MM-DD). */
  goal?: string
  priority?: string
  dueDate?: string
}

export interface SessionFacts {
  /** The space as the ledger names it (null = main). */
  spaceId: string | null
  title: string
  taskId: string | null
}

export interface SplitSessionDeps {
  store: TaskCommandStore
  session(sessionId: string): SessionFacts | null
  space(ledgerSpaceId: string | null): BrainSpace
  brain(space: BrainSpace): Pick<EmlApi, 'get' | 'post'> | null
  /** The brain project of a registry project of the space; undefined when the space has no such project. */
  brainProject(space: BrainSpace, projectId: string): string | null | undefined
  /** Queue the new session for a pane next to the one it came from; returns its session id. */
  spawn(input: { fromSessionId: string; projectId: string; title: string; prompt: string; taskId: string | null; space: BrainSpace }): string
  endSession(sessionId: string): Promise<void>
  /**
   * Who holds the task's lease (domain/task-lease.ts): a session (its id and name), a request still starting
   * (`pending`), or null. Without it a split onto an existing task always starts a session.
   */
  holderOf?(taskId: string): { sessionId: string; title: string } | { pending: string } | null
  /** Give the holding session the split's first message, resuming it when stopped (application/deliver-message.ts). */
  deliver?(sessionId: string, text: string): Promise<DeliveryOutcome>
  changed(): void
  now(): number
  log(line: string): void
  /** This cockpit's member: the new task's owner when the session's task names none. */
  me: string
  /** The task commands (application/task-commands.ts), for a split's switch to autonomous. Without them a split with one is refused. */
  handOvers?: {
    checkModeSwitch(spaceId: string, draft: { title: string; goal?: string }, req: ModeRequest): Promise<{ ok: true } | { ok: false; refusal: CommandRefusal; message?: string }>
    submit(input: { opId: string; kind: 'mode'; spaceId: string; taskId: string; switchTo: ModeRequest }): Promise<Submitted>
    withdraw(opId: string): void
  }
}

export type SplitAnswer =
  | { ok: true; command: TaskCommand }
  | { ok: false; refusal: SplitRefusal | ModeRefusal | 'unknown_session' | 'unknown_project' | 'unknown_task' | 'no_brain' | 'unknown_command' | 'undo_expired' | 'in_flight' | 'task_starting' | 'task_held_by_you' | 'task_held'; message?: string; retry?: boolean }

/** The first message of the new session: the brief, not the chat it came from. */
export function splitPrompt(input: { title: string; brief: string; fromTitle: string; taskId: string | null; existing?: boolean }): string {
  return [
    `This session was split off from the session "${input.fromTitle}". You get this brief, not that chat.`,
    input.existing ? 'The topic already had its task: continue it, starting from its journal and last handoff.' : null,
    `Topic: ${input.title}`,
    input.brief.trim(),
    input.taskId ? `Your task is ${input.taskId}: this work is recorded there.` : null,
    'Start by saying in two lines what you understood and what you will do first.',
  ].filter(Boolean).join('\n\n')
}

export function createSplitSession(deps: SplitSessionDeps) {
  const iso = (ms: number) => new Date(ms).toISOString()
  /** Operations running now: a second request with the same id is refused, not done twice. */
  const running = new Set<string>()

  const taskOf = async (brain: Pick<EmlApi, 'get'>, taskId: string) =>
    (await brain.get(`/engram/${encodeURIComponent(taskId)}`).catch(() => null)) as ({ title?: string | null; scope?: string; status?: string } & OwnedTask) | null

  return {
    async submit(input: SplitInput): Promise<SplitAnswer> {
      const existing = deps.store.get(input.opId)
      if (existing && existing.state !== 'pending') return { ok: true, command: existing }
      if (running.has(input.opId)) return { ok: false, refusal: 'in_flight' }
      running.add(input.opId)
      try {
        return await this.run(input, existing)
      } finally {
        running.delete(input.opId)
      }
    },

    /** The split's steps, each recorded once done: a retry of a split that failed part-way picks up where it stopped. */
    async run(input: SplitInput, existing: TaskCommand | undefined): Promise<SplitAnswer> {
      const facts = deps.session(input.sessionId)
      if (!facts) return { ok: false, refusal: 'unknown_session' }
      const space = deps.space(facts.spaceId)
      const brainProject = deps.brainProject(space, input.projectId)
      if (brainProject === undefined) return { ok: false, refusal: 'unknown_project' }
      const brain = deps.brain(space)
      const sourceTask = facts.taskId
      const source = sourceTask && brain ? await taskOf(brain, sourceTask) : null
      // A folder project has no brain project: the new task goes into the project of the session's task, if it has one.
      const scope = brainProject ? `project.${brainProject}` : projectScope(source?.scope)
      let existingTask: { id: string; title: string } | undefined
      if (input.existingTaskId) {
        const found = brain ? await taskOf(brain, input.existingTaskId) : null
        if (!found || (found.status !== 'planned' && found.status !== 'active')) return { ok: false, refusal: 'unknown_task' }
        existingTask = { id: input.existingTaskId, title: found.title ?? input.existingTaskId }
      }
      const handOver = input.switchTo
      if (handOver) {
        if (existingTask) return { ok: false, refusal: 'invalid', message: 'A split onto an open task keeps that task as it is: set it autonomous from the task.' }
        if (handOver.mode !== 'autonomous') return { ok: false, refusal: 'invalid', message: 'A split sets its task autonomous, now or at a time; when now starts a session with you.' }
        if (!deps.handOvers) return { ok: false, refusal: 'invalid', message: 'This cockpit cannot set a split autonomous.' }
      }
      const planned = planSplit(
        { sessionId: input.sessionId, sessionTitle: facts.title, taskId: sourceTask, taskTitle: source?.title ?? null },
        { title: input.title, brief: input.brief, relation: input.relation, when: input.when, scope, owners: ownersFor(source, deps.me), ...(existingTask ? { existing: existingTask } : {}), ...(handOver ? { handedOver: true } : {}),
          ...(input.goal ? { goal: input.goal } : {}), ...(input.priority ? { priority: input.priority } : {}), ...(input.dueDate ? { dueDate: input.dueDate } : {}) },
      )
      if (!planned.ok) return planned
      // What the switch to autonomous would refuse is refused before anything is written.
      if (handOver && !existing?.split?.createdTaskId) {
        const checked = await deps.handOvers!.checkModeSwitch(space.id, { title: input.title, goal: handOver.goal ?? input.goal }, handOver)
        if (!checked.ok) return { ok: false, refusal: checked.refusal as ModeRefusal, ...(checked.message ? { message: checked.message } : {}) }
      }
      const { plan } = planned
      if ((plan.task || plan.journal.source || plan.journal.existing) && !brain) return { ok: false, refusal: 'no_brain' }
      const promptFor = (taskId: string | null) => splitPrompt({ title: input.title.trim(), brief: input.brief, fromTitle: facts.title, taskId, existing: Boolean(existingTask) })
      // Onto a task a session holds: that session gets the brief instead of a new one, all before anything is written,
      // so a refusal leaves nothing behind and a retry with the same operation starts over.
      const holder = existingTask && plan.spawn && !existing?.split?.spawnedSessionId ? deps.holderOf?.(existingTask.id) ?? null : null
      if (holder && 'pending' in holder) return { ok: false, refusal: 'task_starting', retry: true, message: `A session is starting on "${existingTask!.title}" right now (${holder.pending}); a task has one session at a time. Try again once it runs.` }
      if (holder && holder.sessionId === input.sessionId) return { ok: false, refusal: 'task_held_by_you', retry: false, message: `This session already works on "${existingTask!.title}": carry on here.` }
      let routedTo: string | null = null
      if (holder) {
        const outcome = deps.deliver ? await deps.deliver(holder.sessionId, promptFor(existingTask!.id)) : 'refused'
        if (outcome !== 'delivered' && outcome !== 'resumed') {
          const retry = retryHelps(outcome)
          return { ok: false, refusal: 'task_held', retry, message: `"${existingTask!.title}" is held by session "${holder.title}", which cannot take the brief right now (${outcome}). A task has one session at a time: ${retry ? 'try again in a moment' : 'open that session and paste the brief'}.` }
        }
        routedTo = holder.sessionId
      }

      const started = deps.now()
      let command: TaskCommand = existing ?? {
        opId: input.opId, kind: 'split', spaceId: space.id, createdAt: iso(started), undoUntil: iso(started + SPLIT_UNDO_MS), state: 'pending',
        split: { sessionId: input.sessionId, title: input.title.trim(), relation: input.relation, when: input.when, sourceTaskId: sourceTask, createdTaskId: null, existingTaskId: existingTask?.id ?? null, spawnedSessionId: null },
      }
      const record = (patch: Partial<NonNullable<TaskCommand['split']>>, state: TaskCommand['state'] = 'pending') => {
        command = { ...command, state, split: { ...command.split!, ...patch } }
        deps.store.put(command, deps.now())
      }
      record(routedTo ? { spawnedSessionId: routedTo, routed: true } : {})
      const done = command.split!

      let createdTaskId = done.createdTaskId
      if (existingTask && plan.journal.existing && !command.split!.journaled?.existing) {
        await brain!.post(`/task/${existingTask.id}/track`, { text: plan.journal.existing })
        record({ journaled: { ...command.split!.journaled, existing: true } })
      }
      if (plan.task && !createdTaskId) {
        // its agent, named: the space's (the mode is the switch's, inside the split)
        createdTaskId = (await brain!.post('/engram/task', { ...plan.task, ...(space.agent ? { agent: space.agent } : {}) }) as { id: string }).id
        record({ createdTaskId })
      }
      if (createdTaskId && plan.originLink && !command.split!.linked) {
        await brain!.post('/relate', { source_id: createdTaskId, target_id: sourceTask, relation: 'derived_from', detection_method: 'manual', explanation: 'spun off from' })
        record({ linked: true })
      }
      if (createdTaskId && plan.journal.created && !command.split!.journaled?.created) {
        await brain!.post(`/task/${createdTaskId}/track`, { text: plan.journal.created })
        record({ journaled: { ...command.split!.journaled, created: true } })
      }
      if (plan.journal.source && sourceTask && !command.split!.journaled?.source) {
        await brain!.post(`/task/${sourceTask}/track`, { text: plan.journal.source })
        record({ journaled: { ...command.split!.journaled, source: true } })
      }
      if (handOver && createdTaskId && !command.split!.handedOver) {
        // The goal goes with it: the task the split made has none of its own.
        const handed = await deps.handOvers!.submit({ opId: innerModeSwitch(input.opId), kind: 'mode', spaceId: space.id, taskId: createdTaskId, switchTo: handOver })
        if (!handed.ok) throw new Error(handed.message ?? `its switch to autonomous was refused (${handed.refusal})`)
        record({ handedOver: true })
      }
      let spawnedSessionId = command.split!.spawnedSessionId
      const prompt = promptFor(createdTaskId ?? existingTask?.id ?? null)
      if (plan.spawn && !spawnedSessionId) {
        spawnedSessionId = deps.spawn({
          fromSessionId: input.sessionId,
          projectId: input.projectId,
          title: input.title.trim(),
          prompt,
          taskId: createdTaskId ?? existingTask?.id ?? null,
          space,
        })
      }
      record({ spawnedSessionId }, 'applied')
      deps.changed()
      deps.log(`[split] ${input.opId.slice(0, 8)} ${input.relation}/${input.when} from ${input.sessionId.slice(0, 8)}${createdTaskId ? ` task ${createdTaskId.slice(0, 8)}` : ''}${spawnedSessionId ? ` ${command.split!.routed ? 'to its session' : 'session'} ${spawnedSessionId.slice(0, 8)}` : ''}`)
      return { ok: true, command }
    },

    /** Whether this operation is a split (the undo route asks before it picks who undoes it). */
    owns(opId: string): boolean {
      return deps.store.get(opId)?.kind === 'split'
    },

    async undo(opId: string): Promise<SplitAnswer> {
      const command = deps.store.get(opId)
      if (!command || command.kind !== 'split' || !command.split || command.state === 'undone') return { ok: false, refusal: 'unknown_command' }
      if (deps.now() > Date.parse(command.undoUntil)) return { ok: false, refusal: 'undo_expired' }
      const { createdTaskId, spawnedSessionId, sourceTaskId, title, routed } = command.split
      // A session the brief went to was the task's before the split: it stays.
      if (spawnedSessionId && !routed) await deps.endSession(spawnedSessionId)
      const facts = deps.session(command.split.sessionId)
      const brain = deps.brain(deps.space(facts?.spaceId ?? null))
      if ((createdTaskId || sourceTaskId) && !brain) return { ok: false, refusal: 'no_brain' }
      if (createdTaskId) {
        await brain!.post(`/task/${createdTaskId}/track`, { status: 'invalidated', outcome: 'Split undone', text: 'The split was undone in the chat it came from.' })
      }
      if (sourceTaskId && createdTaskId) await brain!.post(`/task/${sourceTaskId}/track`, { text: `The split of ${title} was undone.` })
      deps.handOvers?.withdraw(innerModeSwitch(opId))
      const undone: TaskCommand = { ...command, state: 'undone' }
      deps.store.put(undone, deps.now())
      deps.changed()
      deps.log(`[split] ${opId.slice(0, 8)} undone`)
      return { ok: true, command: undone }
    },
  }
}

export type SplitSession = ReturnType<typeof createSplitSession>
