// @vitest-environment jsdom
// The space a new project or mission goes into: the dialog shows it, the user can change it, and everything the
// dialog sends goes there, never to whatever space happens to be active when the request leaves.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Board } from '@/lib/task-board';
import type { SpaceInfo } from '@/stores/useSpaceStore';

const space = (id: string, name: string, extra: Partial<SpaceInfo> = {}): SpaceInfo => ({
  id, name, main: false, agent: 'iver', upgrade: null, shared: false, ...extra,
});
const ALL_SPACES = [space('main', 'Private', { main: true }), space('qm', 'Qualimero'), space('side', 'Side'), space('team', 'Team', { shared: true })];
const live = vi.hoisted(() => ({ spaces: [] as SpaceInfo[] }));

const board: Board = {
  at: new Date().toISOString(), viewer: 'kevin', projects: [], tasks: [], inbox: [], snoozed: [], events: [], counts: { needsYou: 0, inbox: 0 },
  spaces: [{ id: 'main', name: 'Private', agents: ['iver'] }, { id: 'qm', name: 'Qualimero', agents: ['iver'] }, { id: 'side', name: 'Side', agents: ['iver'] }],
};
vi.mock('@/lib/task-board', async (orig) => ({ ...(await orig<object>()), useTaskBoard: () => ({ data: board, isError: false, refetch: vi.fn() }) }));
vi.mock('@/lib/missions', async (orig) => ({ ...(await orig<object>()), useMissions: () => ({ missions: [], failed: [], loading: false }) }));
vi.mock('@/stores/useSpaceStore', async (orig) => ({ ...(await orig<object>()), useSpaces: () => live.spaces }));
// A shared brain that is not live takes no write (useTeamStore); here the Team space is such a one.
vi.mock('@/stores/useTeamStore', () => ({
  useWritable: (spaceId?: string) => (spaceId === 'team' ? { writable: false, reason: 'Team is offline: the brain server did not answer.' } : { writable: true, reason: null }),
}));
vi.mock('./data/folderApi', () => ({ fetchFolderListing: async () => ({ path: '/', suggestions: [] }) }));

import { MissionsPage } from '@/components/missions/MissionsPage';
import { ADD_PROJECT_EVENT, type AddProjectRequest } from '@/components/projects/useProjectActions';
import { installSpaceHeader } from '@/lib/space-fetch';
import { showSpace } from '@/stores/usePaneStore';
import { getTaskFilter, setTaskFilter } from '@/stores/useTaskFilterStore';

import ProjectCreationWizard from './ProjectCreationWizard';

type Call = { method: string; url: string; space: string | null };
const calls: Call[] = [];
// Each space's brain has its own projects: Side already has a Launch.
const brainProjects: Record<string, Array<{ id: string }>> = { side: [{ id: 'launch' }] };
let folderAnswer = (): Response => new Response(JSON.stringify({ project: {} }));
const raw = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? 'GET';
  const header = new Headers(init?.headers).get('x-cockpit-space');
  calls.push({ method, url, space: header });
  if (url.endsWith('/object/project')) {
    const body = JSON.parse(String(init?.body)) as { id: string };
    return new Response(JSON.stringify({ object: { id: body.id }, created: true }));
  }
  if (method === 'PATCH') return folderAnswer();
  return new Response(JSON.stringify({ projects: brainProjects[header ?? 'main'] ?? [] }));
});
window.fetch = raw as typeof fetch;
installSpaceHeader();

const projectPost = () => calls.find((c) => c.method === 'POST' && c.url.endsWith('/object/project'));
const takenReads = () => calls.filter((c) => c.method === 'GET' && c.url.startsWith('/api/brain/projects')).map((c) => c.space);

beforeEach(() => { live.spaces = ALL_SPACES; });
afterEach(() => {
  cleanup();
  calls.length = 0;
  folderAnswer = () => new Response(JSON.stringify({ project: {} }));
  act(() => { showSpace(null); setTaskFilter({ spaceId: null }); });
});

/** "New mission" on the Missions page, and the request it sends to the add-project wizard. */
function askFromMissionsPage(): AddProjectRequest {
  let asked: AddProjectRequest | null = null;
  const listen = (e: Event) => { asked = (e as CustomEvent<AddProjectRequest>).detail; };
  window.addEventListener(ADD_PROJECT_EVENT, listen);
  render(<MissionsPage />);
  fireEvent.click(screen.getByRole('button', { name: 'New mission' }));
  window.removeEventListener(ADD_PROJECT_EVENT, listen);
  cleanup();
  if (!asked) throw new Error('New mission sent no request');
  return asked;
}

