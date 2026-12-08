// Missions: the page that answers "is each mission getting there?". A mission is a brain project, called a mission
// in the UI only. Pure rules here, so they are tested without a browser; the page is components/missions.
import { useQueries, useQuery } from '@tanstack/react-query';

import { brainGet, brainPut } from '@/lib/api';
import { agentName, type Board, boardColumnOf, type BoardTask, cardWaiting, closedAsTask, ENDED, lastActive, TURN_META } from '@/lib/task-board';
import type { Engram, ListResponse, Project, ProjectBrainState, ProjectsResponse } from '@/lib/types';

/** A brain project of one space, as the Missions page shows it. */
export interface Mission extends Project { spaceId: string; spaceName: string }

export const missionKey = (m: Pick<Mission, 'spaceId' | 'id'>): string => `${m.spaceId}/${m.id}`;

// ---- KPI ----

/**
 * A mission's KPI, read from its project's metadata: string keys kpi_label, kpi_unit, kpi_start, kpi_target,
 * kpi_value. No history, so no trend. Missing or not a number: no KPI.
 */
export interface Kpi {
  label: string; value: string; target: string; start: string | null; pct: number;
  /** The value without its unit, for the overview's large number. */
  amount: string;
  /** The share of the way as shown: "<1%" once there is any progress, ">99%" until the target is reached. */
  share: string;
}

