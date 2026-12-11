// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { Mission } from '@/lib/missions';
import { resetMissionsCollapsed } from '@/stores/useMissionsCollapsedStore';
import type { Board, BoardTask } from '@/lib/task-board';

const mission = (id: string, o: Partial<Mission> = {}): Mission => ({
  id, name: id, status: 'active', mode: 'grows', goal: `Goal of ${id}`, intent: null, kpi: null, milestones: null, owner: 'dominik', agent: null, autonomy: null, parent_mission: null, follows: null, workspaces: [], started_at: null, ended_at: null,
  metadata: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', spaceId: 's1', spaceName: 'EML', ...o,
});
const task = (id: string, project: string, o: Partial<BoardTask> = {}): BoardTask => ({
  id, spaceId: 's1', spaceName: 'EML', project, title: id, status: 'active', parentId: null, updatedAt: new Date().toISOString(),
  turn: 'agent_working', coverage: {} as BoardTask['coverage'], urgency: 0, important: false, sessionIds: [], working: true,
  nextRunAt: null, hasSchedule: false, agent: 'atlas', mode: 'autonomous', owner: 'dominik', ...o,
});

const board: Board = {
  at: new Date().toISOString(), viewer: 'dominik', spaces: [{ id: 's1', name: 'EML', agents: ['atlas'] }], projects: [],
  tasks: [
    task('Cut stable', 'code-ui', { turn: 'review', working: false, waitingOn: { who: 'dominik', kind: 'review' } }),
    task('Invite users', 'code'),
  ],
  inbox: [], snoozed: [], events: [], counts: { inbox: 1 },
};
const missions = [
  mission('code', { name: 'EML Code', kpi: { label: 'Weekly installs', value: 41, target: 100, start: 20 } }),
  mission('code-ui', { name: 'EML UI/UX', parent_mission: 'code' }),
  mission('outreach', { name: 'EML Outreach', updated_at: '2026-11-01T00:00:00Z' }),
];

vi.mock('@/lib/task-board', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTaskBoard: () => ({ data: board, isError: false, refetch: vi.fn() }),
}));
vi.mock('@/lib/missions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useMissions: () => ({ missions, failed: [], loading: false }),
  useMissionState: () => ({ data: { current_status: [{ id: 'st', content: '', properties: { state: 'alpha.7 out', next_step: 'cut stable' }, ingested_by: 'dominik', agent: 'atlas', created_at: '2026-12-04T09:00:00Z' }] }, isPending: false, isError: false, refetch: vi.fn() }),
  useEarlierUpdates: () => ({ data: [], isPending: false, isError: false }),
}));

const spacesNow = vi.hoisted(() => ({ list: [] as Array<{ id: string; shared: boolean }> }));
vi.mock('@/stores/useSpaceStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSpaces: () => spacesNow.list,
}));

import { ADD_PROJECT_EVENT, type AddProjectRequest } from '@/components/projects/useProjectActions';
import { setTaskFilter } from '@/stores/useTaskFilterStore';

const { renameProject } = vi.hoisted(() => ({ renameProject: vi.fn(async () => new Response('{}')) }));
vi.mock('@/utils/api', () => ({ api: { renameProject } }));

import { MissionsPage, openMission } from './MissionsPage';

afterEach(() => { cleanup(); openMission(null); });

