// What you can do to a mission from its page (decisions brain-page-purpose: mission management lives on Missions):
// the ··· menu in the mission's header with Goal and why, KPI, Folder, Move to shared space and Archive,
// and renaming in place in its title (MissionDetail). Pin, hide and "Remove from cockpit" are left out (Dominik,
// 8 Dec). Goal, why, mode, KPI and archive write the brain mission (PUT /object/mission/:id through the host's
// proxy); the name, the folder and the move go through the host's own project routes. Brain schema 28: a mission's
// goal (≤ 100 characters) and KPI (a target, a target date, or both) are required — they change, never go empty.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, ArrowRightLeft, Folder, Target, TrendingUp, X } from 'lucide-react';

import MoveProjectDialog from '@/components/brain/MoveProjectDialog';
import ProjectFolderDialog from '@/components/project-creation-wizard/ProjectFolderDialog';
import { errorText } from '@/components/projects/brainLink';
import { hostErrorMessage } from '@/lib/host-error';
import { canOfferMove } from '@/lib/move';
import { GOAL_MAX, kpiFieldsOf, type KpiFields, kpiValue, type Mission, updateMission } from '@/lib/missions';
import { projectIdOfBrain } from '@/lib/project-lead';
import { SPACE_HEADER } from '@/lib/space-header';
import { cn } from '@/lib/utils';
import { Button, Dialog, DialogContent, DialogTitle, HUE, Input, Menu, type MenuItem, Textarea } from '@/shared/view/ui';
import { useSpaces } from '@/stores/useSpaceStore';
import { useWritable } from '@/stores/useTeamStore';
import type { Project } from '@/types/app';
import { api } from '@/utils/api';

type Open = 'goal' | 'kpi' | 'folder' | 'move' | 'archive' | null;

/** The Missions page reads the mission again: its row, its page, its brain state. */
function useReadAgain() {
  const qc = useQueryClient();
  return useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['missions'] });
    void qc.invalidateQueries({ queryKey: ['mission-state'] });
    void qc.invalidateQueries({ queryKey: ['projects'] });
  }, [qc]);
}

/** Renames the mission: the host renames its brain project, so agents see the new name too. */
export async function renameMission(m: Pick<Mission, 'id' | 'spaceId'>, name: string): Promise<void> {
  const res = await api.renameProject(projectIdOfBrain(m.id), name, m.spaceId);
  if (!res.ok) throw new Error(await hostErrorMessage(res));
}

/** The ··· button in the mission's header and the dialogs its items open. */
export function MissionMenu({ mission, onRename }: { mission: Mission; onRename: () => void }) {
  const [open, setOpen] = useState<Open>(null);
  const spaces = useSpaces();
  const space = spaces.find((s) => s.id === mission.spaceId) ?? null;
  const brain = useWritable(mission.spaceId);
  const readAgain = useReadAgain();
  const close = () => setOpen(null);

  const items: MenuItem[] = [
    { label: 'Rename', icon: PencilIcon, onSelect: onRename, disabled: !brain.writable },
    { label: 'Goal and why…', icon: Target, onSelect: () => setOpen('goal'), disabled: !brain.writable },
    { label: 'KPI…', icon: TrendingUp, onSelect: () => setOpen('kpi'), disabled: !brain.writable },
    { label: 'Folder…', icon: Folder, onSelect: () => setOpen('folder') },
    ...(canOfferMove(space, spaces) ? [{ label: 'Move to shared space…', icon: ArrowRightLeft, onSelect: () => setOpen('move') }] : []),
    { label: 'Archive…', icon: Archive, destructive: true, onSelect: () => setOpen('archive'), disabled: !brain.writable },
  ];

  return (
    <>
      <Menu label="Mission actions" items={items} />
      {open === 'goal' && <GoalDialog mission={mission} onClose={close} onSaved={readAgain} />}
      {open === 'kpi' && <KpiDialog mission={mission} onClose={close} onSaved={readAgain} />}
      {open === 'archive' && <ArchiveDialog mission={mission} onClose={close} onSaved={readAgain} />}
      {open === 'folder' && <FolderDialog mission={mission} onClose={close} onSaved={readAgain} />}
      {open === 'move' && (
        <MoveProjectDialog projectId={mission.id} projectName={mission.name} space={mission.spaceId} open
          onOpenChange={(next) => { if (!next) close(); }} onMoved={readAgain} />
      )}
    </>
  );
}

function PencilIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinejoin="round" aria-hidden className={className}>
      <path d="M10.5 2.5l3 3L6 13H3v-3z" />
    </svg>
  );
}

