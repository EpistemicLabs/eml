import { EmlApiError } from '../http-client'

/**
 * Tool handler wrapper (v0.9-PROPOSAL §6.4 "Error handling — two channels").
 *
 * - Backend errors (e.g. 401/500) → `isError: true` with a message for the
 *   LLM (ideally phrased so the model can self-correct).
 * - Protocol errors (malformed request, unknown tool) are left to the SDK.
 *
 * The CallToolResult type comes from the SDK; we just return the plain object —
 * no type assertion needed (registerTool handles that).
 */
/**
 * v0.20: an engram's rev is for the cockpit and the sync (base_rev); agents
 * stay last-write-wins, so tool output leaves it out (decision
 * engram-revision-counter). Only an engram's: the holder has a type and a
 * scope — a rev key in a user's own metadata stays.
 */
function withoutRev(this: unknown, key: string, value: unknown): unknown {
  if (key !== 'rev' || !this || typeof this !== 'object') return value
  const holder = this as Record<string, unknown>
  return typeof holder.type === 'string' && typeof holder.scope === 'string' ? undefined : value
}

export async function callTool<T>(
  fn: () => Promise<T>,
  // v0.10.9: optional prefix prepended to a successful result's rendered text
  // (the write tools use it to surface the potential_conflicts banner).
  opts?: { prefix?: (result: T) => string | null },
): Promise<{
  content: Array<{ type: 'text', text: string }>
  isError?: boolean
}> {
  try {
    const result = await fn()
    const pre = opts?.prefix?.(result)
    const body = JSON.stringify(result, withoutRev, 2)
    return { content: [{ type: 'text', text: pre ? `${pre}\n\n${body}` : body }] }
  } catch (err: unknown) {
    if (err instanceof EmlApiError) {
      return {
        isError: true,
        content: [{
          type: 'text',
          text: `EML API error (HTTP ${err.status}): ${err.message}`,
        }],
      }
    }
    const e = err as Error
    return {
      isError: true,
      content: [{ type: 'text', text: `Tool execution failed: ${e.message}` }],
    }
  }
}

// v0.10.9: write-time conflict guardrail rendering. The store response may carry an
// advisory `potential_conflicts` array (see core findPotentialConflicts). When present,
// the write tools prepend a banner so the resolve instruction reaches the agent at the
// exact moment of the write. Confidence escalation: a near-identical candidate (coverage
// ≥ ESCALATION) gets sharper wording. Advisory only — the write already succeeded.
export const CONFLICT_ESCALATION_COVERAGE = 0.8

interface ConflictCandidateView {
  id: string
  type: string
  title: string | null
  gist: string
  coverage: number
  /** conflict-detection (phase 1): same title as the written engram, no edge between the pair yet. */
  lineage?: boolean
}

