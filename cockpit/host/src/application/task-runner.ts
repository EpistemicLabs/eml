import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace } from '../brain-space.js'
import { MAX_RUNNING, MAX_STANDALONE, holdsSlot, isStandaloneRunnerTask, newestStart, runnerBlock } from '../domain/runner-gate.js'
import { openRunsByTask, runsOf, type RunFacts } from '../domain/runs.js'
import { approvalOf, lastStartsOf, requestOpen, type ScheduleFields } from '../domain/task-mode.js'
import { runComingAt, type ScheduleFacts } from '../domain/task-schedule.js'
import { JOB_LIMITS } from '../domain/job.js'
import { childrenOf, parentOf } from '../domain/task-relations.js'
import { taskProjectId } from '../project-registry.js'
import { CHECKPOINT_STOP } from '../domain/turn-end.js'
import { RUNNER_CONTINUED, RUNNER_STARTED } from '../domain/journal-news.js'
import type { ResumeOutcome } from './continue-session.js'
import type { StepsDone } from './steps-done.js'
import { asksSignIn } from './sign-in-gate.js'
import type { SignInGap } from '../domain/sign-in-gate.js'

/**
 * The runner (note task-system-phase-1-build-plan, M3): in every space it
 * starts the plan steps that are ready, each in a session of its own.
 *
 * A task is ready when:
 *   - it is autonomous, with a checkpoint (before · after · none) and an
 *     open request: no run on it started after its requested_at
 *     (domain/task-mode.ts). Its status is planned or active: it never goes
 *     back to planned to start again;
 *   - as a step (a sub-task), whatever its parent's status: a started step runs
 *     (decision runner-starts-steps-regardless-of-parent); a standalone task with a checkpoint needs no parent;
 *   - every task in its depends_on is resolved;
 *   - nobody is waited on, except someone outside (domain/runner-gate.ts), its switch to autonomous can no longer be undone,
 *     and its schedule has no run coming up that will start it;
 *   - no session works on it already (a worker someone started on it);
 *   - in a shared space, this cockpit's member owns it (domain/task-owner.ts):
 *     each member's cockpit starts its own member's steps;
 *   - its parent has fewer than MAX_RUNNING steps that hold a slot; standalone
 *     tasks hold at most MAX_STANDALONE per space. A slot is held by a task this
 *     cockpit runs with a session working on it, or one it just started
 *     (domain/runner-gate.ts holdsSlot).
 * The checks live in domain/runner-gate.ts, which the task board asks too, so the board names the same reason.
 * Starting it marks a planned one active; the request counts as started here
 * at once and in the brain once the session's run is written. A task with an
 * own open session (domain/own-session.ts) is not started in a new one: that
 * session gets the start prompt and a run of its own from then
 * (application/run-records.ts), which closes the request the same way. Its session gets the task
 * from its first hook: checkpoint before prepares and asks before it acts,
 * after acts and hands the result over for review, none runs to the end.
 * Ticks every interval and when a turn ended.
 */

export { MAX_RUNNING, MAX_STANDALONE }
/** The cap group of the standalone tasks with a checkpoint (steps count per parent). */
const STANDALONE = '(standalone)'

