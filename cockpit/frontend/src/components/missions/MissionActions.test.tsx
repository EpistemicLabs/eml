// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { Mission } from '@/lib/missions';

const { brainPut, renameProject, spaces } = vi.hoisted(() => ({
  brainPut: vi.fn(async () => ({ object: {} })),
  renameProject: vi.fn(async () => new Response('{}')),
  spaces: [
    { id: 'main', name: 'Mine', main: true, agent: null, upgrade: null, shared: false },
    { id: 'team', name: 'Team', main: false, agent: null, upgrade: null, shared: true },
  ],
}));
vi.mock('@/lib/api', () => ({ brainGet: vi.fn(), brainPost: vi.fn(), brainPut }));
vi.mock('@/utils/api', () => ({ api: { renameProject } }));
vi.mock('@/stores/useSpaceStore', () => ({ useSpaces: () => spaces }));
vi.mock('@/stores/useTeamStore', () => ({ useWritable: () => ({ writable: true, reason: null }), useTeams: () => ({}), refreshTeams: vi.fn() }));
vi.mock('@/components/brain/MoveProjectDialog', () => ({ default: ({ space }: { space?: string }) => <div role="dialog" aria-label="Move dialog" data-space={space} /> }));
vi.mock('@/components/project-creation-wizard/ProjectFolderDialog', () => ({ default: () => <div role="dialog" aria-label="Folder dialog" /> }));


import { MissionMenu, renameMission } from './MissionActions';

const mission = (o: Partial<Mission> = {}): Mission => ({
  id: 'code', name: 'EML Code', status: 'active', mode: 'grows', goal: 'Ship it', intent: null, owner: 'dominik', agent: null, autonomy: null,
  parent_mission: null, follows: null, milestones: null, workspaces: [], started_at: null,
  ended_at: null, metadata: { repo: 'eml' }, kpi: { label: 'Installs', start: 20, value: 41, target: 100 },
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', spaceId: 'main', spaceName: 'Mine', ...o,
});

function menu(m = mission(), onRename = vi.fn()) {
  render(<QueryClientProvider client={new QueryClient()}><MissionMenu mission={m} onRename={onRename} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Mission actions' }));
  return onRename;
}
const pick = (name: string) => fireEvent.click(screen.getByRole('menuitem', { name }));

afterEach(() => { cleanup(); brainPut.mockClear(); renameProject.mockClear(); });

describe('the mission menu', () => {
  it('offers rename, goal, KPI, folder, move and archive, and no pin, hide or remove', () => {
    menu();
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Rename', 'Goal and why…', 'KPI…', 'Folder…', 'Move to shared space…', 'Archive…']);
  });

  it('offers no move for a mission that is already in a shared space', () => {
    menu(mission({ spaceId: 'team', spaceName: 'Team' }));
    expect(screen.queryByRole('menuitem', { name: 'Move to shared space…' })).toBeNull();
  });

  it('starts renaming in place', () => {
    const onRename = menu();
    pick('Rename');
    expect(onRename).toHaveBeenCalled();
  });

  it('saves goal, why and mode in the mission\'s own space', async () => {
    menu();
    pick('Goal and why…');
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Ship one product' } });
    fireEvent.change(screen.getByLabelText('Why'), { target: { value: 'Brain, tools, cockpit.' } });
    fireEvent.click(screen.getByLabelText('Ends when the goal is reached'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(brainPut).toHaveBeenCalledWith('/object/mission/code', { goal: 'Ship one product', intent: 'Brain, tools, cockpit.', mode: 'ends' }, 'main'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps a goal: an empty one is not saved', () => {
    menu();
    pick('Goal and why…');
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: '  ' } });
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('counts the goal against 100 characters and saves nothing longer', () => {
    menu();
    pick('Goal and why…');
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'x'.repeat(104) } });
    expect(screen.getByText('4 characters too long; shorten it to save.')).toBeTruthy();
    expect(screen.getByText('104 / 100')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByLabelText('Goal'), { key: 'Enter' });
    expect(brainPut).not.toHaveBeenCalled();
  });

  it('edits the KPI from its current values, with a target date', async () => {
    menu();
    pick('KPI…');
    expect((screen.getByLabelText('Now') as HTMLInputElement).value).toBe('41');
    fireEvent.change(screen.getByLabelText('Now'), { target: { value: '55' } });
    fireEvent.change(screen.getByLabelText('Target date'), { target: { value: '2027-03-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(brainPut).toHaveBeenCalledWith('/object/mission/code', {
      kpi: { label: 'Installs', start: 20, value: 55, target: 100, due: '2027-03-31' },
    }, 'main'));
  });

  it('keeps a KPI: without a target and a target date nothing is saved', async () => {
    menu();
    pick('KPI…');
    fireEvent.change(screen.getByLabelText('Start'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Now'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Target'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('A mission needs a KPI: a target to reach, a target date, or both.');
    expect(brainPut).not.toHaveBeenCalled();
  });

  it('archives only after the confirm', async () => {
    menu();
    pick('Archive…');
    expect(screen.getByRole('alertdialog', { name: 'Archive EML Code?' })).toBeTruthy();
    expect(brainPut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(brainPut).toHaveBeenCalledWith('/object/mission/code', { status: 'archived' }, 'main'));
  });

  it('opens the move dialog for the mission\'s space', () => {
    menu();
    pick('Move to shared space…');
    expect(screen.getByRole('dialog', { name: 'Move dialog' }).dataset.space).toBe('main');
  });
});

describe('mission helpers', () => {
  it('renames through the host, in the mission\'s space', async () => {
    await renameMission({ id: 'code', spaceId: 'team' }, 'EML');
    expect(renameProject).toHaveBeenCalledWith('bp-code', 'EML', 'team');
  });
});