export function conflictBanner(result: unknown): string | null {
  const r = result as { type?: string, potential_conflicts?: ConflictCandidateView[] } | null
  const pc = r?.potential_conflicts
  if (!pc || pc.length === 0) return null

  const top = Math.max(...pc.map(c => c.coverage))
  const header = top >= CONFLICT_ESCALATION_COVERAGE
    ? `⚠ active engram${pc.length > 1 ? 's' : ''} with high word overlap exist${pc.length > 1 ? '' : 's'} — check whether one already covers this before continuing.`
    : `⚠ ${pc.length} possibly conflicting/duplicate active engram${pc.length > 1 ? 's' : ''} found (advisory).`

  const lines = pc.map(c =>
    `  • [${c.type}] ${c.title ?? '(no title)'} · ${c.id.slice(0, 8)} · ${Math.round(c.coverage * 100)} % word overlap${c.lineage ? ' · same title — check the lineage link' : ''} — ${c.gist.slice(0, 120)}`,
  )

  // v0.19: the resolve options follow the lifecycle of both sides — the call
  // proposed for a candidate must be one the server accepts for that pair.
  // An event is corrected, a status is versioned by set_status, a task is
  // replaced only by a task (eml_track_task supersedes), and a task write
  // supersedes no other type.
  const relate = 'relate (eml_relate contradicts | related_to) / dismiss (record it: eml_relate distinct_from, explanation = why they are distinct).'
  const ids = (cs: ConflictCandidateView[]) => cs.map(c => c.id.slice(0, 8)).join(', ')
  const ofType = (t: string) => pc.filter(c => c.type === t)
  const written = r?.type
  let evaluate: string
  if (written === 'event') {
    evaluate = 'Evaluate each before continuing: the same occurrence (this write is a duplicate: eml_update(<new id>, status=invalidated)) / ' +
      'a different one (relate: eml_relate related_to, or dismiss (record it: eml_relate distinct_from, explanation = why they are distinct)).'
  } else if (written === 'status') {
    evaluate = `Evaluate each before continuing: the previous status is already superseded by this write; another engram saying the same → ${relate}`
  } else if (written === 'task') {
    const tasks = ofType('task')
    const others = pc.filter(c => c.type !== 'task')
    evaluate = tasks.length > 0
      ? 'Evaluate each before continuing: supersede (this task replaces it: eml_track_task(<new id>, supersedes=[<old id>]); ' +
        `its bound decisions and notes move along) / ${relate}`
      : `Evaluate each before continuing: ${relate}`
    if (tasks.length > 0 && others.length > 0) evaluate += ` ${ids(others)}: not replaced by a task — ${relate}`
  } else {
    const tasks = ofType('task')
    const statuses = ofType('status')
    const events = ofType('event')
    const supersedable = pc.length - tasks.length - statuses.length - events.length
    evaluate = supersedable > 0 && written !== 'log'
      ? 'Evaluate each before continuing: supersede (the new one replaces it: eml_update(<new id>, supersedes=[<old id>])) / ' +
        `merge (eml_update content of one, invalidate the other) / ${relate}`
      : `Evaluate each before continuing: ${relate}`
    if (tasks.length > 0) evaluate += ` ${ids(tasks)}: a task, not superseded by this write — close it with eml_track_task (resolved or invalidated) if it is done, else relate.`
    if (statuses.length > 0) evaluate += ` ${ids(statuses)}: a status, replaced only by the next eml_set_status in its scope.`
    if (events.length > 0) evaluate += ` ${ids(events)}: an event, corrected and never superseded.`
  }
  return [header, ...lines, evaluate].join('\n')
}

// v0.14: filing into a CLOSED subject is allowed (late filing) — the server flags it
// as `closed_subjects` on the write response. Surface it so the agent notices when it
// meant an active strand (then fix via eml_update subjects, or reopen the subject).
export function closedSubjectBanner(result: unknown): string | null {
  const closed = (result as { closed_subjects?: string[] } | null)?.closed_subjects
  if (!closed || closed.length === 0) return null
  return `ℹ filed into closed subject${closed.length > 1 ? 's' : ''} ${closed.join(', ')} — fine for late filing; ` +
    'if the strand is ongoing again, reopen it via eml_update_object(object=subject, id=<subject id>, status=active).'
}

// v0.14 Cluster C: `[[targets]]` in content that resolved to no engram. Surfaced
// as a line (parallel to closed_subjects) so the agent notices a broken link — the
// edge was NOT drawn, and add-only means it won't retry unless the link resolves later.
export function unresolvedLinksBanner(result: unknown): string | null {
  const links = (result as { unresolved_links?: string[] } | null)?.unresolved_links
  if (!links || links.length === 0) return null
  return `ℹ unresolved wikilink${links.length > 1 ? 's' : ''} ${links.map(l => `[[${l}]]`).join(' ')} — no edge drawn; ` +
    'create the target (or fix the title/id) then re-save to link it.'
}

// v0.15: superseding a parent task does not cascade — its open sub-tasks stay open
// and the server lists them as `open_subtasks`. Surface them so the agent moves each
// to the successor (eml_track_task parent_id) or closes it.
export function openSubtasksBanner(result: unknown): string | null {
  const subs = (result as { open_subtasks?: Array<{ parent_id: string, id: string, title: string | null }> } | null)?.open_subtasks
  if (!subs || subs.length === 0) return null
  return [
    `⚠ ${subs.length} open sub-task${subs.length > 1 ? 's' : ''} of the superseded task stay${subs.length > 1 ? '' : 's'} open:`,
    ...subs.map(s => `  • ${s.title ?? '(no title)'} · ${s.id}`),
    'Move each to the successor (eml_track_task(<sub-task id>, parent_id=<new task id>)) or close it.',
  ].join('\n')
}

