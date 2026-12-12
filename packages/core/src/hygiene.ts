import type { EML } from './index'
import { REVIEWABLE_TYPES } from './review-due'
import { CURRENT_BRAIN_SCHEMA_VERSION } from './control'
import { formatProblems, PROFILE_SCOPE, RULE_CONTENT_MAX_CHARS, PROFILE_CONTENT_MAX_CHARS, RULE_TRIGGER_MAX_CHARS } from './validate'
import { extractSalientTerms, CONFLICT_CANDIDATE_LIMIT, CONFLICT_TYPES } from './engrams'
import { filterConflictCandidates } from './write/conflicts'
import { spacePeople, MISSION_GOAL_MAX } from './objects'
import type { Engram } from './types'

type EngramRow = Record<string, any>

// --- Brain hygiene -------------------------------------------------------------
//
// A deterministic check of the brain against what the current schema expects:
// a list of checks, each with what it requires, how an entry is brought in line,
// and the engrams that are not (findings, with a reason each). The cockpit runs
// it (GET /hygiene) to decide when to offer a hygiene session and writes the
// checks with findings to the session's findings.json; the brain-hygiene skill
// works from that file and knows no check itself, so a new requirement needs a
// new check here, not a skill change.
//
// Kinds:
//   migration — a requirement a brain schema introduced for existing engrams.
//               The cockpit offers a hygiene session once per schema migration
//               while one has findings.
//   review    — recurring: engrams due for a re-check, offered once a week.
//
// When a schema changes what an engram must look like: what its migrate SQL can
// rewrite on its own, it rewrites there. A check is for what needs judgement —
// rewriting text, naming a trigger, deciding whether something still holds.
// Add it below with `since_schema` = the brain schema that introduces the
// requirement. A check stays while its requirement holds: new writes are
// validated, so it only finds entries written before.

export type HygieneCheckKind = 'migration' | 'review'

/**
 * Who decides a finding (decision hygiene-agent-decides-by-check): agent = the
 * agent writes the clear cases itself and asks only where it is unsure; user =
 * it needs the user's word (e.g. a rule's agreement).
 */
export type HygieneDecider = 'agent' | 'user'

export interface HygieneFinding {
  id: string
  type: string
  scope: string
  title: string | null
  reason: string
}

export interface HygieneCheck {
  id: string
  kind: HygieneCheckKind
  decides: HygieneDecider
  /** Brain schema that introduced the requirement (migration checks only). */
  since_schema?: number
  /** What the check requires, for the agent and the user. */
  what: string
  /** How an entry is brought in line — the skill proposes changes from this. */
  how: string
  detect(eml: EML, now: Date): HygieneFinding[]
}

export interface HygieneCheckResult {
  id: string
  kind: HygieneCheckKind
  decides: HygieneDecider
  since_schema?: number
  what: string
  how: string
  findings: HygieneFinding[]
}

export interface HygieneReport {
  /** The brain schema the checks ran against (an open brain is always migrated to the current one). */
  schema: number
  /** Every check, including the ones without findings. */
  checks: HygieneCheckResult[]
  /** Findings over all checks. */
  total: number
}

function finding(c: EngramRow, reason: string): HygieneFinding {
  return { id: c.id, type: c.type, scope: c.scope, title: c.title ?? null, reason }
}

