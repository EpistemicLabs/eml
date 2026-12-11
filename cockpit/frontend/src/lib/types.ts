// Mirror of the EML core API shapes we consume (read-only subset).
// Ported from packages/web/lib/types.ts. Source of truth: packages/core/src/types.ts.

export type EngramType =
  | "decision"
  | "rule"
  | "profile"
  | "status"
  | "task"
  | "event"
  | "log"
  | "reference"
  | "note"
  | "learning"; // v0.19

export type EngramStatus =
  | "planned"
  | "active"
  | "superseded"
  | "invalidated"
  | "resolved";

export type Significance = "critical" | "high" | "normal" | "low" | "trivial";

export type RelationType =
  | "supports"
  | "contradicts"
  | "supersedes"
  | "derived_from"
  | "refines"
  | "related_to"
  | "blocks"
  | "part_of"; // v0.15: child task → parent task

export type ProjectStatus = "active" | "paused" | "done" | "archived";

export interface Engram {
  id: string;
  content: string;
  type: EngramType;
  scope: string;
  title: string | null;
  status: EngramStatus;
  significance: Significance;
  properties: Record<string, unknown> | null;
  ingested_by: string | null;
  /** The agent that wrote it for ingested_by (null when the person wrote it themself). */
  agent?: string | null;
  ingestion_method: string | null;
  session_id: string | null;
  /** v0.19: the software that wrote it (cockpit-notes, …), and the session's model and harness. */
  origin?: string | null;
  model?: string | null;
  harness?: string | null;
  created_at: string;
  updated_at: string;
  tags: string[];
  /** v0.20: due for a review, computed by the brain at read time. */
  review_due: boolean;
  /** v0.14: subject ids this engram belongs to (cross-scope strands). */
  subjects: string[];
  relations?: Relation[];
  /** v0.19: the engram's entries, oldest first (GET /engram/:id): a task's journal, a learning's evidence, review confirmations. */
  entries?: Entry[];
  /** v0.19: a task's bound decisions and notes (binding task, still active). */
  bound?: BoundItem[];
  /** v0.19: a learning's ripeness. */
  learning?: LearningState;
}

/** v0.19: an engram's append-only entry. note/change = task journal, evidence = learning, review = confirmation. */
export type EntryKind = "note" | "change" | "evidence" | "review";

export interface Entry {
  id: string;
  engram_id: string;
  kind: EntryKind;
  at: string;
  author: string | null;
  session_id: string | null;
  model: string | null;
  stage: TaskStage | null;
  text: string;
  /** v0.29: who wrote it — brain (a change it recorded), cockpit (its own lines), agent (an agent's claim), person (their own words). */
  writer?: "brain" | "cockpit" | "agent" | "person";
  /** v0.29: what a note is (progress, decision, blocker, handoff, correction; the cockpit's parked, wake_up …). */
  note_kind?: string | null;
  /** v0.29: how an agent knew what its note says. */
  how?: "observed" | "inferred" | "told" | "decided" | null;
  source: "user" | "observed" | "self" | null;
  stance: "supports" | "contradicts" | "declined" | null;
  quote: string | null;
  rule_id: string | null;
}

/** v0.19: a decision or note bound to a task. */
export interface BoundItem {
  id: string;
  type: EngramType;
  title: string | null;
  status: EngramStatus;
}

export type LearningStateName = "collecting" | "ripe" | "unclear" | "paused";

export interface LearningState {
  state: LearningStateName;
  supporting_sessions: number;
  /** Supporting evidence without a session id; it does not count toward the sessions. */
  unsessioned_evidence: number;
  from_user: boolean;
  open_contradiction: boolean;
  declined_at: string | null;
}

/**
 * v0.19: the named fields of each type, in display order (core fields.ts
 * TYPE_FIELDS). Anything else in properties is shown under "other".
 */
export const TYPE_FIELD_ORDER: Record<EngramType, readonly string[]> = {
  decision: ["rationale", "alternatives", "binding", "review_due_at", "detail"],
  rule: ["applies", "trigger", "why", "agreed", "rule_type", "detail", "review_due_at"],
  profile: ["core", "detail", "review_due_at"],
  status: ["state", "next_step", "blockers", "detail"],
  task: ["intent", "context", "priority", "assignee_ids", "due_date", "blockers", "stage", "outcome", "checkpoint", "depends_on", "goal", "waiting_on", "waits"],
  event: ["occurred_at", "change_type", "source_url", "detail"],
  log: ["what", "landed", "next", "open_threads", "detail"],
  reference: ["source", "source_name", "checked_at", "detail"],
  note: ["binding", "detail"],
  learning: [],
};

