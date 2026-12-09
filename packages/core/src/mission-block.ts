import type { EML } from './index'
import type { Engram, MissionKpi, Workspace } from './types'
import { assigneesOf, previewText, SHOW_PREVIEW_CHARS } from './render'
import { isLegacyFormat } from './validate'
import { backlogLine } from './open-tasks'

// --- The mission block ---------------------------------------------------------
//
// Model: note rule-delivery-model-draft (points 1, 2, 5, 7). The boot carries
// what holds in every session (global, agent.<self>, user.<self>); the mission
// block carries one mission (v0.28; the project before): what it is for, its
// state, its open work and ALL its rules — including the rules of its parent
// missions, marked inherited. A host that knows the session's mission (the EML
// cockpit) injects it on the first prompt of a session and again after a
// compaction (mcp-server hooks/project-block.ts).
//
//   Mission       — goal, KPI and mode; the workspaces it works in (v0.28).
//   Status        — the active status: state, preview, next step.
//   Open tasks    — the first TASKS_SHOWN by priority, title + preview; the rest
//                   as a count, the backlog (open-tasks.ts) as a count of its own.
//   Latest session — the newest log: title + id.
//   Rules situational — title + trigger + id; eml_get when the trigger applies.
//   Rules always  — in full, last, so they sit right before the prompt.
//   Hints         — pending reviews, legacy entries, what gave way to the budget.
//
// No decisions: they hang on their tasks. Rules are short at the source
// (validate.ts), so nothing is cut mid-text: an entry is shown whole or by
// title + id. Legacy rules (written before the short format) are shown by
// title + id, as in the boot.
//
// Every field the block reads from an engram's properties is read in this file
// only (fields below), so a change of the engram model touches one place.

const TASKS_SHOWN = 10
const TASK_PREVIEW_CHARS = 100
const MAX_PARENT_DEPTH = 5

type Row = Engram & { properties?: Record<string, any> | null }

const fields = {
  applies: (r: Row) => r.properties?.applies as string | undefined,
  trigger: (r: Row) => r.properties?.trigger as string | undefined,
  priority: (t: Row) => (t.properties?.priority as string | undefined) ?? 'normal',
  stage: (t: Row) => t.properties?.stage as string | undefined,
  // a blank intent (accepted by v0.20.0–v0.20.4) reads as none
  intent: (t: Row) => typeof t.properties?.intent === 'string' && t.properties.intent.trim() !== '' ? t.properties.intent : undefined,
  assignee: (t: Row) => assigneesOf(t.properties?.assignee_ids),
  state: (s: Row) => s.properties?.state as string | undefined,
  nextStep: (s: Row) => s.properties?.next_step as string | undefined,
}

export interface MissionBlockOptions {
  /**
   * Hard cap for `markdown`, in characters (string length) — the limit of the
   * harness and output form the caller serves, as for the boot (boot.ts, "Size
   * budget"). Omitted: unbounded.
   */
  budget?: number
}

export interface MissionBlockBudgetReport {
  limit: number
  chars: number
  /** Shown tasks listed by title only (preview dropped). */
  tasks_title_only: number
  /** Tasks moved from the list into the "more open tasks" count. */
  tasks_left_out: number
  /** True when the latest-session line was left out. */
  log_left_out: boolean
  /** Situational rules listed by title only (trigger dropped). */
  situational_title_only: number
  /** Always-rules listed by title only. */
  always_title_only: number
  /** Rules left out entirely because even title + id was over the limit. */
  rules_left_out: number
  /** False only when the header and status alone are over the limit. */
  fits: boolean
}

export interface MissionBlockResult {
  scope: string
  markdown: string
  /** All open tasks of the mission (shown or counted). */
  open_tasks: number
  pending_reviews: number
  /** Rules of the mission and its parents in the old long format (shown by title only). */
  legacy: number
  budget?: MissionBlockBudgetReport
}

/**
 * The mission and its parents, nearest first: ['mission.app', 'mission.eml'].
 * Stops at an unknown parent, a cycle or MAX_PARENT_DEPTH parents.
 */
export function missionScopeChain(eml: EML, missionId: string): string[] {
  const chain: string[] = []
  let id: string | null = missionId
  while (id && !chain.includes(`mission.${id}`) && chain.length <= MAX_PARENT_DEPTH) {
    const mission = eml.missions.get(id)
    if (!mission) break
    chain.push(`mission.${id}`)
    id = mission.parent_mission
  }
  return chain
}

/** The active rules of a mission's parents (nearest parent first, by title within one). */
export function inheritedRules(eml: EML, scope: string): Engram[] {
  if (!scope.startsWith('mission.')) return []
  return missionScopeChain(eml, scope.slice('mission.'.length)).slice(1).flatMap(rulesOf(eml))
}