const SCHEMA_18_CHECKS: readonly HygieneCheck[] = [
  {
    id: 'rule-profile-format',
    kind: 'migration',
    decides: 'agent',
    since_schema: 18,
    what:
      `Rules and profiles are short, so the boot can carry them whole: a rule's content at most ${RULE_CONTENT_MAX_CHARS} characters ` +
      `and only what to do, a profile's at most ${PROFILE_CONTENT_MAX_CHARS}; a situational rule names its situation in ` +
      `trigger (at most ${RULE_TRIGGER_MAX_CHARS}). Entries written before are shown by title only until they fit.`,
    how:
      'Shorten content to what to do (rule) or the core facts (profile). Move, never drop: the rationale goes to ' +
      'why, playbook and examples to detail. A situational rule gets a trigger that names the situation, not repeated ' +
      'in content. One eml_update per entry, content and the fields in the same call.',
    detect(eml) {
      return eml.engrams
        .query({ limit: 10000, status: 'active' })
        .filter((c: EngramRow) => c.type === 'rule' || c.type === 'profile')
        .map((c: EngramRow) => {
          const problems = formatProblems(c.type, c.content, c.properties)
          if (problems.length === 0) return null
          // One sentence per problem, as in the write error (validateFormat).
          return finding(c, problems.map((m, i) => i === 0 ? m : m[0].toUpperCase() + m.slice(1)).join(' '))
        })
        .filter((f): f is HygieneFinding => f !== null)
    },
  },
  {
    id: 'review-due',
    kind: 'review',
    decides: 'agent',
    what:
      'Decisions, rules and profiles carry a review date (review_due_at). Due entries are re-checked so stale ' +
      'knowledge does not stay in force.',
    how:
      'Check each entry against what is known now, then one of three. Still holds → eml_update with review_note ' +
      '(why it still holds; it becomes a review entry). Changed → eml_update with the new content. Both restart the ' +
      'review. No longer holds → eml_update status=invalidated, or, if another active engram replaces it, ' +
      'eml_update(<that engram>, supersedes=[<this id>]). When unsure, ask the user instead of confirming.',
    detect(eml, now) {
      const reviewable = REVIEWABLE_TYPES as readonly string[]
      // review_due (review-due.ts) also covers idle tasks; this check is about the dated types
      return (eml.engrams.query({ limit: 10000, review_due: true, now: now.toISOString() }) as EngramRow[])
        .filter((c) => reviewable.includes(c.type))
        .map((c) => finding(c, `review due since ${String(c.properties.review_due_at).slice(0, 10)}.`))
    },
  },
]

// --- Schema 19 (v0.19 tool surface) ------------------------------------------------
//
// What the v0.19 migration could not decide on its own: whether a reference is
// really a pointer, where a misfiled profile belongs, which engram succeeded a
// superseded one, why a rule holds and whether the user agreed to it, and
// whether a decision or note taken in a task outlives it.

const ACTIVE = (eml: EML): EngramRow[] => eml.engrams.query({ limit: 100000, status: 'active' }) as EngramRow[]