// v0.15: task stage (optional maturity) and journal entries.
export const TASK_STAGES = ["ideation", "planning", "ready", "implementation"] as const;
export type TaskStage = (typeof TASK_STAGES)[number];

/** What each stage means — tooltip text wherever a stage is shown. */
export const TASK_STAGE_HINTS: Record<TaskStage, string> = {
  ideation: "noted, not worked out yet",
  planning: "options and trade-offs being weighed",
  ready: "decided — decisions and plan settled, ready to implement",
  implementation: "being built",
};

/** v0.15 name of a journal line; v0.19 it is an Entry of kind note or change. */
export type TaskEntry = Entry;

/** v0.15: a task's stage, if it carries a valid one. */
export function taskStage(e: Pick<Engram, "type" | "properties">): TaskStage | null {
  const s = e.type === "task" ? e.properties?.stage : undefined;
  return typeof s === "string" && (TASK_STAGES as readonly string[]).includes(s) ? (s as TaskStage) : null;
}

// v0.14: a subject — a concrete strand with a lifecycle (the "heavy facet").
export type SubjectStatus = "active" | "closed";

export interface Subject {
  id: string;
  name: string;
  description: string | null;
  status: SubjectStatus;
  /** Members across the whole brain (every scope, any engram status). */
  engram_count: number;
  created_at: string;
  updated_at: string;
}

export interface SubjectsResponse {
  count: number;
  subjects: Subject[];
}

export interface Relation {
  id: string;
  source_id: string;
  target_id: string;
  relation: RelationType;
  detection_method: string;
  strength: number;
  explanation: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

/** A mission's KPI (brain schema 28): a number with its target, a target date, or both. */
export interface MissionKpi {
  label?: string;
  unit?: string;
  start?: number;
  value?: number;
  target?: number;
  due?: string;
}

export interface MissionMilestone {
  title: string;
  goal?: string;
  state: "open" | "reached" | "dropped";
  due?: string;
}

/** A brain mission (the project before brain schema 28; the type keeps its name in the cockpit's code). */
export interface Project {
  id: string;
  name: string;
  status: ProjectStatus;
  /** ends: done when its goal is reached · grows: ongoing, milestone by milestone. */
  mode: "ends" | "grows";
  goal: string | null;
  /** Why the mission matters (the project's description before schema 28). */
  intent: string | null;
  kpi: MissionKpi | null;
  milestones: MissionMilestone[] | null;
  owner: string | null;
  agent: string | null;
  autonomy: "before" | "after" | "none" | null;
  parent_mission: string | null;
  follows: string | null;
  started_at: string | null;
  ended_at: string | null;
  metadata: Record<string, unknown> | null;
  /** v0.19: what the mission's status is about. */
  status_tracks?: string | null;
  /** The workspaces it works in, by id. */
  workspaces: string[];
  created_at: string;
  updated_at: string;
}

/** A repo or folder missions work in (brain schema 28); its path stays with each device's cockpit. */
export interface Workspace {
  id: string;
  name: string;
  kind: "repo" | "folder";
  repo_url: string | null;
  description: string | null;
  status: "active" | "archived";
  missions: string[];
  created_at: string;
  updated_at: string;
}

export interface ProjectBrainState {
  mission: Project;
  scope: string;
  current_status: Engram[];
  open_tasks: Engram[];
  recent_decisions: Engram[];
  recent_logs: Engram[];
  rules?: Engram[];
  relations?: Relation[];
}

export interface ListResponse {
  count: number;
  engrams: Engram[];
}

export interface ProjectsResponse {
  count: number;
  projects: Project[];
}

/** GET /missions of the brain. */
export interface MissionsResponse {
  count: number;
  missions: Project[];
}

export interface StatsResponse {
  total_engrams: number;
  by_type: Record<string, number>;
  by_scope: Record<string, number>;
  agents: number;
  missions: number;
  users: number;
}