/** A mission dialog's frame: title and ×, its fields, an error, Cancel and the action. Escape closes it unless it saves. */
function MissionDialog({ title, titleId, busy, error, action, actionVariant, disabled, onClose, onAction, children, alert }: {
  title: string; titleId: string; busy: boolean; error: string | null; action: string; actionVariant?: 'destructive';
  disabled?: boolean; onClose: () => void; onAction: () => void; children: ReactNode; alert?: boolean;
}) {
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent role={alert ? 'alertdialog' : undefined} aria-labelledby={titleId} dismissOnOutsideClick={false} className="flex flex-col">
        <div className="flex items-center justify-between border-b border-border p-4">
          <DialogTitle id={titleId} className="not-sr-only text-title font-semibold text-foreground">{title}</DialogTitle>
          <Button variant="ghost" size="icon" onClick={onClose} disabled={busy} aria-label="Close"><X aria-hidden /></Button>
        </div>
        <div className="space-y-4 p-4">
          {children}
          {error && (
            <div role="alert" className={cn('rounded-lg border px-3 py-2 text-body', HUE.stopped.tint, HUE.stopped.edge, HUE.stopped.ink)}>{error}</div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border p-4">
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={actionVariant} onClick={onAction} loading={busy} disabled={disabled}>{action}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** One write to the brain with its busy state and error; on success the page reads again and the dialog closes. */
function useSave(onSaved: () => void, onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (write: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await write();
      onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e, fallback));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, save };
}

function GoalDialog({ mission, onClose, onSaved }: { mission: Mission; onClose: () => void; onSaved: () => void }) {
  const [goal, setGoal] = useState(mission.goal ?? '');
  const [intent, setIntent] = useState(mission.intent ?? '');
  const [mode, setMode] = useState<'ends' | 'grows'>(mission.mode ?? 'grows');
  const { busy, error, save } = useSave(onSaved, onClose);
  const length = goal.trim().length;
  const over = Math.max(0, length - GOAL_MAX);
  const empty = length === 0;
  const submit = () => {
    if (over > 0 || empty) return;
    void save(() => updateMission(mission, { goal: goal.trim(), intent: intent.trim() || null, mode }), 'The goal was not saved');
  };
  return (
    <MissionDialog title="Goal and why" titleId="mission-goal-title" busy={busy} error={error} action="Save" disabled={over > 0 || empty} onClose={onClose} onAction={submit}>
      <div className="space-y-1.5">
        <label htmlFor="mission-goal" className="text-ui font-medium text-foreground">Goal</label>
        <Input id="mission-goal" type="text" value={goal} autoFocus disabled={busy} onChange={(e) => setGoal(e.target.value)}
          aria-describedby="mission-goal-hint" aria-invalid={over > 0 || undefined}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }} />
        <p id="mission-goal-hint" className={cn('flex justify-between gap-3 text-ui', over > 0 ? 'text-warn-ink' : 'text-muted-foreground')}>
          <span>{over > 0 ? `${over} character${over === 1 ? '' : 's'} too long; shorten it to save.` : 'One line: what is true when it is reached. Shown under the mission’s name.'}</span>
          <span className="flex-none tabular-nums">{length} / {GOAL_MAX}</span>
        </p>
      </div>
      <ModeChoice mode={mode} disabled={busy} onChange={setMode} />
      <div className="space-y-1.5">
        <label htmlFor="mission-intent" className="text-ui font-medium text-foreground">Why</label>
        <Textarea id="mission-intent" value={intent} rows={3} disabled={busy} className="resize-none" onChange={(e) => setIntent(e.target.value)} />
        <p className="text-ui text-muted-foreground">1–2 sentences: why this mission matters, for people and agents.</p>
      </div>
    </MissionDialog>
  );
}