const SCHEMA_19_CHECKS: readonly HygieneCheck[] = [
  {
    id: 'reference-without-source',
    kind: 'migration',
    decides: 'agent',
    since_schema: 19,
    what:
      'A reference points to something outside the brain and names it in source (URL, repo path, document id). ' +
      'Many older references are syntheses or working theses that live in the brain — those are notes.',
    how:
      'Points outside → eml_update with source (and source_name, checked_at if known). Lives in the brain → write it ' +
      'as a note (eml_note, same title and content) with supersedes=[<reference id>]; the type of an engram never ' +
      'changes in place.',
    detect(eml) {
      return ACTIVE(eml)
        .filter(c => c.type === 'reference' && (typeof c.properties?.source !== 'string' || c.properties.source.trim() === ''))
        .map(c => finding(c, 'no source.'))
    },
  },
  {
    id: 'profile-scope',
    kind: 'migration',
    decides: 'agent',
    since_schema: 19,
    what:
      'A profile is about someone: it lives in agent.<id>, user.<id> or entity.<id>. Setup, access and how-to ' +
      'information is a note or a reference, a way of working a rule.',
    how:
      'Write it as the type it is (eml_note / eml_reference / eml_rule — a rule only with the user\'s yes) with ' +
      'supersedes=[<profile id>]. If it really is a facet of someone: in entity.<id>, write it as a profile with ' +
      'supersedes=[<profile id>]; in user.<id> or agent.<id>, write it with eml_profile there, then invalidate the old ' +
      'one with eml_update(status=invalidated).',
    detect(eml) {
      return ACTIVE(eml)
        .filter(c => c.type === 'profile' && !PROFILE_SCOPE.test(c.scope))
        .map(c => finding(c, `profile in ${c.scope}.`))
    },
  },
  {
    id: 'rule-without-why',
    kind: 'migration',
    decides: 'agent',
    since_schema: 19,
    what: 'A rule says why it holds (why). New rules need it; older ones were written without.',
    how:
      'Find the reason in the rule, its detail and its history (eml_get) and set it with eml_update(why). No ' +
      'reason to be found → ask the user whether the rule should stay.',
    detect(eml) {
      return ACTIVE(eml)
        .filter(c => c.type === 'rule' && (typeof c.properties?.why !== 'string' || c.properties.why.trim() === ''))
        .map(c => finding(c, 'no why.'))
    },
  },
  {
    id: 'rule-without-agreement',
    kind: 'migration',
    decides: 'user',
    since_schema: 19,
    what:
      'A rule is agreed with the user (agreed holds their yes). Older rules were often written after a single ' +
      'incident; what the agent noticed on its own is a learning until it recurs and the user agrees.',
    how:
      'List the rules compactly (title and one line each) and ask once whether to keep them as rules. Every rule ' +
      'their answer does not except → eml_update(agreed=<their answer>). Each exception: no longer wanted → ' +
      'eml_update(status=invalidated); one incident, not a rule yet → a learning (eml_learning: the rule as the ' +
      'lesson, the incident as evidence), then eml_update(<learning id>, supersedes=[<rule id>]); wanted but ' +
      'changed → new content (≤ 200 chars) and agreed in one call. rule-without-why runs first.',
    detect(eml) {
      return ACTIVE(eml)
        .filter(c => c.type === 'rule' && (typeof c.properties?.agreed !== 'string' || c.properties.agreed.trim() === ''))
        .map(c => finding(c, 'no agreement recorded.'))
    },
  },
  {
    id: 'task-link-without-binding',
    kind: 'migration',
    decides: 'agent',
    since_schema: 19,
    what:
      'A decision or note taken in a task says whether it outlives the task (binding standing) or only governs ' +
      'how the task is done (binding task; it closes with the task). Without binding it counts as standing.',
    how:
      'Decide: does it still constrain work once the task is done? Yes → eml_update(binding=standing). No → task still ' +
      'open: eml_update(binding=task); task already closed: eml_update(status=invalidated).',
    detect(eml) {
      const linked = new Map(eml.engrams.taskLinkedItems().map(r => [r.id, r.task_status]))
      return ACTIVE(eml)
        .filter(c => (c.type === 'decision' || c.type === 'note') && linked.has(c.id) && c.properties?.binding === undefined)
        .map(c => finding(c, `taken in a task (${linked.get(c.id)}), no binding.`))
    },
  },
  {
    id: 'decision-without-rationale',
    kind: 'migration',
    decides: 'agent',
    since_schema: 19,
    what:
      'A decision names its rationale and at least one rejected alternative — without them it is a note, not a ' +
      'choice. New decisions need both; older ones were written without.',
    how:
      'Find the rationale and the alternatives in the decision, its detail and its history (eml_get) and set them ' +
      'with eml_update(rationale, alternatives). Nothing was weighed → it is a note: eml_note (same title and ' +
      'content) with supersedes=[<decision id>]. Unsure → ask the user.',
    detect(eml) {
      return ACTIVE(eml)
        .filter(c => c.type === 'decision' && (typeof c.properties?.rationale !== 'string' || c.properties.rationale.trim() === ''
          || !Array.isArray(c.properties?.alternatives) || c.properties.alternatives.length === 0))
        .map(c => finding(c, [
          (typeof c.properties?.rationale !== 'string' || c.properties.rationale.trim() === '') ? 'no rationale' : null,
          (!Array.isArray(c.properties?.alternatives) || c.properties.alternatives.length === 0) ? 'no alternatives' : null,
        ].filter(Boolean).join(', ') + '.'))
    },
  },
]

// --- Learnings (recurring) ----------------------------------------------------------
//
// A learning is never binding, so nothing forces a look at it: an unclear one
// (open contradiction) waits for the user's word. Age alone is no reason to
// look — the agent keeps its learnings itself (decision review-per-type).

const LEARNING_CHECKS: readonly HygieneCheck[] = [
  {
    id: 'learning-unclear',
    kind: 'review',
    decides: 'user',
    what:
      'A learning with contradicting evidence is unclear: the lesson as written does not hold in every case. It ' +
      'stays unclear until its content is sharpened or it is dropped.',
    how:
      'Show the user the lesson and the evidence for and against (eml_get) and ask what the lesson really is. ' +
      'Sharpen it with eml_update(content) — the contradiction counts as settled from then on — or drop it with ' +
      'eml_update(status=invalidated).',
    detect(eml) {
      return ACTIVE(eml)
        .filter(c => c.type === 'learning' && eml.engrams.learningStateOf(c.id).state === 'unclear')
        .map(c => finding(c, 'contradicting evidence is open.'))
    },
  },
]