// v0.19 set_status: what the scope's status tracks, or a nudge to set it (only
// project and entity scopes have an object to hold it).
export function statusTracksBanner(result: unknown): string | null {
  const r = result as { type?: string, scope?: string, previous_state?: string | null, properties?: { state?: string }, status_tracks?: string | null, status_tracks_missing?: boolean } | null
  if (!r || r.type !== 'status') return null
  const lines = [`status ${r.previous_state ?? '(first)'} → ${r.properties?.state ?? '?'}${r.previous_state === r.properties?.state ? ' (state unchanged)' : ''}`]
  if (r.status_tracks) lines.push(`this scope's status tracks: ${r.status_tracks}`)
  if (r.status_tracks_missing) {
    const [object, id] = (r.scope ?? '').split('.')
    lines.push(`ℹ ${r.scope} has no status_tracks yet — what is its status about? Set it with eml_update_object(object=${object}, id=${id}, status_tracks=…).`)
  }
  return lines.join('\n')
}

// v0.19 track_task: what closed with the task, what was kept, what a reopen can bring back.
export function boundItemsBanner(result: unknown): string | null {
  type Item = { id: string, type: string, title: string | null, status: string }
  const r = result as { closed_with_task?: Item[], kept?: Item[], reopen_candidates?: Item[] } | null
  if (!r) return null
  const show = (i: Item) => `  • ${i.type} ${i.title ?? '(no title)'} · ${i.id}`
  const parts: string[] = []
  if (r.closed_with_task?.length) parts.push(['closed with the task:', ...r.closed_with_task.map(show)].join('\n'))
  if (r.kept?.length) parts.push(['kept as standing:', ...r.kept.map(show)].join('\n'))
  if (r.reopen_candidates?.length) {
    const items = r.reopen_candidates.filter(i => i.type !== 'task')
    const subs = r.reopen_candidates.filter(i => i.type === 'task')
    if (items.length) parts.push(['closed with the task before — reactivate the ones that hold again with eml_update(id, status=active):', ...items.map(show)].join('\n'))
    if (subs.length) parts.push(['sub-tasks invalidated with it before — reopen the ones that are still work with eml_track_task(id, status=planned, text):', ...subs.map(show)].join('\n'))
  }
  return parts.length > 0 ? parts.join('\n\n') : null
}

/** v0.14: all write-response banners (conflicts + closed subjects + unresolved links + v0.15 open sub-tasks + v0.19 status / bound items), in that order. */
export function writeBanner(result: unknown): string | null {
  const parts = [statusTracksBanner(result), conflictBanner(result), closedSubjectBanner(result), unresolvedLinksBanner(result), openSubtasksBanner(result), boundItemsBanner(result)]
    .filter((p): p is string => p !== null)
  return parts.length > 0 ? parts.join('\n\n') : null
}

/** The owner the server set on a task created without one (POST /engram/task owner_set): say so, so the agent can pass it on. */
export function ownerSetBanner(result: unknown): string | null {
  const set = (result as { owner_set?: { assignee_ids?: string[], from?: string } } | null)?.owner_set
  if (!set?.assignee_ids?.length) return null
  const whose = set.from === 'parent' ? 'the parent task\'s owner' : 'the person you work for'
  return `Owner set to ${set.assignee_ids.join(', ')} (${whose}): the task had no assignee_ids. Another owner → eml_track_task assignee_ids.`
}

/**
 * A task half handed to an agent: a checkpoint without a delegate, or a delegate without a
 * checkpoint. The runner starts a task only with both, so say what is missing.
 */
export function handOverBanner(args: { delegate?: string; checkpoint?: string }): string | null {
  if (args.checkpoint && !args.delegate) {
    return `⚠ checkpoint ${args.checkpoint} is set but no delegate: no agent will start this task. If an agent should do it, set delegate (eml_track_task delegate=<agent>); the owner stays in assignee_ids.`
  }
  if (args.delegate && !args.checkpoint) {
    return `⚠ delegate ${args.delegate} is set but no checkpoint: the task is not handed over, and the runner will not start it. Set checkpoint (after by default, before when the plan needs the user's OK) with eml_track_task.`
  }
  return null
}