export interface TaskRunnerDeps {
  spaces: { list(): BrainSpace[] }
  brain(space: BrainSpace): Pick<EmlApi, 'get' | 'post'> | null
  /**
   * The brain as a session writes to it (brain-mcp.ts sessionWriter): a step continued in its own session is set going
   * as that session, so it is no news to it (domain/journal-news.ts). A new session sees its task first after the
   * note, so that one is written as the space's. Null when the space has no agent.
   */
  writer(space: BrainSpace, sessionId: string): Pick<EmlApi, 'post'> | null
  /** This cockpit's member (the config handle): in a shared space it starts only their steps. */
  me: string
  /** A session works on this task already (a worker started on it by hand or by a session), here or in another member's run. */
  busy?(taskId: string, runs: readonly RunFacts[]): boolean
  /** A session works on this task right now: one of this cockpit's sessions is in a turn, or another cockpit's run on it is working. */
  working?(taskId: string, runs: readonly RunFacts[]): boolean
  /**
   * Its mode switch can still be undone (nothing starts until the undo window is over), or a worker is about to start on
   * it (application/worker-task.ts, keyed on its request's time until its id is known).
   */
  held?(taskId: string, requestedAt?: string | null): boolean
  /**
   * What this cockpit's record of the task says of its schedule (domain/job.ts): the cursor, the wake-up it fired, a
   * run that waits to start. With it a time that is due and not fired yet holds the runner off too.
   */
  scheduleFacts?(taskId: string): ScheduleFacts
  /** What its agent reads first, e.g. an open question carried over when it was set autonomous. */
  brief?(taskId: string, lastRunStartedAt?: string | null): string | undefined
  /** The open question the switch to autonomous carried, for a continued session's own brief. */
  question?(taskId: string): string | undefined
  /** Start a session on the step; an error text when it cannot. */
  start(space: BrainSpace, step: RunnerStep): string | null
  /**
   * The task's own session that the step's start prompt goes to instead of a new session (domain/own-session.ts
   * sessionToContinue), or null to start one.
   */
  ownSession?(taskId: string): string | null
  /** A session of the task was continued for this request already (application/continue-session.ts continuedFor). */
  continuedFor?(taskId: string, requestedAt: string): boolean
  /** Questions an older version left on a main task's agent become their owner's (application/step-questions.ts). */
  stepQuestions: { check(space: BrainSpace, brain: Pick<EmlApi, 'get' | 'post'>): Promise<void> }
  /** After a space's steps: a main task's last step that closed goes to its agent (application/hand-backs.ts), before stepsDone asks about it. */
  handBacks?: { check(space: BrainSpace, brain: Pick<EmlApi, 'get' | 'post'>): Promise<void>; tick(): Promise<void> }
  /** After a space's steps: bring back the main tasks whose last step closed (application/steps-done.ts). */
  stepsDone?: Pick<StepsDone, 'check'>
  /**
   * Give that session the step's start prompt and start its run for this request: continued, retry next tick (it is
   * busy: nothing starts beside it), or fall back to a new session (it cannot be reached).
   */
  resume?(sessionId: string, step: RunnerStep): Promise<ResumeOutcome>
  /**
   * The sign-in check before a start (application/sign-in-gate.ts): a task whose record names servers without a
   * working sign-in does not start; its owner gets a do wait to sign in, and it starts once they are back.
   */
  signIn?: {
    gaps(space: BrainSpace, taskId: string): Promise<SignInGap[]>
    ask(brain: Pick<EmlApi, 'get' | 'post'>, taskId: string, gaps: readonly SignInGap[], fallback: string): Promise<boolean>
    clear(brain: Pick<EmlApi, 'get' | 'post'>, taskId: string): Promise<boolean>
  }
  log(line: string): void
}

/** `question`: an open question the switch to autonomous carried; a continued session reads its own brief about it (application/continue-session.ts). */
/** provider: the agent CLI the task names for its runs (brain schema 26), absent for the cockpit's default. */
export interface RunnerStep { id: string; title: string; content: string; projectId: string; checkpoint: string; brief?: string; question?: string; provider?: string }

interface Task {
  id: string
  title: string | null
  content: string
  status: string
  scope: string
  ingested_by?: string | null
  properties?: { checkpoint?: string; depends_on?: string[]; assignee_ids?: string[]; agent?: string; mode?: string; requested_at?: string; schedule?: ScheduleFields | null; waiting_on?: Record<string, string>; provider?: string }
  relations?: Array<{ source_id: string; target_id: string; relation: string }>
}

/**
 * Decision task-closing-and-continuation-rules: an agent hands finished work over for review and
 * closes a task with a checkpoint only on its owner's explicit word. Code is ready for review only
 * once it runs in the owner's cockpit, not when its PR is open or merged.
 */