// --- Schema 21 (agent brain) -----------------------------------------------------
//
// Rules have an owner (decision rules-need-a-scope-no-global-rules): a new rule
// is refused in global; one written before v0.21 sits there until it is
// re-scoped. The cockpit's upgrade moves a space's global rules to its bound
// agent; a brain outside the cockpit gets this check.

const SCHEMA_21_CHECKS: readonly HygieneCheck[] = [
  {
    id: 'rule-in-global-scope',
    kind: 'migration',
    decides: 'agent',
    since_schema: 21,
    what:
      'A rule has an owner: agent.<id> for how an agent works, mission.<id> for work in a mission. Global holds no rules.',
    how:
      'A rule that says how the agent works (the usual case for a rule written before v0.21): write it anew with eml_rule ' +
      'in agent.<id> (in a brain with one agent, that agent), content, why, trigger and agreed carried over, then ' +
      'invalidate the old one with eml_update(status=invalidated). A rule that governs a mission: re-scope it with ' +
      'eml_update(scope) to mission.<id>.',
    detect(eml) {
      return ACTIVE(eml)
        .filter(c => c.type === 'rule' && c.scope === 'global')
        .map(c => finding(c, 'a rule in global has no owner.'))
    },
  },
  {
    // decision agent-brain-rules-at-agent-user-is-profile: every rule is an agent's; user.<id> holds the person's profile
    id: 'rule-in-user-scope',
    kind: 'migration',
    decides: 'agent',
    since_schema: 21,
    what:
      'A rule belongs to an agent (agent.<id>) or to a mission (mission.<id>). user.<id> holds the person\'s profile; ' +
      'a rule there was written before v0.21, when a person could own rules.',
    how:
      'Write the rule anew with eml_rule in agent.<id> (in a brain with one agent, that agent), content, why, trigger ' +
      'and agreed carried over, then invalidate the old one with eml_update(status=invalidated).',
    detect(eml) {
      return ACTIVE(eml)
        .filter(c => c.type === 'rule' && c.scope.startsWith('user.'))
        .map(c => finding(c, 'a rule in a user scope belongs to the agent.'))
    },
  },
  {
    // the same decision, extended to learnings: a learning is the agent's own, wherever it came from
    id: 'learning-outside-agent-scope',
    kind: 'migration',
    decides: 'agent',
    since_schema: 21,
    what:
      'A learning is the agent\'s own (agent.<id>): what it learned about how it works, also with a person. ' +
      'user.<id> holds the person\'s profile, a mission and global hold work; a learning there was written before v0.21, ' +
      'and some are knowledge about the work rather than a lesson.',
    how:
      'Decide per entry what it is. A lesson about how the agent works: write it anew with eml_learning in agent.<id> ' +
      '(in a brain with one agent, that agent), title and content carried over, then invalidate the old one with ' +
      'eml_update(status=invalidated); its evidence stays on the old one. If it came from a task, link that with ' +
      'eml_relate. Knowledge about the work: write it as a note in its scope with supersedes=[<learning id>]. Unsure → ask.',
    detect(eml) {
      return ACTIVE(eml)
        .filter(c => c.type === 'learning' && !c.scope.startsWith('agent.'))
        .map(c => finding(c, `a learning in ${c.scope} is the agent's.`))
    },
  },
]

// --- Schema 22: a task's display title ---------------------------------------
//
// An open task gets display_title, the name a person reads in a list (verb +
// object + scope, about 60 characters). Writing it needs judgement, so it is a
// check, not a migrate rewrite: the agent proposes one per open task and the
// user confirms the list.

const OPEN_TASKS = (eml: EML): EngramRow[] => [
  ...eml.engrams.query({ limit: 100000, status: 'planned', type: 'task' }),
  ...eml.engrams.query({ limit: 100000, status: 'active', type: 'task' }),
] as EngramRow[]

const SCHEMA_22_CHECKS: readonly HygieneCheck[] = [
  {
    id: 'task-without-display-title',
    kind: 'migration',
    decides: 'user',
    since_schema: 22,
    what:
      'An open task has a display title: its name as a person reads it in a list — verb + object + scope, about ' +
      '60 characters (at most 80), the customer or product named, the distinguishing words first. The kebab title ' +
      'stays the recall anchor.',
    how:
      'Propose one display title per task from its content, context and journal, all in one list, and ask the user ' +
      'to confirm or change them; then eml_track_task(display_title=…) for each confirmed one, without text.',
    detect(eml) {
      return OPEN_TASKS(eml)
        .filter(c => c.properties?.display_title === undefined)
        .map(c => finding(c, 'an open task without a display title.'))
    },
  },
]

