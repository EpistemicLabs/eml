import { TASK_OPEN_STATUSES, type StoredEngram, type EngramStatus, type OpenSubtask, type BoundItem } from '../types'
import { validateNoTemplateLeak } from '../validate'
import { validateFields, normalizeAssignees, unknownFieldsError, isBlank } from '../fields'
import { mirrorTaskState, settleTaskMode, applyPatch } from '../task-state'
import { appendEntry, bumpRev, noteInput, type Entry } from '../entries'
import { scheduleText, type Change } from '../changes'
import { reindexEngram } from '../write/insert'
import { TRACK_TASK_KEYS, type TrackTaskInput } from '../engrams'
import { validateScope } from '../write/scope'
import { planSupersedes, applySupersedes, liveSuccessorOf, assertNoLiveSuccessor } from '../write/supersede'
import { normalizeAndValidateTags, normalizeAndValidateSubjects, tagsOf, subjectsOf, replaceEngramTags, replaceEngramSubjects, sameSet } from '../write/tags-subjects'
import { materializeWikilinks } from '../write/wikilinks'
import { assertPartOf, linkPartOf, parentOf, openSubtasksOf, appendTaskChange, closeBoundItems } from '../write/task-binding'
import { CALL_KEYS, unknownKeys } from '../contract/calls'
import { TASK_TRACK_STATUSES } from '../contract/values'
import { CommandError, assertBaseRev, checkBaseRev, inputObject, requireText, type CommandContext, type CommandModule } from './types'

/** task.track — the /task/:id/track body plus the task's id; base_rev is an optional precondition (cockpit, sync; not MCP). */
export type TaskTrackInput = TrackTaskInput & { id: string, base_rev?: number }

/** task.track — everything that happens to an existing task. Was EngramStore.trackTask. */
export const taskTrack: CommandModule<TaskTrackInput, StoredEngram> = {
  name: 'task.track',
  validate(input) {
    const o = inputObject('task.track', input)
    requireText(o, 'id', 'Invalid engram: id is required (the task).')
    checkBaseRev(o)
    return o as unknown as TaskTrackInput
  },
  apply(ctx, input) {
    const { id, base_rev, ...track } = input
    assertBaseRev(ctx, id, base_rev)
    const r = trackTask(ctx, id, track)
    if (!r) throw new CommandError('NOT_FOUND', `task ${id} not found — give its full id, or the first 8 characters or more of it`)
    return r
  },
}

/**
 * v0.19: everything that happens to an existing task — progress, stage, start,
 * close, reopen, edits. `text` becomes a note entry; every field change gets
 * a change entry. Rules: text is required for progress (a call with nothing
 * else), a stage or status change, closing, reopening and a content rewrite;
 * closing needs an outcome and an open task (closed → closed is reopen +
 * close); bound decisions and notes close with the task unless kept (an
 * absent `keep` with bound items errors with their list); a parent can't be
 * closed while a sub-task is open. `supersedes` replaces other open tasks by this one (their
 * bound items move here); `scope` moves the task. Returns null for an
 * unknown id.
 */
