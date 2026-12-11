// Missions: the page that answers "is each mission getting there?". A mission is the brain's mission (schema 28). Pure rules here, so they are tested without a browser; the page is components/missions.
import { useQueries, useQuery } from '@tanstack/react-query';

import { brainGet, brainPut } from '@/lib/api';
import { agentName, type Board, boardColumnOf, type BoardTask, cardWaiting, closedAsTask, ENDED, lastActive, TURN_META } from '@/lib/task-board';
import type { Engram, ListResponse, MissionKpi, MissionsResponse, Project, ProjectBrainState, Workspace } from '@/lib/types';

/** A brain project of one space, as the Missions page shows it. */
export interface Mission extends Project { spaceId: string; spaceName: string }

export const missionKey = (m: Pick<Mission, 'spaceId' | 'id'>): string => `${m.spaceId}/${m.id}`;

// ---- KPI ----

/**
 * A mission's KPI as the page shows it, from the brain's kpi field (schema 28): a number with its target, a target
 * date, or both. No history, so no trend. measure is null for a KPI that is only a target date.
 */
export interface Kpi {
  label: string;
  measure: { value: string; target: string; start: string | null; pct: number; amount: string; share: string } | null;
  /** The target date, YYYY-MM-DD, when the KPI has one. */
  due: string | null;
}

/** A KPI number as typed: plain digits with one decimal point or comma; anything else is no number. */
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

export function kpiOf(kpi: MissionKpi | null | undefined): Kpi | null {
  if (!kpi) return null;
  const due = typeof kpi.due === 'string' && kpi.due ? kpi.due.slice(0, 10) : null;
  const label = kpi.label?.trim() || 'KPI';
  const target = typeof kpi.target === 'number' && Number.isFinite(kpi.target) ? kpi.target : null;
  if (target === null) return due ? { label, measure: null, due } : null;
  const unit = kpi.unit?.trim() ?? '';
  const start = typeof kpi.start === 'number' ? kpi.start : null;
  const from = start ?? 0;
  const value = typeof kpi.value === 'number' ? kpi.value : from;
  // The share of the way from the start to the target; a target below the start (fewer hours, lower churn) works too.
  const span = target - from;
  const raw = span === 0 ? (value === target ? 1 : 0) : (value - from) / span;
  const pct = Math.round(Math.min(1, Math.max(0, raw)) * 100);
  const share = pct === 0 && raw > 0 ? '<1%' : pct === 100 && raw < 1 ? '>99%' : `${pct}%`;
  return {
    label, due,
    measure: { value: withUnit(value, unit), target: withUnit(target, unit), start: start === null ? null : withUnit(start, unit), pct, amount: withUnit(value, ''), share },
  };
}

/** The KPI fields as typed: label, unit, start, current value, target and the target date. */
export type KpiFields = { label: string; unit: string; start: string; value: string; target: string; due: string };
export const NO_KPI: KpiFields = { label: '', unit: '', start: '', value: '', target: '', due: '' };

/**
 * The KPI as the brain stores it, or an error. A mission needs one (brain schema 28): a target, a target date, or
 * both. Start defaults to 0 and the current value to the start. Every number must be a plain number.
 */
export function kpiValue(kpi: KpiFields): { kpi?: MissionKpi; error?: string } {
  const t = { label: kpi.label.trim(), unit: kpi.unit.trim(), start: kpi.start.trim(), value: kpi.value.trim(), target: kpi.target.trim(), due: kpi.due.trim() };
  if (!t.target && !t.due) return { error: 'A mission needs a KPI: a target to reach, a target date, or both.' };
  if (!t.target && (t.start || t.value)) return { error: 'A KPI with a start or current value needs a target.' };
  for (const [name, raw] of [['Start', t.start], ['Current value', t.value], ['Target', t.target]] as const) {
    if (raw && kpiNumber(raw) === null) return { error: `${name} must be a plain number, like 40 or 99.5.` };
  }
  if (t.due && !/^\d{4}-\d{2}-\d{2}$/.test(t.due)) return { error: 'The target date is a date, like 2027-03-31.' };
  const out: MissionKpi = {};
  if (t.label) out.label = t.label;
  if (t.unit) out.unit = t.unit;
  if (t.target) {
    const start = kpiNumber(t.start || '0')!;
    out.start = start;
    out.value = t.value ? kpiNumber(t.value)! : start;
    out.target = kpiNumber(t.target)!;
  }
  if (t.due) out.due = t.due;
  return { kpi: out };
}