// --- Task owner and mission (recurring) ------------------------------------------
//
// A task an agent writes has a mission — or the space, scope global, when it serves no mission (decision
// space-level-tasks-allowed) — and a person as its owner; the server refuses one without
// (packages/server/src/write.ts checkAgentTask, decision task-assignee-owner-and-agent-delegate). That
// check runs where a write is authored, not on replay, so the brain's schema stays and older tasks
// keep what they had — and a person may still write a task without either. This check finds the open
// ones, now and later.

const TASK_CHECKS: readonly HygieneCheck[] = [
  {
    id: 'task-without-owner-or-mission',
    kind: 'review',
    decides: 'user',
    what:
      'An open task belongs to a mission (scope mission.<id>), or to the space (scope global) when it serves no ' +
      'mission, and has an owner: a person in assignee_ids. The agent ' +
      'working on it is its agent (the task field agent), never its owner.',
    how:
      'Propose for every task, in one list: the owner — the parent task\'s owner for a sub-task, else the person who ' +
      'wrote it (ingested_by) — and the mission — the parent\'s for a sub-task, else the mission its content is ' +
      'about, else global. A task nobody needs any more: propose closing it instead (status invalidated). Ask the user to confirm ' +
      'or change the list; then one eml_track_task per confirmed task with assignee_ids and scope, without text.',
    detect(eml) {
      // an agent that is also a user of the brain counts as the person
      const { users, agents: all } = spacePeople(eml)
      const people = new Set(users.map(u => u.id as string))
      const agents = new Set(all.map(a => a.id).filter(id => !people.has(id)))
      return OPEN_TASKS(eml)
        .map(c => {
          const owners = (c.properties?.assignee_ids as string[] | undefined) ?? []
          const problems = [
            ...(owners.length === 0 ? ['no owner'] : owners.every(h => agents.has(h)) ? [`only an agent as owner (${owners.join(', ')})`] : []),
            ...(c.scope.startsWith('mission.') || c.scope === 'global' ? [] : [`no mission (scope ${c.scope})`]),
          ]
          return problems.length > 0 ? finding(c, `an open task with ${problems.join(' and ')}.`) : null
        })
        .filter((f): f is HygieneFinding => f !== null)
    },
  },
]

// --- Schema 27: a task's agent and mode (migration) ------------------------------
//
// Schema 27 gives every task an agent, one of its owner's agents, and a mode
// (decision task-agent-and-mode-fields). The migrate step sets the mode and takes
// the agent from the delegate, or from the one agent that wrote for the owner.
// What it cannot decide is left here: a task whose owner has no agent or several,
// a delegate that works for another member, and an autonomous task without a goal.

const SCHEMA_27_CHECKS: readonly HygieneCheck[] = [
  {
    id: 'task-agent-and-mode',
    kind: 'migration',
    decides: 'user',
    since_schema: 27,
    what:
      "An open task has an agent, one of its owner's agents (the task field agent), and a mode: autonomous (the agent " +
      'works on its own) or with_you. An autonomous task has a goal.',
    how:
      "Propose for every task, in one list: the agent — the owner's agent that works on it (eml_read_object " +
      "object=agent lists whom each works for); for an agent that works for another member, either the owner's own " +
      'agent or that member as the new owner (the task then works with them until they set it autonomous) — and, ' +
      'for an autonomous task without a goal, a goal in one checkable sentence, or mode with_you. Ask the user to ' +
      'confirm or change the list; then one eml_track_task per confirmed task, without text.',
    detect(eml) {
      const { agents } = spacePeople(eml)
      const worksFor = new Map(agents.map(a => [a.id, new Set(a.works_for)]))
      return OPEN_TASKS(eml)
        .map(c => {
          const p = c.properties ?? {}
          const owner = (p.assignee_ids as string[] | undefined)?.[0] ?? c.ingested_by ?? null
          const agent = typeof p.agent === 'string' ? p.agent : null
          const problems = [
            ...(agent === null ? ['no agent'] : owner !== null && !worksFor.get(agent)?.has(owner) ? [`an agent (${agent}) that does not work for its owner ${owner}`] : []),
            ...(p.mode === 'autonomous' && (typeof p.goal !== 'string' || p.goal.trim() === '') ? ['mode autonomous without a goal'] : []),
          ]
          return problems.length > 0 ? finding(c, `an open task with ${problems.join(' and ')}.`) : null
        })
        .filter((f): f is HygieneFinding => f !== null)
    },
  },
]

