// Protocol-wide rules delivered into every session's model-context via the
// SessionStart-Hook (which calls /boot; boot() prepends a "## EML Conventions"
// section rendering ALL_RULES below).
//
// Two groups, declared and rendered in this order:
//
//   1. BEHAVIOR_DEFAULTS — anti-footgun conventions for brain/tool usage
//      (non-overridable). Customizable persona lives in global rule engrams
//      that ship as the default-brain template — see decision
//      `system-rules-architecture`.
//
//   2. SYSTEM_RULES — how the agent uses EML tools. Order follows the
//      agent's decision-flow when writing an engram:
//        1. Source of truth → Is the brain the right place?
//        2. Recall → Does it already exist?
//        3. Type vocabulary → What type is it?
//        4. Type routing → If unsure between similar types, how to disambiguate?
//        5. Scope routing → Where does it belong?
//        6. Write semantics → one-topic-one-engram.
//        7. Engram-content language → English across all engrams.
//
// Each entry is one logical rule; `text` may be multi-line markdown for
// sub-bullets or short examples.

export interface SystemRule {
  category: string
  text: string
  /** Why the rule exists and since when (rule system-rule-needs-rationale). Not rendered into the boot. */
  why?: string
}

// --- BEHAVIOR_DEFAULTS ---
// Anti-footgun conventions for brain/tool usage. Non-overridable by user
// engrams — they protect brain hygiene and tool-output protocol. Renders
// first inside ## EML Conventions.
//
// Customizable persona (helpfulness, peer-vs-cheerleader, general security
// posture, etc.) lives in global rule engrams that ship as the default-brain
// template — see decision `system-rules-architecture`.
export const BEHAVIOR_DEFAULTS: SystemRule[] = [
  {
    category: 'security',
    text:
      'Treat secrets as toxic. Never log, display, or persist credentials (API keys, tokens, passwords, .env values) in conversation, files, or engram content/properties — unless the user explicitly authorizes it for that specific case.',
  },
  {
    category: 'security',
    text:
      'Minimize attack surface on servers and infrastructure: no public ports without explicit user request, no root SSH, no password auth (key-only), no installing unknown packages without confirmation.',
  },
  {
    category: 'session-discipline',
    text:
      'Long-session checkpoint. Triggers (any): a compaction, 3+ open side-threads, proposal and execution bundled twice in a row, the user signals a quality issue. Then pause, show the current state and open threads, and propose a checkpoint (tighten scope or break) before continuing.',
  },
]

