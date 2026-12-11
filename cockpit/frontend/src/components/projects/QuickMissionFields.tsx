// What a mission made right from a folder needs besides its name (brain schema 28): a goal of one line, a KPI —
// here its short form, a target date — and whether it ends or grows. The full KPI (a number with a target) is set
// later in the mission's ··· menu. Used where a folder is linked to a new mission (LinkProjectDialog, LinkFoldersDialog).
import { GOAL_MAX } from '@/lib/missions';
import type { MissionKpi } from '@/lib/types';
import { Input } from '@/shared/view/ui';

export interface QuickMission { goal: string; due: string; mode: 'ends' | 'grows' }
export const NO_QUICK_MISSION: QuickMission = { goal: '', due: '', mode: 'ends' };

/** Why the fields cannot make a mission yet, or null when they can. */
export function quickMissionProblem(q: QuickMission): string | null {
  const goal = q.goal.trim();
  if (!goal) return 'A mission needs a goal: one line, what is true when it is reached.';
  if (goal.length > GOAL_MAX) return `The goal is ${goal.length} characters; keep it to ${GOAL_MAX}.`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.due.trim())) return 'A mission needs a target date.';
  return null;
}

/** The fields as createBrainProject takes them. */
export function quickMissionFields(q: QuickMission): { goal: string; kpi: MissionKpi; mode: 'ends' | 'grows' } {
  return { goal: q.goal.trim(), kpi: { due: q.due.trim() }, mode: q.mode };
}

export function QuickMissionFields({ idPrefix, value, onChange, disabled, of }: {
  idPrefix: string; value: QuickMission; onChange: (next: QuickMission) => void; disabled?: boolean;
  /** In a list of folders: whose fields these are, for their labels ("Goal for Scratch"). */
  of?: string;
}) {
  const label = (what: string) => (of ? `${what} for ${of}` : what);
  return (
    <div className="grid gap-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,1.3fr)_minmax(0,1.2fr)]">
      <Input id={`${idPrefix}-goal`} aria-label={label('Goal')} type="text" value={value.goal} placeholder="Goal: what is true when it is reached"
        disabled={disabled} onChange={(e) => onChange({ ...value, goal: e.target.value })} />
      <Input id={`${idPrefix}-due`} aria-label={label('Target date')} type="date" value={value.due}
        disabled={disabled} onChange={(e) => onChange({ ...value, due: e.target.value })} />
      <select id={`${idPrefix}-mode`} aria-label={label('The mission')} value={value.mode} disabled={disabled}
        onChange={(e) => onChange({ ...value, mode: e.target.value as QuickMission['mode'] })}
        className="h-9 rounded-md border border-border bg-background px-2 text-body">
        <option value="ends">Ends at the goal</option>
        <option value="grows">Grows on</option>
      </select>
    </div>
  );
}