// --- Schema 28: a mission's goal and KPI (migration) -----------------------------
//
// Schema 28 turns every project into a mission (decision
// missions-replace-projects-with-workspaces). A new mission needs a goal of at
// most MISSION_GOAL_MAX characters and a KPI; a migrated one kept the goal its
// project had, if any, and a KPI only when the cockpit had stored one with a
// target. What it lacks needs its owner's word.

const SCHEMA_28_CHECKS: readonly HygieneCheck[] = [
  {
    id: 'mission-goal-and-kpi',
    kind: 'migration',
    decides: 'user',
    since_schema: 28,
    what:
      `A mission has a goal — what is true when it is reached, in one line of at most ${MISSION_GOAL_MAX} characters — ` +
      'and a KPI that measures it: a number with a target (label, value, target, unit), a target date (due), or both. ' +
      'A mission that ends is done when its goal is reached; one that grows moves on milestone by milestone.',
    how:
      'Go through the missions one by one with their owner. Read what the mission is about (eml_show mission.<id>: its ' +
      'status, open tasks, intent) and propose a goal and a KPI — for a mission that grows, the next milestone as the ' +
      'goal — and whether it ends or grows. Ask the owner to confirm or change it; then one eml_update_object ' +
      '(object=mission, id, goal, kpi, mode if it changes). A mission nobody works on any more: propose archiving it ' +
      '(status archived). Never invent a number the owner has not named: a target date alone is a valid KPI.',
    detect(eml) {
      return eml.missions.list()
        .filter(m => m.status === 'active' || m.status === 'paused')
        .map(m => {
          const problems = [
            ...(m.goal === null || m.goal.trim() === '' ? ['no goal'] : m.goal.length > MISSION_GOAL_MAX ? [`a goal of ${m.goal.length} characters (at most ${MISSION_GOAL_MAX})`] : []),
            ...(m.kpi === null || (m.kpi.target === undefined && m.kpi.due === undefined) ? ['no KPI'] : []),
          ]
          return problems.length > 0
            ? { id: m.id, type: 'mission', scope: `mission.${m.id}`, title: m.name as string | null, reason: `a mission with ${problems.join(' and ')}.` } as HygieneFinding
            : null
        })
        .filter((f): f is HygieneFinding => f !== null)
    },
  },
]

// --- Schema 29: a decision's reach (migration) -----------------------------------
//
// Schema 29 asks binding for reach, not durability (decision
// decision-proposed-state-and-reach-binding): standing = a later task outside the
// one it was taken in has to follow it; task = it only steers that task. Under the
// old question ("does it still hold once the task is done?") most decisions taken
// in a task went standing. Which of them only steered their task needs judgement,
// so it is a check: each one is asked once; a review entry after the migration
// (confirmed standing) or binding task takes it off the list.

const SCHEMA_29_CHECKS: readonly HygieneCheck[] = [
  {
    id: 'decision-binding-reach',
    kind: 'migration',
    decides: 'agent',
    since_schema: 29,
    what:
      'A decision taken in a task is standing only when a later task outside that one has to follow it (product ' +
      'behavior, architecture, principles other work builds on). One that only steered its task (scope, order, ' +
      'approach, how something there was built) is bound to the task (binding task) and closes with it.',
    how:
      'Read each decision and the task it was taken in (eml_get). Has a later task outside it to follow it? Yes → ' +
      'confirm it: eml_update(id, review_note="reach: <which later work follows it>"). No, and its task is still ' +
      'open → eml_update(id, binding=task). No, and its task is closed → eml_update(id, status=invalidated): it ' +
      'ended with its task. Decide the clear cases yourself; ask the user only where you are unsure, in one list.',
    detect(eml) {
      return eml.engrams.standingTaskDecisionsUnreviewedSince(29)
        .map(d => finding(d, `a standing decision taken in task ${d.task}, not yet checked for reach.`))
    },
  },
]

