// Kept: the modal shell, path step with FolderPathField (suggestions +
// folder browser), optional custom name, error banner, create. Trimmed: the
// GitHub-clone branch (token selection, clone progress), the two-step
// progress/review chrome (one step is left once cloning is gone), i18n.
// Cockpit (decision cockpit-brain-project-model): every cockpit project is a
// brain project. The form follows the brain's project model (name · goal ·
// description; status stays active) plus an optional folder its sessions run
// in; the id is minted from the name and de-duplicated against the existing
// projects, not typed. A given folder is set after the project is made
// (PATCH /api/projects/bp-<id> { path }); without one the cockpit makes a
// folder on the first session.
// From the Missions page ("New mission") it speaks of a mission. Brain schema
// 28: every mission needs a goal (≤ 100 characters), a KPI (a target, a target
// date, or both) and a mode (ends · grows), so the form asks for them. The Space chip at the top shows where it is made: the
// asked-for space, else the space active when the dialog opened (lib/create-space).
// Every call goes to that space, never to the one active when it is sent.
import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Brain, X } from 'lucide-react';

import { Button, Dialog, DialogContent, DialogTitle, HUE, Input, PickChip, StaticChip, Textarea } from '@/shared/view/ui';
import { brainGet } from '@/lib/api';
import { initialCreateSpace } from '@/lib/create-space';
import { GOAL_MAX, kpiValue, type KpiFields, NO_KPI } from '@/lib/missions';
import { KpiInputs, ModeChoice } from '@/components/missions/MissionActions';
import { hostErrorMessage } from '@/lib/host-error';
import { projectIdOfBrain } from '@/lib/project-lead';
import { getActiveSpaceId } from '@/stores/usePaneStore';
import { paneSpaceKey, useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';
import { getTaskFilter, setTaskFilter } from '@/stores/useTaskFilterStore';
import { useWritable } from '@/stores/useTeamStore';
import { cn } from '@/lib/utils';
import type { MissionsResponse } from '@/lib/types';
import { api } from '@/utils/api';
import { createBrainProject, errorText, invalidateBrainProjects, slugify, uniqueId } from '@/components/projects/brainLink';

import FolderPathField from './components/FolderPathField';

type ProjectCreationWizardProps = {
  /** The space to preselect; the space active at opening when unset or gone. The user can change it. */
  space?: string;
  /** Opened from the Missions page: mission words and the KPI fields. */
  mission?: boolean;
  onClose: () => void;
  onProjectCreated?: (project?: Record<string, unknown>) => void;
};

const NONE_TAKEN: ReadonlySet<string> = new Set();

/** The space the dialog starts in. The pane store keys main as null; the dialog names every space by its id. */
const startSpace = (requested: string | undefined, spaces: SpaceInfo[], activeKey: string | null) =>
  initialCreateSpace(requested, spaces, spaces.find((s) => paneSpaceKey(s) === activeKey)?.id ?? null);

export default function ProjectCreationWizard({ space, mission = false, onClose, onProjectCreated }: ProjectCreationWizardProps) {
  const noun = mission ? 'mission' : 'project';
  const queryClient = useQueryClient();

  // Seeded once: later changes of the active space do not move it.
  const spaces = useSpaces();
  const [activeAtOpen] = useState(getActiveSpaceId);
  const [spaceId, setSpaceId] = useState(() => startSpace(space, spaces, activeAtOpen));
  const shownSpace = spaces.find((s) => s.id === spaceId);
  // The space list had not loaded when the dialog opened, or the chosen space went away: it starts again from the list.
  useEffect(() => {
    if (!shownSpace && spaces.length > 0) setSpaceId(startSpace(space, spaces, activeAtOpen));
  }, [activeAtOpen, shownSpace, space, spaces]);

  const [brainName, setBrainName] = useState('');
  const [brainGoal, setBrainGoal] = useState('');
  const [brainIntent, setBrainIntent] = useState('');
  const [mode, setMode] = useState<'ends' | 'grows'>('ends');
  const [folderPath, setFolderPath] = useState('');
  const [kpi, setKpi] = useState<KpiFields>(NO_KPI);
  // Ids the brain already has (all statuses), read per space — the minted id steps around them. Until the chosen
  // space's ids are in, none are known, and Create leaves the read to createBrainProject.
  const [taken, setTaken] = useState<{ space: string; ids: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (spaceId === null) return;
    let cancelled = false;
    brainGet<MissionsResponse>('/missions', undefined, spaceId)
      .then((res) => { if (!cancelled) setTaken({ space: spaceId, ids: new Set(res.missions.map((p) => p.id)) }); })
      .catch(() => { /* unreachable brain: the server's 400 ("already exists") still guards the id */ });
    return () => { cancelled = true; };
  }, [spaceId]);
  const takenIds = taken && taken.space === spaceId ? taken.ids : undefined;
  const brainId = uniqueId(slugify(brainName), takenIds ?? NONE_TAKEN);

  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Made, but its folder was not taken: the dialog stays to say so, and closing reports the project.
  const [created, setCreated] = useState<Record<string, unknown> | null>(null);

  const close = useCallback(() => {
    if (created) onProjectCreated?.(created);
    else onClose();
  }, [created, onClose, onProjectCreated]);

  const handleCreate = useCallback(async () => {
    if (created) { close(); return; }
    if (spaceId === null || !shownSpace) return;
    setError(null);
    const name = brainName.trim();
    if (!name || !brainId) {
      setError(`Please provide a ${noun} name.`);
      return;
    }
    const goal = brainGoal.trim();
    if (!goal) {
      setError(`A ${noun} needs a goal: one line, what is true when it is reached.`);
      return;
    }
    if (goal.length > GOAL_MAX) {
      setError(`The goal is ${goal.length} characters; keep it to ${GOAL_MAX}.`);
      return;
    }
    const kpiResult = kpiValue(kpi);
    if (kpiResult.error || !kpiResult.kpi) {
      setError(kpiResult.error ?? 'The KPI is not complete.');
      return;
    }
    setIsCreating(true);
    let made: { id: string; project: Record<string, unknown> } | null = null;
    try {
      // v0.19: projects are created through the object routes (core objects.ts).
      made = await createBrainProject({ name, goal, kpi: kpiResult.kpi, mode, intent: brainIntent }, { space: spaceId, taken: takenIds });
      invalidateBrainProjects(queryClient);
      // Missions filtered to another single space would not list the new mission: show its space instead.
      if (mission) {
        const filtered = getTaskFilter().spaceId;
        if (filtered && filtered !== spaceId) setTaskFilter({ spaceId });
      }
      const folder = folderPath.trim();
      if (folder) {
        const response = await api.setProjectPath(projectIdOfBrain(made.id), folder, spaceId);
        if (!response.ok) throw new Error(await hostErrorMessage(response));
      }
      onProjectCreated?.(made.project);
      onClose();
    } catch (createError) {
      if (made) {
        setCreated(made.project);
        setError(`${name} was created, but its folder was not set: ${errorText(createError, 'the host did not answer')}. Set it later with “Link a folder”.`);
      } else {
        setError(errorText(createError, `Failed to create the ${noun}`));
      }
    } finally {
      setIsCreating(false);
    }
  }, [brainIntent, brainGoal, brainId, brainName, close, created, folderPath, kpi, mission, mode, noun, onClose, onProjectCreated, queryClient, shownSpace, spaceId, takenIds]);

  // A brain project is a write; a shared brain that is not live takes none (useTeamStore).
  const brain = useWritable(spaceId ?? undefined);
  const canCreate = Boolean(created) || (Boolean(brainId) && Boolean(shownSpace) && brain.writable);
  const locked = isCreating || Boolean(created);
  const submitOnEnter = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void handleCreate();
    }
  };

  return (
    // Escape closes it, a click beside it does not: that would throw away what was typed. Not while it creates.
    <Dialog open onOpenChange={(open) => { if (!open && !isCreating) close(); }}>
      <DialogContent aria-labelledby="add-project-title" dismissOnOutsideClick={false} className="flex flex-col">
        <div className="flex items-center justify-between border-b border-border p-4">
          <div className="flex items-center gap-3">
            <div className="flex size-8 items-center justify-center rounded-lg bg-muted">
              <Brain aria-hidden className="size-4 text-foreground" />
            </div>
            <DialogTitle id="add-project-title" className="not-sr-only text-title font-semibold text-foreground">{mission ? 'New mission' : 'Add project'}</DialogTitle>
          </div>
          <Button variant="ghost" size="icon" onClick={close} disabled={isCreating} aria-label="Close">
            <X aria-hidden />
          </Button>
        </div>

        <div className="space-y-4 p-4">
          <div className="flex flex-wrap gap-2">
            {spaces.length > 1 && !locked
              ? <PickChip label="Space" value={shownSpace?.name ?? '…'} items={spaces.map((s) => ({ label: s.name, checked: s.id === spaceId, onSelect: () => setSpaceId(s.id) }))} />
              : <StaticChip label="Space" value={shownSpace?.name ?? '…'} />}
          </div>
          <div className="space-y-1.5">
            <label htmlFor="add-project-name" className="text-ui font-medium text-foreground">Name</label>
            <Input
              id="add-project-name"
              type="text"
              value={brainName}
              autoFocus
              onChange={(event) => setBrainName(event.target.value)}
              placeholder="e.g. Lighthouse"
              disabled={locked}
              onKeyDown={submitOnEnter}
            />
            <p className="text-ui text-muted-foreground">
              Engrams live under <span className="font-code">mission.{brainId || '…'}</span>
            </p>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="add-project-goal" className="text-ui font-medium text-foreground">Goal</label>
            <Input
              id="add-project-goal"
              type="text"
              value={brainGoal}
              onChange={(event) => setBrainGoal(event.target.value)}
              placeholder="One line: what is true when it is reached"
              disabled={locked}
              onKeyDown={submitOnEnter}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="add-project-description" className="text-ui font-medium text-foreground">Why (optional)</label>
            <Textarea
              id="add-project-description"
              value={brainIntent}
              onChange={(event) => setBrainIntent(event.target.value)}
              placeholder="1–2 sentences: why it matters"
              rows={2}
              disabled={locked}
              className="resize-none"
              onKeyDown={submitOnEnter}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-ui font-medium text-foreground">Folder (optional)</label>
            <FolderPathField
              value={folderPath}
              disabled={locked}
              onChange={setFolderPath}
              onKeyDown={submitOnEnter}
            />
            <p className="text-ui text-muted-foreground">
              Sessions run in this folder; its CLAUDE.md and .claude/settings apply. Leave it empty and the cockpit makes one.
            </p>
          </div>

          <ModeChoice mode={mode} disabled={locked} onChange={setMode} />
          <fieldset className="m-0 min-w-0 space-y-1.5 border-0 p-0">
            <legend className="p-0 text-ui font-medium text-foreground">KPI</legend>
            <KpiInputs kpi={kpi} onChange={setKpi} disabled={locked} onEnter={submitOnEnter} />
          </fieldset>

          {error && (
            <div role="alert" className={cn('rounded-lg border px-3 py-2 text-body', HUE.stopped.tint, HUE.stopped.edge, HUE.stopped.ink)}>
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border p-4">
          {!created && (
            <Button variant="outline" onClick={close} disabled={isCreating}>
              Cancel
            </Button>
          )}
          <Button onClick={() => void handleCreate()} loading={isCreating} disabled={!canCreate} title={created ? undefined : brain.reason ?? undefined}>
            {created ? 'Done' : mission ? 'Create mission' : 'Create project'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