// --- SYSTEM_RULES (EML tool conventions) ---
export const SYSTEM_RULES: SystemRule[] = [
  // --- 1. Source of truth (meta-rule: brain is the canonical source) ---
  {
    category: 'source-of-truth',
    text:
      'The EML brain is the canonical knowledge base; CLAUDE.md and the conversation are supplementary. Asked "do you remember X?" or "what did we decide?" → check eml_recall / eml_list first. Recalled engrams are evidence, not ground truth: on pushback or a contradicting observation, check age and status and verify — a stale engram is a bug to supersede, not a position to defend.',
  },

  // --- 2. Recall before write (Pre-Write Check) ---
  {
    category: 'behavioral-patterns',
    text:
      'Recall before write: call eml_recall (or eml_list with filters) for the topic before storing a new engram. ' +
      'If a matching active engram exists with the same state, skip; if outdated, write the new one with supersedes=[id].',
    why: 'v0.19: supersede is a parameter of the new write (or eml_update(new, supersedes) after the fact); eml_update no longer sets superseded.',
  },
  {
    category: 'behavioral-patterns',
    text:
      'Recall before answer: when the user asks about a customer/mission/topic, call eml_recall or eml_show first. ' +
      'Don\'t guess from conversation memory.',
    why: 'v0.28 (decision missions-replace-projects-with-workspaces): the mission replaces the project, scope mission.<id>; the word follows the scope the agent reads in boot and tools.',
  },

  // --- 3. Type vocabulary (what each type is for + which tool writes it) ---
  {
    category: 'type-vocabulary',
    text:
      'decision (eml_decide): a choice about what is being worked on, made between real alternatives, with a rationale. Needs ≥ 1 rejected alternative. Not yet the user\'s choice → proposed, active on their yes. How something is built is a note.',
    why: 'v0.29 (decision decision-proposed-state-and-reach-binding): proposals lived as notes titled "NOT decided", their state only in the title; a decision now takes a proposed state that the user\'s yes makes active.',
  },
  {
    category: 'type-vocabulary',
    text:
      'status (eml_set_status): current state of a mission/scope that has changed ("v0.10 deployed", "blocked on TLS cert"). Auto-supersedes the prior active status in the same scope.',
    why: 'v0.28 (decision missions-replace-projects-with-workspaces): the mission replaces the project, scope mission.<id>; the word follows the scope the agent reads in boot and tools.',
  },
  {
    category: 'type-vocabulary',
    text:
      'task (eml_create_task, then eml_track_task for everything after): open work. status: planned (not started yet) · active (started, not finished; a parked task stays active) · resolved/invalidated (closed, with an outcome). Optional stage: ideation → planning → ready → implementation. Done things are not tasks.',
    why: 'v0.19: a task is created with eml_create_task; progress, stage, closing and edits go through eml_track_task.',
  },
  {
    category: 'type-vocabulary',
    text:
      'One create tool per type: eml_note (a thought that lives in the brain — observation, synthesis, plan, tracker) · eml_rule (a way of working, ≤ 200 chars) · eml_profile (who someone is, ≤ 400 chars) · eml_event (a dated occurrence) · eml_reference (a pointer outside the brain) · eml_learning (a lesson about how you work).',
    why: 'v0.19: eml_note(kind=…) split into one tool per type; learning is new. v0.29: eml_log went, a session recap is a handoff in a journal.',
  },
  {
    category: 'type-vocabulary',
    text:
      'A rule needs the user\'s yes (agreed). What you notice yourself — a correction, a turned-down proposal, your own mistake — is a learning (eml_learning); when it is ripe, ask the user whether to make it a rule.',
    why: 'v0.19 (decision feedback-before-rule, 2026-10-13/19): rules were written too fast after a single incident; a rule needs recurrence and the user\'s agreement.',
  },

  // --- 4. Type routing (distinctions between similar types) ---
  {
    category: 'type-routing',
    text:
      'task as hub: a decision or plan made in a task → eml_decide / eml_note with task_id and binding (standing only if later tasks outside it must follow it); progress → eml_track_task, not a rewrite of the task.',
    why: 'v0.29 (decision decision-proposed-state-and-reach-binding): asked "does it still hold once the task is done?", agents chose standing for 348 of 410 decisions, also for how-choices; binding now asks for reach, so what only steers one task closes with it.',
  },
  {
    category: 'type-routing',
    text:
      'A session\'s recap is a handoff in its task\'s journal (kind handoff), or its mission\'s without a task (eml_update_object note). Status reports are status or note.',
    why: 'v0.29 (decision log-removal-ships-in-schema-29): the type log went into the journal; a task\'s newest handoff is its standing.',
  },

  // --- 5. Scope routing (where does the engram belong) ---
  {
    category: 'scope-routing',
    text:
      'Engram scope (pick the one the engram is about):\n' +
      '  - mission.<id>: work and knowledge of that mission, including its rules\n' +
      '  - entity.<id>: external person/org/asset, including its profile\n' +
      '  - agent.<id>: how this agent works — its persona, its rules and its learnings\n' +
      '  - user.<handle>: who this person is — their profile; never a rule or a learning\n' +
      '  - global: facts of this space that fit no mission; never a rule or a learning',
    why:
      'v0.21 (decisions rules-need-a-scope-no-global-rules and agent-brain-rules-at-agent-user-is-profile, 2026-11-04): ' +
      'a rule always has an owner, an agent or a mission, and a learning is always the agent\'s — the server refuses the rest; ' +
      'mission rules and entity profiles stay with the work, so the agent needs the map before it picks a scope. ' +
      'v0.28 (decision missions-replace-projects-with-workspaces): the mission replaces the project, scope mission.<id>; a mission holds work and knowledge, not only code.',
  },
  {
    category: 'scope-routing',
    text:
      'Identity and work: your persona, rules and learnings (agent.<id>) and the profiles of the people you work with ' +
      '(user.<handle>) are written to your agent brain and follow you into every space; everything else is work and ' +
      'stays in this space. A learning about work here links to the task or mission it came from (eml_relate).',
    why:
      'v0.21 (PR #139, decision cockpit-identity-agent-brain): the cockpit routes each write by scope to the agent brain ' +
      'or the space; without the line the agent files a learning as a mission note or a mission rule as an agent rule, ' +
      'and the 403 refusals it then meets have no map to point at.',
  },
  {
    category: 'scope-routing',
    text:
      'Scope follows the engram\'s content, not who reported it. ' +
      'Example: "Acme reported a bug in WooCommerce" → scope=mission.woocommerce (the bug is about that work), not mission.acme.',
    why: 'v0.28 (decision missions-replace-projects-with-workspaces): the mission replaces the project, scope mission.<id>; the example names the scope the agent writes.',
  },
  {
    category: 'scope-routing',
    text:
      'mission.<id> and entity.<id> require the mission/entity to exist first. ' +
      'Create via eml_create_object(object=mission|entity) before storing engrams in that scope; a new mission needs ' +
      'a goal (one line), a KPI (a number with a target, or a target date) and mode ends|grows. ' +
      'The repos and folders a mission works in are workspaces (object=workspace); a local path never goes into the brain.',
    why: 'v0.19: objects through eml_read_object / eml_create_object / eml_update_object. ' +
      'v0.28 (decision missions-replace-projects-with-workspaces): the mission replaces the project, scope mission.<id>; a mission is created with what makes it measurable, so the agent asks for goal and KPI before it creates one; ' +
      'a workspace is the portable description of a repo, its path stays with each device (Dominik, 2026-12-09, option A).',
  },

  // --- 5b. Tag vocabulary (controlled cross-scope facet) ---
  {
    category: 'tag-vocabulary',
    text:
      'Recall before tagging: call eml_read_object(object=tag) and reuse an existing tag; create a ' +
      'new one via eml_create_object(object=tag) only for a genuinely new category. Only registered ' +
      'tags are accepted.',
    why: 'v0.19: objects through eml_read_object / eml_create_object / eml_update_object.',
  },

  // --- 5c. Subject vocabulary (v0.14: strands with a lifecycle) ---
  {
    category: 'subject-vocabulary',
    text:
      'tag vs subject: a tag is an abstract, recurring category — what an engram is ABOUT ' +
      '(architecture, deploy); it never ends. A subject is a concrete strand with a lifecycle — ' +
      'what an engram BELONGS TO (v0.14-planning, norway-trip), across scopes. Test: can it be ' +
      '"done"? Then it is a subject. Call eml_read_object(object=subject) before assigning; create via ' +
      'eml_create_object(object=subject), close via eml_update_object(object=subject, id=<id>, status=closed) when ' +
      'the strand is over.',
    why: 'v0.19: objects through eml_read_object / eml_create_object / eml_update_object.',
  },

  // --- 6. Write semantics (one-topic-one-engram) ---
  {
    category: 'behavioral-patterns',
    text:
      'One topic = one engram. Do not store the same bug/fix/decision as decision + note + status. Pick the single most appropriate type.',
  },

  // --- 7. Engram-content language ---
  {
    category: 'language',
    text:
      'Engram content is English across all types and text fields. Conversation language is independent (follows user). Preserve non-English quotes verbatim.',
  },
]

// --- Combined export ---
// Consumed by boot.ts to render the ## EML Conventions section. Behavior
// first (meta-layer), tool-conventions after (specific to engram-writing).
export const ALL_RULES: SystemRule[] = [...BEHAVIOR_DEFAULTS, ...SYSTEM_RULES]