export const CLOSING_RULE = 'Never close the task yourself: its owner reviews the result and closes it. Close it only when the owner explicitly tells you in this chat to close it. Code work is ready for review only once it runs in the user\'s cockpit (merged, released and installed), not when its PR is open or merged.'

/**
 * The prompt a step's session starts with (or, `continued`, the one its own session carries on with); its task, the
 * rules, how a turn ends and what happens until it is done come with its start hook. `approval`: how the session works,
 * from domain/task-mode.ts approvalOf. `ofJob`: a run for the task's schedule; `routine`: the task has repeating times,
 * and the line that names what fired carries how such a task closes (domain/run-text.ts ROUTINE_RULE), so this prompt
 * says nothing about closing.
 */
export function stepPrompt(step: { id: string; title: string; content: string; brief?: string; startedBy?: string; ofJob?: boolean; routine?: boolean; continued?: boolean }, approval: string): string {
  const how = approval === 'before'
    ? `Autonomy level 1: plan first, ask before acting. ${CHECKPOINT_STOP.before}`
    : approval === 'after'
      ? `Autonomy level 2: act, then ask for review. ${CHECKPOINT_STOP.after}`
      : step.ofJob
        ? 'Autonomy level 3: run on its own. Do this run to the end on your own; ask only when you cannot go on.'
        : 'Autonomy level 3: run on its own. Do the task to the end on your own and close it; ask only when you cannot go on.'
  const reviewed = approval === 'before' || approval === 'after'
  return [
    // A session that already works on the task (domain/own-session.ts) carries on; any other one starts on it.
    step.continued
      ? `The owner set "${step.title}" (task ${step.id}) autonomous: carry on with it on your own from where this conversation stands.`
      : `${step.startedBy ?? 'The task runner'} started you for "${step.title}" (task ${step.id}).`,
    ...(step.brief ? [step.brief] : []),
    step.content,
    '',
    how,
    ...(step.routine ? []
      : reviewed ? [CLOSING_RULE, 'Closing, once the owner told you to: eml_track_task with status resolved and the outcome.']
        : ['Closing means eml_track_task with status resolved and the outcome.']),
  ].join('\n')
}

export interface TaskRunner {
  tick(): Promise<void>
  /** When this runner last started the task (epoch ms), or null: its slot counts from then, before its run is in the brain. */
  startedAt(taskId: string): number | null
  /** Ticks every `ms`; returns the stop. */
  every(ms: number): () => void
}