function trackTask(ctx: CommandContext, id: string, input: TrackTaskInput): StoredEngram | null {
  const { db, stamp } = ctx
  const existing = db.prepare('SELECT * FROM engrams WHERE id = ?').get(id) as any
  if (!existing) return null
  if (existing.type !== 'task') throw new Error(`Invalid engram: ${id} is a ${existing.type}, not a task — use eml_update.`)

  const unknown = unknownKeys(input, CALL_KEYS['task.track'])
  if (unknown.length > 0) throw unknownFieldsError('task', unknown, [...TRACK_TASK_KEYS])

  const old = existing.properties ? JSON.parse(existing.properties) : {}
  const text = typeof input.text === 'string' && input.text.trim() !== '' ? input.text : undefined
  const wasOpen = (TASK_OPEN_STATUSES as readonly string[]).includes(existing.status)
  const newStatus: EngramStatus = input.status ?? existing.status
  if (input.status !== undefined && !(TASK_TRACK_STATUSES as readonly string[]).includes(input.status)) {
    throw new Error('Invalid engram: a task\'s status is planned, active, resolved or invalidated (superseded comes from eml_create_task supersedes).')
  }
  const statusChanged = newStatus !== existing.status
  const closing = statusChanged && (newStatus === 'resolved' || newStatus === 'invalidated')
  const reopening = statusChanged && !wasOpen && (newStatus === 'planned' || newStatus === 'active')
  if (existing.status === 'superseded' && statusChanged) {
    throw new Error('Invalid engram: a superseded task stays superseded — continue on its successor.')
  }
  // a closed task replaced by another one reopens only once its successor is invalidated
  if (reopening) assertNoLiveSuccessor(ctx, id)
  // closed → closed is not a close: the outcome changes by reopening and closing
  // again (both in the journal). The current status repeated without an outcome
  // is a no-op. Checked before the field rules, so the answer names the state.
  const closesAgain = input.status !== undefined && !wasOpen && existing.status !== 'superseded'
    && (input.status === 'resolved' || input.status === 'invalidated')
    && (input.status !== existing.status || input.outcome !== undefined)
  if (closesAgain) {
    throw new Error(`Invalid engram: task ${id} is already ${existing.status} — to change how it ended, reopen it (status planned or active) and close it again.`)
  }
  const supersedePlan = planSupersedes(ctx, [...new Set(input.supersedes ?? [])], { id, type: 'task', status: newStatus, parentId: input.parent_id })
  if (input.scope !== undefined && input.scope !== existing.scope) validateScope(ctx, input.scope)

  // the typed fields this call sets (null clears an optional one)
  const fieldPatch: Record<string, unknown> = {}
  for (const k of ['intent', 'context', 'priority', 'assignee_ids', 'due_date', 'blockers', 'stage', 'depends_on', 'checkpoint', 'waiting_on', 'goal', 'agent', 'mode', 'requested_at', 'display_title', 'schedule', 'waits', 'provider'] as const) {
    if (input[k] !== undefined) fieldPatch[k] = input[k]
  }
  if (input.outcome !== undefined) fieldPatch.outcome = input.outcome
  validateFields('task', fieldPatch, 'update')
  // an empty assignee list is no assignee: [] clears like null
  if (Array.isArray(fieldPatch.assignee_ids)) {
    normalizeAssignees(fieldPatch)
    if (fieldPatch.assignee_ids === undefined) fieldPatch.assignee_ids = null
  }
  if (input.start !== undefined && typeof input.start !== 'boolean') throw new Error('Invalid engram: start is true or false.')
  // v0.28: a closed task waits on nobody, and a reopened one starts without the waits it had —
  // core clears them on close and reopen; a reopen may name new ones in the same call
  if (closing || reopening) {
    const named = fieldPatch.waits !== undefined || fieldPatch.waiting_on !== undefined
    if (closing && named && fieldPatch.waits !== null && fieldPatch.waiting_on !== null) {
      throw new Error('Invalid engram: a closed task waits on nobody — leave waits out when closing it.')
    }
    if (!named) fieldPatch.waits = null
  }
  // v0.23: waiting_on ↔ waits stay in step; v0.27: agent, mode, checkpoint and the start request settle together
  mirrorTaskState(old, fieldPatch)
  if (input.start === true && !(TASK_OPEN_STATUSES as readonly string[]).includes(newStatus)) {
    throw new Error('Invalid engram: start — the task is closed; reopen it first (status active, with text).')
  }
  settleTaskMode(old, fieldPatch, { at: stamp.at, create: false, start: input.start === true })

  const stageChanged = input.stage !== undefined && (input.stage ?? undefined) !== old.stage
  const contentChanged = input.content !== undefined && input.content !== existing.content
  if (!text && (input.kind !== undefined || input.how !== undefined || input.data !== undefined)) {
    throw new Error('Invalid engram: kind, how and data describe the note text writes — pass them with text.')
  }
  const NOTE_PARTS = ['text', 'kind', 'how', 'data']
  const nothing = Object.keys(input).filter(k => !NOTE_PARTS.includes(k) && (input as unknown as Record<string, unknown>)[k] !== undefined).length === 0
  if (nothing && !text) throw new Error('Invalid engram: nothing to track — pass text (progress) or a field to change.')
  const needsText = stageChanged || closing || reopening || contentChanged
  if (needsText && !text) {
    const what = closing ? 'closing' : reopening ? 'reopening' : stageChanged ? 'a stage change' : 'a content rewrite'
    throw new Error(`Invalid engram: ${what} needs text — what happened and why (no date, entries are timestamped).`)
  }

  // stage frozen while closed (thaws on reopen)
  const staysClosed = !wasOpen && !(TASK_OPEN_STATUSES as readonly string[]).includes(newStatus)
  if (staysClosed && stageChanged) throw new Error('Invalid engram: stage is frozen while a task is closed — reopen it first.')
  if (input.outcome !== undefined && !closing) {
    throw new Error('Invalid engram: outcome is set when the task closes (status resolved or invalidated).')
  }
  if (closing && isBlank(input.outcome)) {
    throw new Error('Invalid engram: closing a task needs an outcome — one line, shown in task lists.')
  }
  if (input.keep !== undefined && !closing) throw new Error('Invalid engram: keep is only for closing a task.')
  if (closing) {
    const open = openSubtasksOf(ctx, id)
    if (open.length > 0) {
      throw new Error(`Invalid engram: task ${id} has open sub-tasks: ${open.map(c => `${c.id} ${c.title ?? '(no title)'}`).join(', ')} — close each or move it (eml_track_task(<sub-task id>, parent_id=…)) first.`)
    }
  }
  if (closing) {
    const bound = ctx.store.boundItems(id)
    if (bound.length > 0 && input.keep === undefined) {
      throw new Error(
        `Invalid engram: ${bound.length} ${bound.length > 1 ? 'items are' : 'item is'} bound to this task and close${bound.length > 1 ? '' : 's'} with it: ` +
        bound.map(b => `${b.type} ${b.title ?? '(no title)'} (${b.id})`).join('; ') + '. ' +
        'Pass keep=[ids] for the ones a later task outside this one has to follow (they become standing; say why in text), or keep=[] to close them all.',
      )
    }
    const unknownKeep = (input.keep ?? []).filter(k => !bound.some(b => b.id === k))
    if (unknownKeep.length > 0) throw new Error(`Invalid engram: keep ${unknownKeep.join(', ')} — not bound to this task.`)
  }
  if (input.content !== undefined) {
    if (isBlank(input.content)) throw new Error('Invalid engram: content must not be empty.')
    validateNoTemplateLeak(input.content)
  }
  if (input.title !== undefined && isBlank(input.title)) throw new Error('Invalid engram: a task needs a title.')
  if (input.parent_id !== undefined && input.parent_id !== null) assertPartOf(ctx, id, input.parent_id, { reparent: true })
  const tagSlugs = input.tags !== undefined ? normalizeAndValidateTags(ctx, input.tags, tagsOf(ctx, id)) : undefined
  const subjectSlugs = input.subjects !== undefined ? normalizeAndValidateSubjects(ctx, input.subjects) : undefined
  // a set equal to the stored one is no change (no write, no rev, no entry)
  const tagsChange = tagSlugs !== undefined && !sameSet(tagSlugs, tagsOf(ctx, id)) ? tagSlugs : undefined
  const subjectsChange = subjectSlugs !== undefined && !sameSet(subjectSlugs, subjectsOf(ctx, id)) ? subjectSlugs : undefined
  const currentParent = input.parent_id !== undefined ? parentOf(ctx, id) : undefined
  const parentChanged = input.parent_id !== undefined && (input.parent_id ?? undefined) !== currentParent

  const written: Entry[] = []
  let closedWith: BoundItem[] = []
  let kept: BoundItem[] = []
  let reopenCandidates: BoundItem[] = []
  const openSubtasks: OpenSubtask[] = []
  const superseded: string[] = []
  let wikilinks: { resolved: string[]; unresolved: string[] } = { resolved: [], unresolved: [] }
  const scopeChanged = input.scope !== undefined && input.scope !== existing.scope
  const titleChanged = input.title !== undefined && input.title !== existing.title
  const props = { ...old }
  applyPatch(props, fieldPatch)
  if (reopening) delete props.outcome
  const sets: string[] = []
  const params: unknown[] = []
  // only what differs from the stored values: a call that changes nothing and
  // has no text writes nothing (no updated_at, no rev), like engram.update;
  // a text-only call is progress — the note entry, updated_at and rev
  if (JSON.stringify(props) !== JSON.stringify(old)) { sets.push('properties = ?'); params.push(JSON.stringify(props)) }
  if (statusChanged) { sets.push('status = ?'); params.push(newStatus) }
  if (contentChanged) { sets.push('content = ?'); params.push(input.content) }
  if (titleChanged) { sets.push('title = ?'); params.push(input.title) }
  if (scopeChanged) { sets.push('scope = ?'); params.push(input.scope) }
  if (sets.length > 0 || text || tagsChange !== undefined || subjectsChange !== undefined || supersedePlan.size > 0 || parentChanged) {
    sets.push('updated_at = ?')
    db.prepare(`UPDATE engrams SET ${sets.join(', ')} WHERE id = ?`).run(...params, stamp.at, id)
    bumpRev(db, stamp, id)
  }
  if (contentChanged || titleChanged || scopeChanged) {
    reindexEngram(db, id)
  }
  if (contentChanged) wikilinks = materializeWikilinks(ctx, id, input.content!, input.scope ?? existing.scope)

  if (text) written.push(appendEntry(db, id, noteInput(stamp.actor.ingestion_method, { text, kind: input.kind, how: input.how, data: input.data, stage: props.stage ?? null }), stamp))
  const change = (c: Change) => written.push(appendTaskChange(ctx, id, c))
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  if (statusChanged) {
    if (closing) change({ field: 'closed', from: existing.status, to: { status: newStatus, outcome: input.outcome } })
    else if (reopening) change({ field: 'reopened', from: existing.status, to: newStatus })
    else change({ field: 'status', from: existing.status, to: newStatus })
  }
  if (stageChanged) change({ field: 'stage', from: old.stage ?? null, to: input.stage ?? null })
  const scalarChange = (k: 'priority' | 'due_date' | 'provider') => {
    if (input[k] !== undefined && (input[k] ?? undefined) !== old[k]) change({ field: k, from: old[k] ?? null, to: input[k] ?? null })
  }
  scalarChange('priority')
  // v0.26: the agent CLI the task's runs use
  scalarChange('provider')
  if (input.assignee_ids !== undefined && !same(props.assignee_ids ?? [], old.assignee_ids ?? [])) {
    change({ field: 'assignee_ids', from: old.assignee_ids ?? null, to: props.assignee_ids ?? null })
  }
  scalarChange('due_date')
  if (input.blockers !== undefined && !same(input.blockers ?? [], old.blockers ?? [])) {
    change({ field: 'blockers', from: old.blockers ?? null, to: input.blockers ?? null })
  }
  if (input.depends_on !== undefined && !same(input.depends_on ?? [], old.depends_on ?? [])) {
    change({ field: 'depends_on', from: old.depends_on ?? null, to: input.depends_on ?? null })
  }
  // v0.23: the mirrored fields as they end up, whichever shape the call wrote (task-state.ts)
  if (props.checkpoint !== old.checkpoint) change({ field: 'checkpoint', from: old.checkpoint ?? null, to: props.checkpoint ?? null })
  if (!same(props.waiting_on, old.waiting_on)) {
    const ref = (w: unknown) => (w && typeof w === 'object' ? { who: (w as Record<string, string>).who ?? null, why: (w as Record<string, string>).why ?? null } : null)
    change({ field: 'waiting_on', from: ref(old.waiting_on), to: ref(props.waiting_on) })
  }
  if (input.waits !== undefined && !same(props.waits, old.waits)) {
    const waits = (props.waits ?? []) as Array<Record<string, string>>
    change({ field: 'waits', to: waits.map(w => ({ who: w.who, kind: w.kind ?? null })) })
  }
  // v0.27: the agent, the mode and the start request as they end up (task-state.ts settleTaskMode)
  if (props.agent !== old.agent) change({ field: 'agent', from: old.agent ?? null, to: props.agent ?? null })
  if ((props.mode ?? 'with_you') !== (old.mode ?? 'with_you')) change({ field: 'mode', from: old.mode ?? 'with_you', to: props.mode ?? null })
  if (props.requested_at !== old.requested_at) change({ field: 'start_request', to: props.requested_at !== undefined })
  // v0.24: a schedule whose times stay as they are (only the wake-up's reason or session changed) reads the same and gets no entry
  // v0.25: the schedule is the task's own field; a new owner of the wake-up (by) is a change
  const wasSchedule = old.schedule as Record<string, unknown> | undefined
  const nowSchedule = props.schedule as Record<string, unknown> | undefined
  if (scheduleText(wasSchedule) !== scheduleText(nowSchedule)) change({ field: 'schedule', from: scheduleOf(wasSchedule), to: scheduleOf(nowSchedule) })
  // a long value is not copied: from and to say whether there was one (true) or not (null)
  const has = (v: unknown) => v === undefined || v === null ? null : true
  if (input.goal !== undefined && (input.goal ?? undefined) !== old.goal) change({ field: 'goal', from: has(old.goal), to: has(input.goal) })
  if (input.intent !== undefined && (input.intent ?? undefined) !== old.intent) change({ field: 'intent', from: has(old.intent), to: has(input.intent) })
  if (input.context !== undefined && (input.context ?? undefined) !== old.context) change({ field: 'context', from: has(old.context), to: has(input.context) })
  if (contentChanged) change({ field: 'content', from: true, to: true })
  if (titleChanged) change({ field: 'title', from: existing.title ?? null, to: input.title })
  if (scopeChanged) change({ field: 'scope', from: existing.scope, to: input.scope })
  const replaced = applySupersedes(ctx, id, supersedePlan)
  superseded.push(...replaced.superseded)
  openSubtasks.push(...replaced.openSubtasks)

  if (parentChanged) {
    if (currentParent !== undefined) db.prepare(`DELETE FROM relations WHERE source_id = ? AND relation = 'part_of'`).run(id)
    if (input.parent_id !== null) linkPartOf(ctx, id, input.parent_id!)
    change({ field: 'parent', from: currentParent ?? null, to: input.parent_id ?? null })
  }
  if (tagsChange !== undefined) { replaceEngramTags(ctx, id, tagsChange); change({ field: 'tags', to: tagsChange }) }
  if (subjectsChange !== undefined) { replaceEngramSubjects(ctx, id, subjectsChange); change({ field: 'subjects', to: subjectsChange }) }

  if (closing) {
    const r = closeBoundItems(ctx, id, newStatus as 'resolved' | 'invalidated', input.keep ?? [])
    closedWith = r.closed
    kept = r.kept
    written.push(...r.entries)
  }
  // what a reopen may bring back: the bound items that closed with it (an offer, never automatic)
  if (reopening) {
    // the supersede is undone: its edge goes, so the task can be replaced again
    db.prepare(`DELETE FROM relations WHERE target_id = ? AND relation = 'supersedes'`).run(id)
    reopenCandidates = closedWithTask(ctx, id)
  }

  if (wikilinks.unresolved.length > 0) {
    console.warn(`[EML] unresolved wikilink(s) in engram ${id}: ${wikilinks.unresolved.map(t => `[[${t}]]`).join(' ')}`)
  }
  const updated = ctx.store.getRaw(id, stamp.at)!
  return {
    ...updated,
    entries_written: written,
    ...(closedWith.length > 0 ? { closed_with_task: closedWith } : {}),
    ...(kept.length > 0 ? { kept } : {}),
    ...(reopenCandidates.length > 0 ? { reopen_candidates: reopenCandidates } : {}),
    ...(superseded.length > 0 ? { superseded } : {}),
    ...(openSubtasks.length > 0 ? { open_subtasks: openSubtasks } : {}),
    ...(wikilinks.unresolved.length > 0 ? { unresolved_links: wikilinks.unresolved } : {}),
  }
}

/**
 * The bound items that closed with this task and stayed closed since: their
 * last change entry is that close. One closed by hand never carries it.
 */
function closedWithTask(ctx: CommandContext, taskId: string): BoundItem[] {
  return ctx.store.boundItems(taskId, ['resolved', 'invalidated']).filter(item => {
    if (liveSuccessorOf(ctx, item.id) !== undefined) return false  // replaced since: its successor holds
    const changes = ctx.store.entries(item.id, ['change'])
    const last = changes[changes.length - 1]
    return last?.field === 'status' && last.cause === `with:${taskId}`
  })
}

/** A schedule as its change keeps it: the parts its journal words show (changes.ts scheduleText), nothing else. */
function scheduleOf(s: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!s) return null
  const keep = ['crons', 'time_zone', 'at', 'by', 'ends_at', 'paused'] as const
  return Object.fromEntries(keep.filter(k => s[k] !== undefined).map(k => [k, s[k]]))
}

export { scheduleText } from '../changes'