/** A KPI in one line: "Active users 270 / 1000 users · due 2027-03-31". */
export function kpiLine(kpi: MissionKpi | null): string | null {
  if (!kpi) return null
  const unit = kpi.unit ? ` ${kpi.unit}` : ''
  const measure = kpi.target !== undefined
    ? `${kpi.label ? `${kpi.label} ` : ''}${kpi.value !== undefined ? `${kpi.value} / ` : ''}${kpi.target}${unit}`
    : kpi.label ?? null
  const due = kpi.due ? `due ${kpi.due.slice(0, 10)}` : null
  return [measure, due].filter(Boolean).join(' · ') || null
}

const rulesOf = (eml: EML) => (scope: string): Row[] =>
  (eml.engrams.query({ type: 'rule', scope, status: 'active', limit: 1000 }) as Row[])
    .sort((a, b) => (a.title ?? '').localeCompare(b.title ?? ''))

/** The mission block for mission.<id>, or null when no such mission exists. */
export function missionBlock(eml: EML, missionId: string, opts: MissionBlockOptions = {}): MissionBlockResult | null {
  const mission = eml.missions.get(missionId)
  if (!mission) return null
  const scope = `mission.${missionId}`
  const state = eml.engrams.buildBrainState(scope)

  const openTasks = state.open_tasks_total ?? 0
  const backlog = state.backlog_tasks ?? 0
  const tasks = (state.open_tasks as Row[]).slice(0, TASKS_SHOWN)
  const log = state.recent_logs[0] as Row | undefined
  const pendingReviews = eml.engrams.query({ scope, review_due: true, limit: 10000 }).length

  const rules = missionScopeChain(eml, missionId).flatMap(rulesOf(eml))
  const always = rules.filter(r => fields.applies(r) === 'always')
  const situational = rules.filter(r => fields.applies(r) !== 'always')
  const legacy = (r: Row) => isLegacyFormat('rule', r.content, r.properties)
  const legacyCount = rules.filter(legacy).length

  const inherited = (r: Row) => (r.scope === scope ? '' : ` (inherited from ${r.scope})`)
  const titleOnlyRule = (r: Row) => `- ${r.title ?? '(untitled)'}${inherited(r)} · ${r.id}`
  const taskMeta = (t: Row) => {
    const stage = fields.stage(t) ? `·${fields.stage(t)}` : ''
    const assignee = fields.assignee(t) ? ` → ${fields.assignee(t)}` : ''
    return `- [${fields.priority(t)}·${t.status}${stage}]${assignee} ${t.title ?? '(untitled)'}`
  }

  // the intent goes with the preview: a title-only task line shows neither
  const taskIntent = (t: Row) => fields.intent(t) ? ` · intent: ${previewText(fields.intent(t)!, TASK_PREVIEW_CHARS)}` : ''

  const header: string[] = [`# Mission — ${scope} (${mission.name})`, 'The rules below are binding while you work in this mission.']
  // v0.28: what the mission is for, and where its work lies
  const kpi = kpiLine(mission.kpi)
  header.push(
    `- Goal: ${mission.goal ?? 'none yet — brain hygiene asks its owner'}`,
    `- KPI: ${kpi ?? 'none yet — brain hygiene asks its owner'} · mode ${mission.mode}${mission.status !== 'active' ? ` · ${mission.status}` : ''}`,
  )
  const workspaces = mission.workspaces.map(id => eml.workspaces.get(id)).filter((w): w is Workspace => w !== null && w.status === 'active')
  if (workspaces.length > 0) header.push(`- Workspaces: ${workspaces.map(w => `${w.name}${w.repo_url ? ` (${w.repo_url})` : ''}`).join(' · ')}`)
  header.push('')
  const statusLines = (state.current_status as Row[]).map(s => {
    const st = fields.state(s) ? `[${fields.state(s)}] ` : ''
    const next = fields.nextStep(s) ? ` · next: ${fields.nextStep(s)}` : ''
    return `- ${st}${previewText(s.content, SHOW_PREVIEW_CHARS)}${next} · ${s.id}`
  })

  interface Shrink { tasksTitleOnly: number, tasksLeftOut: number, logLeftOut: boolean, titleOnly: Set<string>, leftOut: Set<string> }

  const assemble = (k: Shrink): string => {
    const lines = [...header]
    if (statusLines.length > 0) lines.push('## Status', ...statusLines, '')

    const shownTasks = tasks.slice(0, tasks.length - k.tasksLeftOut)
    if (openTasks > 0 || backlog > 0) {
      lines.push(`## Open tasks (${openTasks})`)
      shownTasks.forEach((t, i) => lines.push(i >= shownTasks.length - k.tasksTitleOnly
        ? `${taskMeta(t)} · ${t.id}`
        : `${taskMeta(t)} — ${previewText(t.content, TASK_PREVIEW_CHARS)}${taskIntent(t)} · ${t.id}`))
      const more = openTasks - shownTasks.length
      if (more > 0) lines.push(`- ${more} ${shownTasks.length > 0 ? 'more ' : ''}open tasks — eml_list type=task scope=${scope} status=planned (or active)`)
      if (backlog > 0) lines.push(backlogLine(backlog, scope))
      lines.push('')
    }

    if (log && !k.logLeftOut) lines.push('## Latest session', `- ${log.title ?? '(untitled)'} · ${log.id}`, '')

    const short = (r: Row) => legacy(r) || k.titleOnly.has(r.id)
    const sitShown = situational.filter(r => !k.leftOut.has(r.id))
    if (sitShown.length > 0) {
      lines.push('## Rules (situational — eml_get <id> when the trigger applies)')
      for (const r of sitShown) {
        lines.push(short(r) || !fields.trigger(r)
          ? titleOnlyRule(r)
          : `- **${r.title ?? '(untitled)'}**${inherited(r)} when: ${fields.trigger(r)} · ${r.id}`)
      }
      lines.push('')
    }
    const alwaysShown = always.filter(r => !k.leftOut.has(r.id))
    if (alwaysShown.length > 0) {
      lines.push('## Rules (always)')
      for (const r of alwaysShown) {
        lines.push(short(r) ? titleOnlyRule(r) : `- **${r.title ?? '(untitled)'}**${inherited(r)} ${r.content}`)
      }
      lines.push('')
    }

    const hints: string[] = []
    if (pendingReviews > 0) hints.push(`- ${pendingReviews} engrams in this mission are due for review.`)
    const legacyShown = [...sitShown, ...alwaysShown].filter(legacy).length
    if (legacyShown > 0) {
      hints.push(`- ${legacyShown} rules are in the old long format and listed by title only — eml_get <id> for the full text (always-rules among them stay binding).`)
    }
    const overflow = k.tasksTitleOnly + k.tasksLeftOut + (k.logLeftOut ? 1 : 0)
      + [...k.titleOnly].filter(id => !k.leftOut.has(id)).length + k.leftOut.size
    if (overflow > 0) {
      hints.push(`- ${overflow} entries shortened or left out to fit the block's size budget — eml_show ${scope} for the full picture.`)
    }
    if (hints.length > 0) lines.push('## Hints', ...hints, '')
    return lines.join('\n').trimEnd()
  }

  // The overflow ladder (model point 5), one whole entry at a time: task
  // previews (from the last task), tasks into the count, the log line, then
  // situational triggers (from the last), always-rules by title only (longest
  // first), and as a last resort rules left out in the same order.
  const k: Shrink = { tasksTitleOnly: 0, tasksLeftOut: 0, logLeftOut: false, titleOnly: new Set(), leftOut: new Set() }
  let markdown = assemble(k)
  let report: MissionBlockBudgetReport | undefined
  if (opts.budget !== undefined) {
    const limit = opts.budget
    const longestFirst = [...always].sort((a, b) => b.content.length - a.content.length)
    const ruleLadder = [...[...situational].reverse(), ...longestFirst]
    // Tasks give way from the last: first the preview, then into the count
    // (the tasks still listed keep their title-only form).
    const steps: Array<() => void> = [
      ...tasks.map((_, i) => () => { k.tasksTitleOnly = i + 1 }),
      ...tasks.map((_, i) => () => { k.tasksLeftOut = i + 1; k.tasksTitleOnly = tasks.length - i - 1 }),
      ...(log ? [() => { k.logLeftOut = true }] : []),
      ...ruleLadder.filter(r => !legacy(r)).map(r => () => { k.titleOnly.add(r.id) }),
      ...ruleLadder.map(r => () => { k.leftOut.add(r.id) }),
    ]
    for (const step of steps) {
      if (markdown.length <= limit) break
      step()
      markdown = assemble(k)
    }
    const titleOnlyOf = (list: Row[]) => list.filter(r => k.titleOnly.has(r.id) && !k.leftOut.has(r.id)).length
    report = {
      limit,
      chars: markdown.length,
      tasks_title_only: k.tasksTitleOnly,
      tasks_left_out: k.tasksLeftOut,
      log_left_out: k.logLeftOut,
      situational_title_only: titleOnlyOf(situational),
      always_title_only: titleOnlyOf(always),
      rules_left_out: k.leftOut.size,
      fits: markdown.length <= limit,
    }
  }

  const result: MissionBlockResult = { scope, markdown, open_tasks: openTasks, pending_reviews: pendingReviews, legacy: legacyCount }
  if (report) result.budget = report
  return result
}