describe('the Missions overview', () => {
  it('opens the add dialog as a mission, in the space the page is filtered to', () => {
    const asked: Array<AddProjectRequest | null> = [];
    const listen = (e: Event) => asked.push((e as CustomEvent<AddProjectRequest>).detail);
    window.addEventListener(ADD_PROJECT_EVENT, listen);
    try {
      render(<QueryClientProvider client={new QueryClient()}><MissionsPage /></QueryClientProvider>);
      fireEvent.click(screen.getByRole('button', { name: 'New mission' }));
      act(() => { setTaskFilter({ spaceId: 's1' }); });
      fireEvent.click(screen.getByRole('button', { name: 'New mission' }));
    } finally {
      window.removeEventListener(ADD_PROJECT_EVENT, listen);
      act(() => { setTaskFilter({ spaceId: null }); });
    }
    expect(asked).toEqual([{ space: undefined, mission: true }, { space: 's1', mission: true }]);
  });

  it('shows a row per mission, sub-missions under their parent, with KPI, update and counts', () => {
    render(<QueryClientProvider client={new QueryClient()}><MissionsPage /></QueryClientProvider>);
    const rows = within(screen.getByRole('table', { name: 'Missions' })).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.querySelector('[data-mission-name]')?.textContent)).toEqual(['EML Code', 'EML UI/UX', 'EML Outreach']);
    const code = rows[0];
    expect(within(code).getByText('41')).toBeTruthy();
    expect(within(code).getByText('/ 100')).toBeTruthy();
    expect(within(code).getByText('26%')).toBeTruthy();
    // The sub-mission's task that waits for the viewer counts into its parent.
    expect(code.textContent).toContain('2 tasks');
    expect(code.textContent).toContain('1 waiting for you·1 running');
    expect(within(code).getByText('alpha.7 out')).toBeTruthy();
    expect(within(rows[2]).getByLabelText('No KPI yet')).toBeTruthy();
  });

  it('shows the owner column only for missions of a shared space', () => {
    const headers = () => within(screen.getByRole('table', { name: 'Missions' })).getAllByRole('columnheader').map((h) => h.textContent);
    render(<QueryClientProvider client={new QueryClient()}><MissionsPage /></QueryClientProvider>);
    expect(headers()).not.toContain('Owner');
    cleanup();
    spacesNow.list = [{ id: 's1', shared: true }];
    try {
      render(<QueryClientProvider client={new QueryClient()}><MissionsPage /></QueryClientProvider>);
      expect(headers()).toContain('Owner');
    } finally {
      spacesNow.list = [];
    }
  });

  it('hides a mission\'s sub-missions and shows them again', () => {
    render(<QueryClientProvider client={new QueryClient()}><MissionsPage /></QueryClientProvider>);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Hide the sub-missions of EML Code' }));
      const table = screen.getByRole('table', { name: 'Missions' });
      expect(within(table).queryByText('EML UI/UX')).toBeNull();
      expect(within(table).getByText('1 sub-mission hidden')).toBeTruthy();
      // Folding doesn't open the mission.
      expect(screen.queryByRole('heading', { name: 'EML Code' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Show the sub-missions of EML Code' }));
      expect(within(table).getByText('EML UI/UX')).toBeTruthy();
    } finally {
      act(() => { resetMissionsCollapsed(); });
    }
  });

  it('opens a mission with its update, sub-missions and tasks, and goes back', () => {
    render(<QueryClientProvider client={new QueryClient()}><MissionsPage /></QueryClientProvider>);
    fireEvent.click(screen.getByText('EML Code'));
    expect(screen.getByRole('heading', { name: 'EML Code' })).toBeTruthy();
    expect(screen.queryByText(/Knowledge in Brain/)).toBeNull();
    expect(within(screen.getByLabelText('Sub-missions')).getByText('↳ EML UI/UX')).toBeTruthy();
    const tasks = screen.getByLabelText('Tasks');
    expect(within(tasks).getByText('Cut stable')).toBeTruthy();
    expect(within(tasks).getByText('Invite users')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Missions' }));
    expect(screen.getByRole('table', { name: 'Missions' })).toBeTruthy();
  });

  it('renames a mission in place: Escape cancels, Enter saves through the host', async () => {
    render(<QueryClientProvider client={new QueryClient()}><MissionsPage /></QueryClientProvider>);
    fireEvent.click(screen.getByText('EML Code'));
    fireEvent.click(screen.getByRole('button', { name: 'Mission actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const field = screen.getByLabelText('Mission name') as HTMLInputElement;
    expect(field.value).toBe('EML Code');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.getByRole('heading', { name: 'EML Code' })).toBeTruthy();
    expect(renameProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Mission actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    fireEvent.change(screen.getByLabelText('Mission name'), { target: { value: 'EML' } });
    fireEvent.keyDown(screen.getByLabelText('Mission name'), { key: 'Enter' });
    await waitFor(() => expect(renameProject).toHaveBeenCalledWith('bp-code', 'EML', 's1'));
  });

  it('opens a sub-mission with only its own tasks and a way up to its parent', () => {
    render(<QueryClientProvider client={new QueryClient()}><MissionsPage /></QueryClientProvider>);
    fireEvent.click(screen.getByText('EML UI/UX'));
    const tasks = screen.getByLabelText('Tasks');
    expect(within(tasks).getByText('Cut stable')).toBeTruthy();
    expect(within(tasks).queryByText('Invite users')).toBeNull();
    fireEvent.click(screen.getByText('Part of EML Code'));
    expect(screen.getByRole('heading', { name: 'EML Code' })).toBeTruthy();
  });
});