/** Ends or grows (brain schema 28): a mission that ends is done when its goal is reached; one that grows moves on. */
export function ModeChoice({ mode, disabled, onChange }: { mode: 'ends' | 'grows'; disabled?: boolean; onChange: (mode: 'ends' | 'grows') => void }) {
  return (
    <fieldset className="m-0 min-w-0 space-y-1.5 border-0 p-0">
      <legend className="p-0 text-ui font-medium text-foreground">The mission</legend>
      <div className="flex flex-wrap gap-4 text-body">
        {([['ends', 'Ends when the goal is reached'], ['grows', 'Grows: the next milestone after this one']] as const).map(([value, label]) => (
          <label key={value} className="flex items-center gap-2">
            <input type="radio" name="mission-mode" value={value} checked={mode === value} disabled={disabled} onChange={() => onChange(value)} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The KPI's fields: name and unit, start, now and target, and the target date. Used by the KPI dialog and New mission. */
export function KpiInputs({ kpi, onChange, disabled, onEnter, autoFocus }: {
  kpi: KpiFields; onChange: (kpi: KpiFields) => void; disabled?: boolean; onEnter?: (e: React.KeyboardEvent) => void; autoFocus?: boolean;
}) {
  const field = (id: keyof KpiFields, label: string, placeholder: string, opts: { decimal?: boolean; focus?: boolean; type?: string } = {}) => (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={`mission-kpi-${id}`} className="text-ui font-medium text-foreground">{label}</label>
      <Input id={`mission-kpi-${id}`} type={opts.type ?? 'text'} inputMode={opts.decimal ? 'decimal' : undefined} value={kpi[id]} placeholder={placeholder}
        autoFocus={opts.focus} disabled={disabled} onChange={(e) => onChange({ ...kpi, [id]: e.target.value })} onKeyDown={onEnter} />
    </div>
  );
  return (
    <>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-2">
        {field('label', 'KPI name', 'e.g. Paying customers', { focus: autoFocus })}
        {field('unit', 'Unit', 'e.g. % or k€')}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {field('start', 'Start', '0', { decimal: true })}
        {field('value', 'Now', '= start', { decimal: true })}
        {field('target', 'Target', 'Target', { decimal: true })}
      </div>
      {field('due', 'Target date', 'YYYY-MM-DD', { type: 'date' })}
      <p className="text-ui text-muted-foreground">A target to reach, a target date, or both. Plain numbers, like 40 or 99.5; an agent can keep “Now” up to date.</p>
    </>
  );
}

function KpiDialog({ mission, onClose, onSaved }: { mission: Mission; onClose: () => void; onSaved: () => void }) {
  const [kpi, setKpi] = useState<KpiFields>(() => kpiFieldsOf(mission.kpi));
  const { busy, error, setError, save } = useSave(onSaved, onClose);
  const submit = () => {
    const result = kpiValue(kpi);
    if (result.error || !result.kpi) { setError(result.error ?? 'The KPI is not complete.'); return; }
    void save(() => updateMission(mission, { kpi: result.kpi }), 'The KPI was not saved');
  };
  const onEnter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
  return (
    <MissionDialog title="KPI" titleId="mission-kpi-title" busy={busy} error={error} action="Save" onClose={onClose} onAction={submit}>
      <KpiInputs kpi={kpi} onChange={setKpi} disabled={busy} onEnter={onEnter} autoFocus />
    </MissionDialog>
  );
}

function ArchiveDialog({ mission, onClose, onSaved }: { mission: Mission; onClose: () => void; onSaved: () => void }) {
  const { busy, error, save } = useSave(onSaved, onClose);
  return (
    <MissionDialog alert title={`Archive ${mission.name}?`} titleId="mission-archive-title" busy={busy} error={error} action="Archive" actionVariant="destructive"
      onClose={onClose} onAction={() => void save(() => updateMission(mission, { status: 'archived' }), 'The mission was not archived')}>
      <p className="m-0 text-body text-foreground">The mission leaves the Missions page. Its tasks, decisions and history stay in the brain.</p>
      <p className="m-0 text-ui text-muted-foreground">Its sub-missions are not archived with it: they show at the top level. Its open tasks stay open on the Tasks page.</p>
    </MissionDialog>
  );
}

/** The folder dialog the cockpit has, for the mission's cockpit project (read from its own space, so the current folder shows). */
function FolderDialog({ mission, onClose, onSaved }: { mission: Mission; onClose: () => void; onSaved: () => void }) {
  const [project, setProject] = useState<Project | null>(null);
  useEffect(() => {
    let cancelled = false;
    const fallback: Project = { projectId: projectIdOfBrain(mission.id), displayName: mission.name, kind: 'brain', brainProjectId: mission.id, fullPath: null, __spaceId: mission.spaceId } as Project;
    fetch('/api/projects', { headers: { [SPACE_HEADER]: mission.spaceId } })
      .then((res) => (res.ok ? (res.json() as Promise<{ projects?: Project[] }>) : { projects: [] }))
      .then((body) => {
        const found = (body.projects ?? []).find((p) => p.kind === 'brain' && p.brainProjectId === mission.id);
        if (!cancelled) setProject(found ? { ...found, __spaceId: mission.spaceId } : fallback);
      })
      .catch(() => { if (!cancelled) setProject(fallback); });
    return () => { cancelled = true; };
  }, [mission.id, mission.name, mission.spaceId]);
  if (!project) return null;
  return <ProjectFolderDialog project={project} onClose={onClose} onSaved={() => onSaved()} />;
}