/** The KPI fields filled with what the mission has now, as text the dialog edits. */
export function kpiFieldsOf(kpi: MissionKpi | null | undefined): KpiFields {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
  return {
    label: kpi?.label ?? '', unit: kpi?.unit ?? '', start: num(kpi?.start), value: num(kpi?.value), target: num(kpi?.target),
    due: typeof kpi?.due === 'string' ? kpi.due.slice(0, 10) : '',
  };
}

/** A goal fits the two lines the Missions overview gives it; the brain holds it to 100 characters (schema 28). */
export const GOAL_MAX = 100;

/** Changes a mission in its own space's brain (PUT /object/mission/:id). Goal and KPI change, they are not cleared. */
export function updateMission(
  m: Pick<Mission, 'id' | 'spaceId'>,
  patch: { goal?: string; intent?: string | null; kpi?: MissionKpi; mode?: 'ends' | 'grows'; status?: 'active' | 'done' | 'archived' },
): Promise<unknown> {
  return brainPut(`/object/mission/${encodeURIComponent(m.id)}`, patch, m.spaceId);
}

// ---- the tree ----

/** A mission with where it sits in the tree: its depth (0 for a top mission) and its sub-missions' keys. */
export interface MissionNode { mission: Mission; key: string; depth: number; parentKey: string | null; children: string[] }

const MAX_DEPTH = 5;

/**
 * The active missions in tree order: each top mission, then its sub-missions (parent_mission in the same space)
 * indented under it. Within a level the most recently active first; `activity` gives each key its last activity.
 */
export function missionTree(missions: readonly Mission[], activity: (key: string) => number): MissionNode[] {
  const shown = missions.filter((m) => m.status === 'active');
  const byKey = new Map(shown.map((m) => [missionKey(m), m]));
  const parentOf = (m: Mission): string | null => {
    if (!m.parent_mission) return null;
    const key = `${m.spaceId}/${m.parent_mission}`;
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
  // A cycle in parent_mission leaves missions no root reaches: they show as top missions.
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

/** The board with only these missions' tasks, open and closed: the Missions page and the task window opened from it. */
export function missionBoard(board: Board, keys: ReadonlySet<string>): Board {
  return { ...board, tasks: tasksIn(board, keys), closed: (board.closed ?? []).filter((c) => c.project && keys.has(`${c.spaceId}/${c.project}`)) };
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
    queryFn: () => brainGet<ProjectBrainState>(`/mission/${encodeURIComponent(m.id)}`, undefined, m.spaceId),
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
    queryFn: () => brainGet<ListResponse>(`/mission/${encodeURIComponent(m.id)}/engrams`, { type: 'status', status: 'superseded', limit: 50 }, m.spaceId),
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
      queryFn: () => brainGet<MissionsResponse>('/missions', undefined, s.id),
      staleTime: 60_000,
    })),
  });
  const missions: Mission[] = [];
  const failed: Array<{ spaceId: string; name: string; retry: () => void }> = [];
  results.forEach((r, i) => {
    const s = list[i];
    if (r.data) for (const p of r.data.missions) missions.push({ ...p, spaceId: s.id, spaceName: s.name });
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

// ---- workspaces ----

/**
 * The workspaces a mission works in (brain schema 28): the repos and folders its sessions run in, as the brain
 * knows them — name, kind, repo URL. Where each lies on this device is the cockpit's folder list.
 */
export function useMissionWorkspaces(m: Pick<Mission, 'spaceId' | 'workspaces'>): Workspace[] {
  const { data } = useQuery({
    queryKey: ['workspaces', m.spaceId] as const,
    queryFn: () => brainGet<{ objects: Workspace[] }>('/object/workspace', undefined, m.spaceId),
    staleTime: 60_000,
    enabled: (m.workspaces ?? []).length > 0,
  });
  const ids = new Set(m.workspaces ?? []);
  return (data?.objects ?? []).filter((w) => ids.has(w.id));
}