export function createTaskRunner(deps: TaskRunnerDeps): TaskRunner {
  let running: Promise<void> | null = null
  /** Per task, the request this runner started a session for: once, even before the session's run is in the brain. */
  const startedFor = new Map<string, string>()
  /** Per task, when this runner started its session. */
  const startedAt = new Map<string, number>()
  const requestOf = (t: Task) => t.properties?.requested_at ?? `planned:${t.id}`

  const runSpace = async (space: BrainSpace, brain: Pick<EmlApi, 'get' | 'post'>) => {
    const tasks = new Map<string, Promise<Task | null>>()
    const get = (id: string) => {
      if (!tasks.has(id)) tasks.set(id, (brain.get(`/engram/${id}`, { with_relations: 'true' }) as Promise<Task>).catch(() => null))
      return tasks.get(id)!
    }
    // A start request starts an autonomous task whatever its status (domain/task-mode.ts): planned and active ones are candidates.
    const [planned, active] = await Promise.all(['planned', 'active'].map((status) => brain.get('/list', { type: 'task', status, limit: 200 }) as Promise<{ engrams?: Task[] }>))
    const listed = { engrams: [...(planned.engrams ?? []), ...(active.engrams ?? [])] }
    const lastStarts = lastStartsOf(((await brain.get('/object/run', { latest: 'true' }).catch(() => ({ objects: [] }))) as { objects?: Array<Record<string, unknown>> }).objects ?? [])
    // The space's open runs, read once per tick: a working run of another member's session holds its task (domain/runs.ts).
    const runs = openRunsByTask(runsOf(((await brain.get('/object/run').catch(() => ({ objects: [] }))) as { objects?: Array<Record<string, unknown>> }).objects ?? []))
    // A request counts as started once a session was continued for it, as the ledger keeps it, before its run is written.
    const continued = (t: Task) => Boolean(t.properties?.requested_at && deps.continuedFor?.(t.id, t.properties.requested_at))
    const candidates = (listed.engrams ?? []).filter((t) => requestOpen(t, lastStarts.get(t.id) ?? null) && startedFor.get(t.id) !== requestOf(t) && !continued(t))
    const started = new Map<string, number>()
    const now = Date.now()
    // A task holds a slot while an agent works on it for this cockpit (domain/runner-gate.ts), as the board counts it.
    const slotHeld = (t: Task) => holdsSlot(t, {
      working: deps.working?.(t.id, runs.get(t.id) ?? []) ?? false,
      startedAt: newestStart(startedAt.get(t.id), lastStarts.get(t.id)),
    }, { shared: space.shared, me: deps.me, now })
    for (const candidate of candidates) {
      let step = await get(candidate.id)
      if (!step || !requestOpen(step, lastStarts.get(step.id) ?? null)) continue
      // It waits for a sign-in the check asked for: once the sign-ins are back the wait comes off and it starts, also
      // when its owner signed in without marking the ask done.
      if (deps.signIn && asksSignIn(step.properties)) {
        try {
          if ((await deps.signIn.gaps(space, step.id)).length > 0) continue
          await deps.signIn.clear(brain, step.id)
          step = await brain.get(`/engram/${step.id}`, { with_relations: 'true' }) as Task
          tasks.set(step.id, Promise.resolve(step))
        } catch (err) {
          deps.log(`[runner] step ${step.id.slice(0, 8)}: its sign-ins could not be checked: ${(err as Error).message}`)
          continue
        }
      }
      const parentId = parentOf(step)
      // A standalone autonomous task runs on its own; its cap is per space.
      const group = parentId ?? STANDALONE
      const parent = parentId ? await get(parentId) : undefined
      if (!started.has(group)) {
        if (parent) {
          const siblings = await Promise.all(childrenOf(parent).map(get))
          started.set(group, siblings.filter((s): s is Task => s !== null && slotHeld(s)).length)
        } else if (!parentId) {
          const running = await brain.get('/list', { type: 'task', status: 'active', with_parent: 'true', limit: 500 }).catch(() => ({ engrams: [] })) as { engrams?: Array<Task & { parent_id?: string | null }> }
          started.set(group, (running.engrams ?? []).filter((t) => isStandaloneRunnerTask(t) && slotHeld(t)).length)
        }
      }
      const dependsOn = step.properties?.depends_on ?? []
      const block = runnerBlock({
        task: step,
        ...(parentId ? { parentId } : {}),
        deps: await Promise.all(dependsOn.map(async (id) => ({ id, task: await get(id) }))),
        running: started.get(group) ?? 0,
        shared: space.shared, me: deps.me,
        lastRunStartedAt: lastStarts.get(step.id) ?? null,
        busy: deps.busy?.(step.id, runs.get(step.id) ?? []), held: deps.held?.(step.id, step.properties?.requested_at ?? null),
        // Its schedule starts it at its time: one ahead, one due now, or a run that waits to start (domain/task-schedule.ts).
        scheduled: Boolean(runComingAt(step.properties?.schedule, deps.scheduleFacts?.(step.id) ?? {}, Date.now(), JOB_LIMITS.lateLimitMs)),
      })
      if (block?.kind === 'no_project') deps.log(`[runner] step ${step.id.slice(0, 8)} has no project to run in (scope ${step.scope})`)
      if (block) continue
      // The servers its record names need a working sign-in: without one it does not start, and its owner is asked.
      try {
        const gaps = await deps.signIn?.gaps(space, step.id) ?? []
        if (gaps.length > 0) {
          await deps.signIn!.ask(brain, step.id, gaps, deps.me)
          deps.log(`[runner] step ${step.id.slice(0, 8)} not started: no working sign-in for ${gaps.map((g) => g.server).join(', ')}; its owner is asked`)
          continue
        }
      } catch (err) {
        deps.log(`[runner] step ${step.id.slice(0, 8)} not started: its sign-ins could not be checked: ${(err as Error).message}`)
        continue
      }
      const title = step.title ?? step.id
      const brief = deps.brief?.(step.id, lastStarts.get(step.id) ?? null)
      const question = deps.question?.(step.id)
      const runnerStep: RunnerStep = { id: step.id, title, content: step.content, projectId: taskProjectId(step.scope)!, checkpoint: approvalOf(step), ...(brief ? { brief } : {}), ...(question ? { question } : {}), ...(step.properties?.provider ? { provider: step.properties.provider } : {}) }
      // The task's own session carries on with the start prompt; one that does not take it falls back to a new session.
      const own = deps.resume ? deps.ownSession?.(step.id) ?? null : null
      let resumed: ResumeOutcome | null = null
      try {
        resumed = own ? await deps.resume!(own, runnerStep) : null
      } catch (err) {
        // A delivery that throws leaves this task for the next tick; the other candidates still run.
        deps.log(`[runner] step ${step.id.slice(0, 8)} not continued in session ${own!.slice(0, 8)}: ${(err as Error).message}`)
        continue
      }
      if (resumed && resumed.kind !== 'continued') deps.log(`[runner] step ${step.id.slice(0, 8)} not continued in session ${own!.slice(0, 8)}: ${resumed.why}`)
      if (resumed?.kind === 'retry') continue
      const continued = resumed?.kind === 'continued'
      const problem = continued ? null : deps.start(space, runnerStep)
      if (problem) {
        deps.log(`[runner] step ${step.id.slice(0, 8)} not started: ${problem}`)
        continue
      }
      // Its run is written once the session runs (application/run-records.ts); until then this request counts as started here.
      startedFor.set(step.id, requestOf(step))
      startedAt.set(step.id, Date.now())
      const writer = (continued && own ? deps.writer(space, own) : null) ?? brain
      await writer.post(`/task/${step.id}/track`, { ...(step.status === 'planned' ? { status: 'active' } : {}), text: continued ? RUNNER_CONTINUED : RUNNER_STARTED, kind: 'started' })
      started.set(group, started.get(group)! + 1)
      deps.log(`[runner] ${continued ? `continued step ${step.id.slice(0, 8)} in session ${own!.slice(0, 8)}` : `started step ${step.id.slice(0, 8)}`} (approval ${approvalOf(step)})`)
    }
    await deps.stepQuestions.check(space, brain)
    await deps.handBacks?.check(space, brain)
    void deps.handBacks?.tick()
    await deps.stepsDone?.check(space, brain)
  }

  const tickOnce = async () => {
    for (const space of deps.spaces.list()) {
      const brain = deps.brain(space)
      if (!brain) continue
      try {
        await runSpace(space, brain)
      } catch (err) {
        deps.log(`[runner] ${space.name}: ${(err as Error).message}`)
      }
    }
  }

  const runner: TaskRunner = {
    startedAt: (taskId) => startedAt.get(taskId) ?? null,
    // One tick at a time: a tick asked for while one runs waits for it, then runs once.
    async tick() {
      while (running) await running
      running = tickOnce().finally(() => { running = null })
      return running
    },
    every(ms) {
      const timer = setInterval(() => { void runner.tick() }, ms)
      timer.unref?.()
      return () => clearInterval(timer)
    },
  }
  return runner
}
