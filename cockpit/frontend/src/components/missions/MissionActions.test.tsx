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

import { kpiFieldsOf, withKpi } from '@/lib/missions';

import { MissionMenu, renameMission } from './MissionActions';

const mission = (o: Partial<Mission> = {}): Mission => ({
  id: 'code', name: 'EML Code', status: 'active', goal: 'Ship it', description: null, owner: 'dominik', parent_project: null, started_at: null,
  ended_at: null, metadata: { repo: 'eml', kpi_label: 'Installs', kpi_start: '20', kpi_value: '41', kpi_target: '100' },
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
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Rename', 'Goal and description…', 'KPI…', 'Folder…', 'Move to shared space…', 'Archive…']);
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

  it('saves goal and description in the mission\'s own space', async () => {
    menu();
    pick('Goal and description…');
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Ship one product' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Brain, tools, cockpit.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(brainPut).toHaveBeenCalledWith('/object/project/code', { goal: 'Ship one product', description: 'Brain, tools, cockpit.' }, 'main'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('counts the goal against 100 characters and saves nothing longer', () => {
    menu();
    pick('Goal and description…');
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'x'.repeat(104) } });
    expect(screen.getByText('4 characters too long; shorten it to save.')).toBeTruthy();
    expect(screen.getByText('104 / 100')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByLabelText('Goal'), { key: 'Enter' });
    expect(brainPut).not.toHaveBeenCalled();
  });

  it('edits the KPI from its current values and keeps the other metadata', async () => {
    menu();
    pick('KPI…');
    expect((screen.getByLabelText('Now') as HTMLInputElement).value).toBe('41');
    fireEvent.change(screen.getByLabelText('Now'), { target: { value: '55' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(brainPut).toHaveBeenCalledWith('/object/project/code', {
      metadata: { repo: 'eml', kpi_label: 'Installs', kpi_start: '20', kpi_value: '55', kpi_target: '100' },
    }, 'main'));
  });

  it('refuses a KPI without a target and saves nothing', async () => {
    menu();
    pick('KPI…');
    fireEvent.change(screen.getByLabelText('Target'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('A KPI needs a target.');
    expect(brainPut).not.toHaveBeenCalled();
  });

  it('archives only after the confirm', async () => {
    menu();
    pick('Archive…');
    expect(screen.getByRole('alertdialog', { name: 'Archive EML Code?' })).toBeTruthy();
    expect(brainPut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(brainPut).toHaveBeenCalledWith('/object/project/code', { status: 'archived' }, 'main'));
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

  it('reads the KPI fields as text and replaces only the kpi_ keys', () => {
    expect(kpiFieldsOf({ kpi_value: 41, kpi_target: '100' })).toEqual({ label: '', unit: '', start: '', value: '41', target: '100' });
    expect(withKpi({ repo: 'eml', kpi_unit: '%', kpi_value: '1' }, undefined)).toEqual({ repo: 'eml' });
    expect(withKpi(null, { kpi_target: '5' })).toEqual({ kpi_target: '5' });
  });
});