/** A KPI number as the mission reads it: plain digits with one decimal point or comma; anything else is no number. */
export const kpiNumber = (raw: unknown): number | null => {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  // Plain digits with one decimal point or one decimal comma ("1.5", "1,5"); no thousands separators.
  const text = raw.trim();
  if (!/^-?\d+([.,]\d+)?$/.test(text)) return null;
  // "1,500" could be one and a half or fifteen hundred: refused.
  if (/,\d{3}$/.test(text)) return null;
  const n = Number(text.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

/** A number with its unit: "41", "99.9%", "120 k€" (a unit of letters or several signs gets a space). */
export function withUnit(n: number, unit: string): string {
  const text = Number.isInteger(n) ? n.toLocaleString('en') : n.toLocaleString('en', { maximumFractionDigits: 2 });
  if (!unit) return text;
  return unit === '%' ? `${text}%` : `${text} ${unit}`;
}

export function kpiOf(metadata: Record<string, unknown> | null | undefined): Kpi | null {
  if (!metadata) return null;
  const value = kpiNumber(metadata.kpi_value);
  const target = kpiNumber(metadata.kpi_target);
  if (value === null || target === null) return null;
  const start = kpiNumber(metadata.kpi_start);
  const unit = typeof metadata.kpi_unit === 'string' ? metadata.kpi_unit.trim() : '';
  const label = typeof metadata.kpi_label === 'string' && metadata.kpi_label.trim() ? metadata.kpi_label.trim() : 'KPI';
  const from = start ?? 0;
  // The share of the way from the start to the target; a target below the start (fewer hours, lower churn) works too.
  const span = target - from;
  const raw = span === 0 ? (value === target ? 1 : 0) : (value - from) / span;
  const pct = Math.round(Math.min(1, Math.max(0, raw)) * 100);
  const share = pct === 0 && raw > 0 ? '<1%' : pct === 100 && raw < 1 ? '>99%' : `${pct}%`;
  return { label, value: withUnit(value, unit), target: withUnit(target, unit), start: start === null ? null : withUnit(start, unit), pct, amount: withUnit(value, ''), share };
}

/** The KPI fields as typed: label, unit, start, current value, target. */
export type KpiFields = { label: string; unit: string; start: string; value: string; target: string };
export const NO_KPI: KpiFields = { label: '', unit: '', start: '', value: '', target: '' };

/**
 * The KPI as project metadata, or an error. Nothing typed: no KPI. A KPI needs a target; start defaults to 0 and the
 * current value to the start. Every number must be one the Missions page can read.
 */
export function kpiMetadata(kpi: KpiFields): { metadata?: Record<string, string>; error?: string } {
  const t = { label: kpi.label.trim(), unit: kpi.unit.trim(), start: kpi.start.trim(), value: kpi.value.trim(), target: kpi.target.trim() };
  if (!t.label && !t.unit && !t.start && !t.value && !t.target) return {};
  if (!t.target) return { error: 'A KPI needs a target.' };
  for (const [name, raw] of [['Start', t.start], ['Current value', t.value], ['Target', t.target]] as const) {
    if (raw && kpiNumber(raw) === null) return { error: `${name} must be a plain number, like 40 or 99.5.` };
  }
  const start = t.start || '0';
  const metadata: Record<string, string> = { kpi_start: start, kpi_value: t.value || start, kpi_target: t.target };
  if (t.label) metadata.kpi_label = t.label;
  if (t.unit) metadata.kpi_unit = t.unit;
  return { metadata };
}

/** The KPI keys a mission's metadata holds (kpiOf reads them). */
const KPI_KEYS = ['kpi_label', 'kpi_unit', 'kpi_start', 'kpi_value', 'kpi_target'] as const;

/** The KPI fields filled with what the mission has now, as text the dialog edits. */
export function kpiFieldsOf(metadata: Record<string, unknown> | null | undefined): KpiFields {
  const text = (key: string) => {
    const v = metadata?.[key];
    return typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
  };
  return { label: text('kpi_label'), unit: text('kpi_unit'), start: text('kpi_start'), value: text('kpi_value'), target: text('kpi_target') };
}

/**
 * The mission's metadata with its KPI replaced: every kpi_* key goes, the new ones come in, the other keys stay.
 * The brain replaces the whole map on an update, so the other keys must be sent along.
 */
export function withKpi(metadata: Record<string, unknown> | null | undefined, kpi: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(metadata ?? {})) {
    if ((KPI_KEYS as readonly string[]).includes(k)) continue;
    if (typeof v === 'string') out[k] = v;
    else if (v !== null && v !== undefined) out[k] = String(v);
  }
  return { ...out, ...(kpi ?? {}) };
}

/** Changes a mission in its own space's brain: name, goal, description, metadata or status (PUT /object/project/:id). */
export function updateMission(
  m: Pick<Mission, 'id' | 'spaceId'>,
  patch: { goal?: string | null; description?: string | null; metadata?: Record<string, string> | null; status?: 'active' | 'archived' },
): Promise<unknown> {
  return brainPut(`/object/project/${encodeURIComponent(m.id)}`, patch, m.spaceId);
}

// ---- the tree ----

/** A mission with where it sits in the tree: its depth (0 for a top mission) and its sub-missions' keys. */
export interface MissionNode { mission: Mission; key: string; depth: number; parentKey: string | null; children: string[] }

const MAX_DEPTH = 5;

/**
 * The active missions in tree order: each top mission, then its sub-missions (parent_project in the same space)
 * indented under it. Within a level the most recently active first; `activity` gives each key its last activity.
 */
export function missionTree(missions: readonly Mission[], activity: (key: string) => number): MissionNode[] {
  const shown = missions.filter((m) => m.status === 'active');
  const byKey = new Map(shown.map((m) => [missionKey(m), m]));
  const parentOf = (m: Mission): string | null => {
    if (!m.parent_project) return null;
    const key = `${m.spaceId}/${m.parent_project}`;
    return byKey.has(key) && key !== missionKey(m) ? key : null;
  };
  const kids = new Map<string | null, Mission[]>();
  for (const m of shown) {
    const p = parentOf(m);
    kids.set(p, [...(kids.get(p) ?? []), m]);
  }
  const order = (list: Mission[]) => [...list].sort((a, b) => activity(missionKey(b)) - activity(missionKey(a)) || a.name.localeCompare(b.name));
  const out: MissionNode[] = [];
  const seen = new Set<string>();
  const walk = (m: Mission, depth: number, parentKey: string | null) => {
    const key = missionKey(m);
    if (seen.has(key)) return;
    seen.add(key);
    const children = order(kids.get(key) ?? []);
    out.push({ mission: m, key, depth: Math.min(depth, MAX_DEPTH), parentKey, children: children.map(missionKey) });
    for (const c of children) walk(c, depth + 1, key);
  };
  for (const m of order(kids.get(null) ?? [])) walk(m, 0, null);
  // A cycle in parent_project leaves missions no root reaches: they show as top missions.
  for (const m of order(shown.filter((x) => !seen.has(missionKey(x))))) walk(m, 0, null);
  return out;
}

/** A mission's key and the keys of all its sub-missions, at any depth. */
export function withSubMissions(key: string, nodes: readonly MissionNode[]): Set<string> {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const out = new Set<string>();
  const add = (k: string) => {
    if (out.has(k)) return;
    out.add(k);
    for (const c of byKey.get(k)?.children ?? []) add(c);
  };
  add(key);
  return out;
}

const taskMissionKey = (t: Pick<BoardTask, 'spaceId' | 'project'>): string | null => (t.project ? `${t.spaceId}/${t.project}` : null);

/** The tasks of a set of missions: a mission and its sub-missions, whose tasks count into it. */
export function tasksIn(board: Pick<Board, 'tasks'>, keys: ReadonlySet<string>): BoardTask[] {
  return board.tasks.filter((t) => { const k = taskMissionKey(t); return k !== null && keys.has(k); });
}

/** What a mission's tasks count: those that wait for the viewer, those running, and all open ones. */
export interface MissionCounts { needYou: number; running: number; total: number }

export function countsOf(tasks: readonly BoardTask[], viewer: string, now: number): MissionCounts {
  const counts = { needYou: 0, running: 0, total: 0 };
  for (const t of tasks) {
    const column = boardColumnOf(t, now);
    if (!column || column === 'done') continue;
    counts.total += 1;
    if (column === 'running') counts.running += 1;
    if (column === 'waiting' && cardWaiting(t, viewer)?.you) counts.needYou += 1;
  }
  return counts;
}

/** "1 running · 31 tasks"; the part that needs the viewer is shown on its own, in front. */
export function countsLine(c: MissionCounts): string {
  if (c.total === 0) return 'No open tasks';
  return [c.running > 0 ? `${c.running} running` : null, `${c.total} task${c.total === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
}

/** When anything last moved in a mission: its tasks, else the project itself. */
export function missionActivity(mission: Pick<Mission, 'updated_at'>, tasks: readonly BoardTask[]): number {
  const own = Date.parse(mission.updated_at);
  return Math.max(Number.isFinite(own) ? own : 0, ...tasks.map((t) => lastActive(t) ?? 0));
}

/** Who is on a mission: its owner first, then the owners and agents of its open tasks. */
export function peopleOn(mission: Pick<Mission, 'owner'>, tasks: readonly BoardTask[]): string[] {
  const out: string[] = [];
  const add = (p: string | null | undefined) => { if (p && !out.includes(p)) out.push(p); };
  add(mission.owner);
  for (const t of tasks) { add(t.owner); add(t.agent); }
  return out;
}

// ---- the latest update ----

/** A mission's update: the brain's status entry for its project (state, next step, who, when). */
export interface MissionUpdate { id: string; state: string; next: string | null; by: string | null; agent: boolean; at: string }

export function updateOf(e: Engram & { agent?: string | null }): MissionUpdate {
  const p = e.properties ?? {};
  const state = typeof p.state === 'string' && p.state.trim() ? p.state.trim() : e.content.split('\n')[0];
  const next = typeof p.next_step === 'string' && p.next_step.trim() ? p.next_step.trim() : null;
  const by = e.agent ?? e.ingested_by;
  return { id: e.id, state, next, by: by ?? null, agent: Boolean(e.agent), at: e.created_at };
}

const missionStateKey = (m: Pick<Mission, 'spaceId' | 'id'>) => ['mission-state', m.spaceId, m.id] as const;

/** The mission's brain page (its current status among it), from its own space. */
export function useMissionState(m: Pick<Mission, 'spaceId' | 'id'>, enabled = true) {
  return useQuery({
    queryKey: missionStateKey(m),
    queryFn: () => brainGet<ProjectBrainState>(`/project/${encodeURIComponent(m.id)}`, undefined, m.spaceId),
    enabled,
    staleTime: 60_000,
  });
}

/** The newest status of a mission's brain page, as an update; null when it has none. */
export function latestUpdate(state: ProjectBrainState | undefined): MissionUpdate | null {
  const newest = [...(state?.current_status ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  return newest ? updateOf(newest) : null;
}

/** Earlier updates (the status entries the brain keeps as superseded), newest first. */
export function useEarlierUpdates(m: Pick<Mission, 'spaceId' | 'id'>, enabled: boolean) {
  return useQuery({
    queryKey: ['mission-updates', m.spaceId, m.id] as const,
    queryFn: () => brainGet<ListResponse>(`/project/${encodeURIComponent(m.id)}/engrams`, { type: 'status', status: 'superseded', limit: 50 }, m.spaceId),
    enabled,
    staleTime: 60_000,
    select: (res) => res.engrams.map(updateOf).sort((a, b) => b.at.localeCompare(a.at)),
  });
}

/** Every space's brain projects, each from its own space. A space that fails is named, the others still show. */
export function useMissions(spaces: Board['spaces'] | undefined) {
  const list = spaces ?? [];
  const results = useQueries({
    queries: list.map((s) => ({
      queryKey: ['missions', s.id] as const,
      queryFn: () => brainGet<ProjectsResponse>('/projects', undefined, s.id),
      staleTime: 60_000,
    })),
  });
  const missions: Mission[] = [];
  const failed: Array<{ spaceId: string; name: string; retry: () => void }> = [];
  results.forEach((r, i) => {
    const s = list[i];
    if (r.data) for (const p of r.data.projects) missions.push({ ...p, spaceId: s.id, spaceName: s.name });
    if (r.isError) failed.push({ spaceId: s.id, name: s.name, retry: () => { void r.refetch(); } });
  });
  return { missions, failed, loading: !spaces || results.some((r) => r.isPending) };
}

// ---- the journal ----

/** One line of a mission's journal: what happened to which task, and when, built from the board. */
export interface JournalLine { at: string; taskId: string; spaceId: string; task: string; what: string }

const turnWords = (to: string | null): string => {
  if (!to) return 'left the board';
  if (to === 'done') return 'done';
  return TURN_META[to as keyof typeof TURN_META]?.name.toLowerCase() ?? to;
};

/**
 * What happened in a mission, newest first, from what the board already carries: turn changes (the board keeps the
 * last 40 across all spaces), ended sessions with their result, and tasks that closed. It can be thin.
 */
export function journalOf(board: Pick<Board, 'tasks' | 'closed' | 'events'>, keys: ReadonlySet<string>, limit = 30): JournalLine[] {
  const inMission = (t: Pick<BoardTask, 'spaceId' | 'project'>) => { const k = taskMissionKey(t); return k !== null && keys.has(k); };
  const tasks = board.tasks.filter(inMission);
  const byId = new Map(tasks.map((t) => [`${t.spaceId}/${t.id}`, t]));
  const name = (t: Pick<BoardTask, 'title' | 'displayTitle'>) => t.displayTitle || t.title;
  const lines: JournalLine[] = [];
  for (const e of board.events) {
    const t = byId.get(`${e.spaceId}/${e.taskId}`);
    if (t) lines.push({ at: e.at, taskId: t.id, spaceId: t.spaceId, task: name(t), what: `now ${turnWords(e.to)}` });
  }
  for (const t of tasks) {
    for (const r of t.earlierRuns ?? []) {
      if (!r.endedAt) continue;
      const who = agentName(r.agent ?? r.member);
      lines.push({ at: r.endedAt, taskId: t.id, spaceId: t.spaceId, task: name(t), what: r.result ? `${who}: ${r.result}` : `${who} ended a session` });
    }
  }
  for (const c of board.closed ?? []) {
    if (!c.closedAt || !inMission(c)) continue;
    const t = closedAsTask(c);
    lines.push({ at: c.closedAt, taskId: t.id, spaceId: t.spaceId, task: name(t), what: [ENDED[c.status]?.toLowerCase() ?? 'closed', c.outcome].filter(Boolean).join(': ') });
  }
  return lines.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}