// --- Conflicts (recurring, conflict-detection phase 1) ------------------------
//
// The write-time scan (write/conflicts.ts) only sees the pair a fresh write
// joins. Two engrams can still meet without one of the writes seeing the other
// — two sessions at once, or data written before the scan existed. This check
// runs the SAME filter over the existing active engrams (decision
// batch-scan-reuses-the-detector): one finding per unresolved pair, carried by
// the newer engram. Pairs with a verdict edge (any typed relation — including
// the dismissal marker) are excluded, so the list only shrinks as the hygiene
// session works it; the cap is self-relieving backpressure — the next run
// surfaces the rest.

const CONFLICT_SCAN_MAX_FINDINGS = 20
const CONFLICT_SCAN = 'conflict-scan'
const EMPTY_SET = new Set<string>()

interface ConflictPair {
  owner: EngramRow
  other: EngramRow
  coverage: number
  lineage: boolean
}

/**
 * What a sweep over a part of the brain starts from (hygieneSweep): the active
 * engrams the last sweep saw, each with its rev, and the engrams its pairs
 * named. The next sweep compares the engrams that are new to it or changed —
 * every write to an engram raises its rev, whenever it was made and however it
 * arrived (a rescope, an import, an op another member wrote earlier) — and
 * those of the known pairs again: a pair that got its verdict, or lost an
 * engram, drops out.
 */
export interface ConflictSweepState {
  /** The rev of every active engram the sweep could compare (id → rev). */
  revs: Record<string, number>
  /** Both engrams of every unresolved pair that sweep knew. */
  ids: string[]
}

/**
 * Every unresolved pair the write-time filter finds for the active engrams
 * `subject` accepts (default: all of them), each once. Scopes without a
 * subject are not read.
 */
function conflictPairs(eml: EML, now: Date, subject: (e: EngramRow) => boolean = () => true): ConflictPair[] {
  const byScope = new Map<string, EngramRow[]>()
  for (const e of ACTIVE(eml)) {
    // The write-time scan runs for CONFLICT_TYPES only — log and learning
    // are never sweep subjects either (they stay candidates, never owners).
    // Every scope in the order its first engram comes, so a sweep over all gives the pairs in one order.
    let list = byScope.get(e.scope)
    if (!list) byScope.set(e.scope, list = [])
    if (CONFLICT_TYPES.has(e.type) && subject(e)) list.push(e)
  }
  const pairs = new Map<string, ConflictPair>() // pairKey → the pair, once
  for (const [scope, engrams] of byScope) {
    if (engrams.length === 0) continue
    const rels = eml.engrams.relationsInScope(scope)
    // Any typed edge to the engram is a prior verdict about that pair —
    // built once per scope (not per engram).
    const linkedOf = new Map<string, Set<string>>()
    for (const r of rels) {
      for (const [a, b] of [[r.source_id, r.target_id], [r.target_id, r.source_id]] as const) {
        let set = linkedOf.get(a)
        if (!set) linkedOf.set(a, set = new Set())
        set.add(b)
      }
    }
    // Mirrors the write-time boundTaskOf: the bound task of any status,
    // also in another scope.
    const boundTask = new Map(eml.engrams.taskBindings(scope).map(b => [b.id, b.task]))
    for (const e of engrams) {
      const salient = extractSalientTerms(e.title, e.content)
      if (salient.length === 0) continue
      const candidates = eml.engrams.query({
        search: salient.join(' '),
        search_mode: 'or',
        scope,
        statuses: ['active', 'planned', 'proposed'],
        order_by: 'score',
        limit: CONFLICT_CANDIDATE_LIMIT,
        now: now.toISOString(),
      })
      const rawBy = new Map(candidates.map(c => [c.id, c]))
      for (const cand of filterConflictCandidates({ engram: e as Engram, linkedOf: id => linkedOf.get(id) ?? EMPTY_SET, boundTask: id => boundTask.get(id) }, candidates)) {
        const c = rawBy.get(cand.id)! // the filter's view drops status/created_at
        const key = [e.id, c.id].sort().join('|')
        const prev = pairs.get(key)
        if (prev) {
          prev.coverage = Math.max(prev.coverage, cand.coverage)
          prev.lineage = prev.lineage || cand.lineage === true
          continue
        }
        // One finding per pair: the newer active engram carries it (a planned
        // candidate is never a sweep subject, so the active side owns it).
        const cNewer = c.status === 'active' && (String(c.created_at) > String(e.created_at)
          || (String(c.created_at) === String(e.created_at) && (c as EngramRow).ord > e.ord)) // one time, two writes: insertion order
        pairs.set(key, {
          owner: cNewer ? c : e,
          other: cNewer ? e : c,
          coverage: cand.coverage,
          lineage: cand.lineage === true,
        })
      }
    }
  }
  return [...pairs.values()]
}