/** A goal whose last words are a PR opened or merged, e.g. "tests green; PR open against alpha" or "merged to alpha". */
const ENDS_AT_PR = /(?:\b(?:PR|pull request)s?\s+(?:is\s+|are\s+)?(?:open|opened|up)|\bmerged)(?:\s+(?:against|into|in|to|on)\s+[\w./-]+)?$/i

/**
 * Decision task-closing-and-continuation-rules: a task with a checkpoint is done once its owner has
 * reviewed the result where it runs, not when its PR is open or merged. A goal that stops at the PR
 * lets an agent meet it and close early, so say how to extend it.
 */
export function goalBanner(args: { goal?: string | null; checkpoint?: string | null }): string | null {
  if (!args.goal || (args.checkpoint !== 'before' && args.checkpoint !== 'after')) return null
  const goal = args.goal.trim().replace(/[.!;,\s]+$/, '')
  const end = goal.match(ENDS_AT_PR)
  if (!end) return null
  return `⚠ goal ends at "${end[0]}", but checkpoint ${args.checkpoint} means the owner reviews the result before the task is done: an open or merged PR does not run anywhere yet. Extend the goal (eml_track_task goal): "${goal}, it runs in the owner's cockpit and they have reviewed it there."`
}

/** A task as GET /engram/:id returns it, as far as the hand-over needs it. */
export interface TaskLike {
  status?: string
  /** schedule: the task's own field; delegation.schedule: where a server of an older brain schema keeps it. */
  properties?: { delegate?: string; checkpoint?: string; delegation?: { requested_at?: string; schedule?: unknown }; schedule?: unknown }
}

/**
 * v0.23: an agent that gives an open task a delegate and a checkpoint hands it over, as the owner's
 * "Delegate now" does: the delegation then carries requested_at (now), and the runner starts it. Only
 * when the call completes the pair (the task did not have both before), the task has no schedule and no
 * open request yet. Returns the delegation to write instead of the flat fields, or null to write them as given.
 */
export function handOver(before: TaskLike | null, args: { delegate?: unknown; checkpoint?: unknown }, now = new Date()): Record<string, unknown> | null {
  if (!before || (before.status !== 'planned' && before.status !== 'active')) return null
  const old = before.properties ?? {}
  const agent = args.delegate !== undefined ? args.delegate : old.delegate
  const checkpoint = args.checkpoint !== undefined ? args.checkpoint : old.checkpoint
  if (typeof agent !== 'string' || agent === '' || typeof checkpoint !== 'string') return null
  if (old.delegate && old.checkpoint && old.delegate === agent) return null
  // a task with a schedule runs at its times, so it is never handed over here; this client may talk to a server that
  // keeps the schedule in the delegation
  if ((old.schedule ?? old.delegation?.schedule) !== undefined) return null
  if (old.delegate === agent && old.delegation?.requested_at !== undefined) return null
  return { agent, checkpoint, requested_at: now.toISOString() }
}

/**
 * eml_track_task start=true: a new request on an open task, so the runner starts its agent again — for a task an agent
 * already ran on, whose earlier request a run closed (an agent hands out work as a task, never as a session; decision
 * agents-start-tasks-not-sessions). It needs a delegate and a checkpoint (given or on the task) and no schedule: a
 * task with a schedule runs at its times. Returns the delegation to write, or the reason it cannot start.
 */
export function startRequest(before: TaskLike | null, args: { delegate?: unknown; checkpoint?: unknown }, now = new Date()): Record<string, unknown> | { error: string } {
  if (!before) return { error: 'start: the task was not found' }
  if (before.status !== 'planned' && before.status !== 'active') return { error: 'start: the task is closed; reopen it first (status active, with text)' }
  const old = before.properties ?? {}
  const agent = args.delegate !== undefined ? args.delegate : old.delegate
  const checkpoint = args.checkpoint !== undefined ? args.checkpoint : old.checkpoint
  if (typeof agent !== 'string' || agent === '') return { error: 'start: the task has no delegate; give one (delegate, an agent handle)' }
  if (typeof checkpoint !== 'string') return { error: 'start: the task has no checkpoint; give one (before · after · none)' }
  if ((old.schedule ?? old.delegation?.schedule) !== undefined) return { error: 'start: the task has a schedule and runs at its times' }
  return { agent, checkpoint, requested_at: now.toISOString() }
}