function openWizard(request: AddProjectRequest, onProjectCreated = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectCreationWizard space={request.space} mission={request.mission} onClose={vi.fn()} onProjectCreated={onProjectCreated} />
    </QueryClientProvider>,
  );
  return { onProjectCreated };
}

const typeName = (name: string) => fireEvent.change(screen.getByPlaceholderText('e.g. Lighthouse'), { target: { value: name } });
const pickSpace = (from: string, to: string) => {
  fireEvent.click(screen.getByRole('button', { name: `Space: ${from}` }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: to }));
};

describe('the space of a new mission', () => {
  it('Missions on "All spaces": the dialog shows the active space and the mission goes there, even when another space is shown before Create', async () => {
    act(() => { showSpace('qm'); });
    const asked = askFromMissionsPage();
    expect(asked.space).toBeUndefined();
    const { onProjectCreated } = openWizard(asked);
    expect(screen.getByRole('button', { name: 'Space: Qualimero' })).toBeTruthy();
    typeName('Launch');
    // Opening a task of another space shows that space (TaskBoard.openTask) while the dialog is open.
    act(() => { showSpace('side'); });
    fireEvent.click(screen.getByRole('button', { name: 'Create mission' }));
    await waitFor(() => expect(onProjectCreated).toHaveBeenCalled());
    expect(projectPost()?.space).toBe('qm');
    expect(takenReads()).toEqual(['qm']);
    // All spaces stay shown: the new mission is in the list.
    expect(getTaskFilter().spaceId).toBeNull();
  });

  it('Missions filtered to Private while Side is active: the dialog shows Private, and picking Side makes it there', async () => {
    act(() => { showSpace('side'); setTaskFilter({ spaceId: 'main' }); });
    const asked = askFromMissionsPage();
    const { onProjectCreated } = openWizard(asked);
    expect(screen.getByRole('button', { name: 'Space: Private' })).toBeTruthy();
    typeName('Launch');
    expect(await screen.findByText('project.launch')).toBeTruthy();
    pickSpace('Private', 'Side');
    // Side has a Launch already: its ids are read again and the new one steps around it.
    expect(await screen.findByText('project.launch-2')).toBeTruthy();
    expect(takenReads()).toEqual(['main', 'side']);
    fireEvent.click(screen.getByRole('button', { name: 'Create mission' }));
    await waitFor(() => expect(onProjectCreated).toHaveBeenCalled());
    expect(projectPost()?.space).toBe('side');
    // The page was filtered to another space: it now shows the one the mission went into.
    expect(getTaskFilter().spaceId).toBe('side');
  });

  it('shows the space as a fixed chip when there is only one', () => {
    live.spaces = [space('main', 'Private', { main: true })];
    openWizard({});
    expect(screen.queryByRole('button', { name: /^Space/ })).toBeNull();
    expect(screen.getByText('Private')).toBeTruthy();
  });

  it('disables Create with the reason when the space is a shared one that takes no writes', () => {
    openWizard({ space: 'team' });
    expect(screen.getByRole('button', { name: 'Space: Team' })).toBeTruthy();
    typeName('Launch');
    const create = screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(create.title).toBe('Team is offline: the brain server did not answer.');
    pickSpace('Team', 'Side');
    expect((screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps the space when the folder was not set, and set it in that space', async () => {
    folderAnswer = () => new Response(JSON.stringify({ error: { message: 'Not a directory' } }), { status: 400 });
    act(() => { showSpace('qm'); });
    openWizard({});
    pickSpace('Qualimero', 'Side');
    typeName('Beacon');
    fireEvent.change(screen.getByPlaceholderText('/path/to/project or ~/project'), { target: { value: '/nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Beacon was created, but its folder was not set');
    expect(calls.find((c) => c.method === 'PATCH')?.space).toBe('side');
    // Made: the space is fixed now and still names Side.
    expect(screen.queryByRole('button', { name: /^Space/ })).toBeNull();
    expect(screen.getByText('Side')).toBeTruthy();
  });
});