/** The conflict-scan check's findings for `pairs`: the closest ones, up to the cap. */
function conflictFindings(pairs: ConflictPair[]): HygieneFinding[] {
  return [...pairs]
    .sort((p, q) => q.coverage - p.coverage)
    .slice(0, CONFLICT_SCAN_MAX_FINDINGS)
    .map(p => finding(p.owner,
      `possible conflict with ${p.other.id.slice(0, 8)} (${p.other.type}${p.other.title ? ` · ${p.other.title}` : ''}): ` +
      `${Math.round(p.coverage * 100)} % word overlap${p.lineage ? '; same title — check the lineage link' : ''}.`))
}

const CONFLICT_CHECKS: readonly HygieneCheck[] = [
  {
    id: CONFLICT_SCAN,
    kind: 'review',
    decides: 'agent',
    what:
      'Engrams that may duplicate or contradict each other are compared at write time; a pair can still meet ' +
      'without one of the writes seeing the other (two sessions at once, or data written before the scan). This ' +
      'sweep compares the existing active engrams with the same filter and surfaces the unresolved pairs.',
    how:
      'Read both engrams of a pair (eml_get), then record one verdict per pair: duplicate → supersede on the ' +
      'survivor (eml_update(<survivor>, supersedes=[<retired id>]); keep the more complete of the two, usually the ' +
      'earlier); a real contradiction → eml_relate contradicts with an explanation; a deliberate same-title thread ' +
      '→ draw the lineage link (eml_relate refines or related_to); judged unrelated → dismiss with eml_relate ' +
      'distinct_from and the reason as explanation, which keeps the pair off the next sweep. When unsure, ask the ' +
      'user instead of dismissing.',
    detect(eml, now) {
      return conflictFindings(conflictPairs(eml, now))
    },
  },
]

export const HYGIENE_CHECKS: readonly HygieneCheck[] = [
  ...SCHEMA_18_CHECKS.filter(c => c.kind === 'migration'),
  ...SCHEMA_19_CHECKS,
  ...SCHEMA_21_CHECKS,
  ...SCHEMA_22_CHECKS,
  ...SCHEMA_27_CHECKS,
  ...SCHEMA_28_CHECKS,
  ...SCHEMA_29_CHECKS,
  ...SCHEMA_18_CHECKS.filter(c => c.kind === 'review'),
  ...TASK_CHECKS,
  ...LEARNING_CHECKS,
  ...CONFLICT_CHECKS,
]

/** Run every hygiene check against the brain. */
export function hygieneCheck(eml: EML, opts: { now?: Date } = {}): HygieneReport {
  return hygieneSweep(eml, opts).report
}

/**
 * Every hygiene check, and what the next sweep starts from. The conflict scan
 * costs one search per engram, so a caller that keeps the report (the server,
 * which sweeps in the background) passes the state of its last sweep as
 * `previous`: the scan then compares only the engrams that are new or changed
 * since (by rev) and those of the pairs it knew. A pair only the unchanged
 * side would find is seen by the next sweep without `previous`; the caller
 * runs one from time to time.
 */
export function hygieneSweep(eml: EML, opts: { now?: Date, previous?: ConflictSweepState } = {}): { report: HygieneReport, conflicts: ConflictSweepState } {
  const now = opts.now ?? new Date(eml.now())
  const previous = opts.previous
  const known = new Set(previous?.ids)
  const revs: Record<string, number> = {}
  const pairs = conflictPairs(eml, now, (e) => {
    revs[e.id] = e.rev
    return !previous || known.has(e.id) || previous.revs[e.id] !== e.rev
  })
  const checks = HYGIENE_CHECKS.map(({ detect, ...meta }) => ({ ...meta, findings: meta.id === CONFLICT_SCAN ? conflictFindings(pairs) : detect(eml, now) }))
  return {
    report: { schema: CURRENT_BRAIN_SCHEMA_VERSION, checks, total: checks.reduce((n, c) => n + c.findings.length, 0) },
    conflicts: { revs, ids: [...new Set(pairs.flatMap(p => [p.owner.id, p.other.id]))] },
  }
}
