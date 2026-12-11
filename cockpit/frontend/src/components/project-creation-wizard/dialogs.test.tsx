// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { Project } from '@/types/app';

const { never, brainPost, setProjectPath } = vi.hoisted(() => {
  const never = (): Promise<unknown> => new Promise(() => {});
  return { never, brainPost: vi.fn(never), setProjectPath: vi.fn(never) };
});
vi.mock('@/lib/api', () => ({ brainGet: async () => ({ missions: [{ id: 'lighthouse' }] }), brainPost }));
vi.mock('@/utils/api', () => ({ api: { setProjectPath } }));
vi.mock('@/stores/useTeamStore', () => ({ useWritable: () => ({ writable: true, reason: null }) }));
vi.mock('@/stores/useSpaceStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSpaces: () => [{ id: 'main', name: 'Private', main: true }, { id: 'team', name: 'Team', main: false }],
}));
vi.mock('./data/folderApi', () => ({ fetchFolderListing: async () => ({ path: '/', suggestions: [] }) }));


import ProjectCreationWizard from './ProjectCreationWizard';
import ProjectFolderDialog from './ProjectFolderDialog';

afterEach(() => {
  cleanup();
  brainPost.mockReset().mockImplementation(never);
  setProjectPath.mockReset().mockImplementation(never);
});

const scrimOf = (dialog: HTMLElement) => dialog.previousElementSibling as HTMLElement;
const escape = () => fireEvent.keyDown(document, { key: 'Escape' });

function wizard(onClose = vi.fn(), onProjectCreated = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectCreationWizard onClose={onClose} onProjectCreated={onProjectCreated} />
    </QueryClientProvider>,
  );
  return { onClose, onProjectCreated, dialog: screen.getByRole('dialog', { name: 'Add project' }) };
}

const typeName = (name: string) => fireEvent.change(screen.getByPlaceholderText('e.g. Lighthouse'), { target: { value: name } });
// Brain schema 28: a mission needs a goal and a KPI — here its short form, a target date.
const typeBasics = (goal = 'It ships', due = '2027-03-31') => {
  fireEvent.change(screen.getByLabelText('Goal'), { target: { value: goal } });
  fireEvent.change(screen.getByLabelText('Target date'), { target: { value: due } });
};
const typeFolder = (path: string) => fireEvent.change(screen.getByPlaceholderText('/path/to/project or ~/project'), { target: { value: path } });

describe('add-project dialog', () => {
  it('closes on Escape but not on a click beside it, which would lose what was typed', () => {
    const { onClose, dialog } = wizard();
    fireEvent.click(scrimOf(dialog));
    expect(onClose).not.toHaveBeenCalled();
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open on Escape while it creates the project', async () => {
    const { onClose } = wizard();
    fireEvent.change(screen.getByPlaceholderText('e.g. Lighthouse'), { target: { value: 'Lighthouse' } });
    typeBasics();
    fireEvent.click(await screen.findByRole('button', { name: 'Create project' }));
    escape();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('makes only brain projects: no folder-only mode, an optional folder instead', () => {
    wizard();
    expect(screen.queryByRole('radiogroup', { name: 'Project kind' })).toBeNull();
    expect(screen.queryByText('Local cockpit folder')).toBeNull();
    expect(screen.getByText('Folder (optional)')).toBeTruthy();
    expect(screen.getByText(/Leave it empty and the cockpit makes one/)).toBeTruthy();
  });

  it('creates the brain project with a fresh id and no folder call when the folder is empty', async () => {
    brainPost.mockResolvedValue({ object: { id: 'lighthouse-2' }, created: true });
    const { onProjectCreated } = wizard();
    typeName('Lighthouse');
    expect(await screen.findByText('mission.lighthouse-2')).toBeTruthy();
    typeBasics();
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(onProjectCreated).toHaveBeenCalledWith({ id: 'lighthouse-2' }));
    expect(brainPost).toHaveBeenCalledWith('/object/mission', expect.objectContaining({
      id: 'lighthouse-2', name: 'Lighthouse', status: 'active', goal: 'It ships', kpi: { due: '2027-03-31' }, mode: 'ends',
    }), 'main');
    expect(setProjectPath).not.toHaveBeenCalled();
  });

  it('sets the given folder on the new project', async () => {
    brainPost.mockResolvedValue({ object: { id: 'beacon' }, created: true });
    setProjectPath.mockResolvedValue(new Response(JSON.stringify({ project: {} })));
    const { onProjectCreated } = wizard();
    typeName('Beacon');
    typeBasics();
    typeFolder('/work/beacon');
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(onProjectCreated).toHaveBeenCalled());
    expect(setProjectPath).toHaveBeenCalledWith('bp-beacon', '/work/beacon', 'main');
  });

  it('from Missions: speaks of a mission, makes it in the given space and saves its KPI', async () => {
    brainPost.mockResolvedValue({ object: { id: 'beacon' }, created: true });
    const onProjectCreated = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProjectCreationWizard space="team" mission onClose={vi.fn()} onProjectCreated={onProjectCreated} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('dialog', { name: 'New mission' })).toBeTruthy();
    typeName('Beacon');
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: '100 paying customers' } });
    fireEvent.click(screen.getByLabelText('Grows: the next milestone after this one'));
    fireEvent.change(screen.getByLabelText('KPI name'), { target: { value: 'Paying customers' } });
    fireEvent.change(screen.getByLabelText('Now'), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('Target'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create mission' }));
    await waitFor(() => expect(onProjectCreated).toHaveBeenCalled());
    expect(brainPost).toHaveBeenCalledWith('/object/mission', expect.objectContaining({
      name: 'Beacon', goal: '100 paying customers', mode: 'grows', kpi: { label: 'Paying customers', start: 0, value: 12, target: 100 },
    }), 'team');
  });

  it('from Missions: no goal, or a KPI without a target or date, is not saved and says why', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProjectCreationWizard mission onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    typeName('Beacon');
    fireEvent.click(screen.getByRole('button', { name: 'Create mission' }));
    expect((await screen.findByRole('alert')).textContent).toBe('A mission needs a goal: one line, what is true when it is reached.');
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'It ships' } });
    fireEvent.change(screen.getByLabelText('KPI name'), { target: { value: 'Installs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create mission' }));
    expect((await screen.findByRole('alert')).textContent).toBe('A mission needs a KPI: a target to reach, a target date, or both.');
    expect(brainPost).not.toHaveBeenCalled();
  });

  it('asks for the goal and the KPI when opened as a project too: every brain project is a mission', () => {
    wizard();
    expect(screen.getByLabelText('Target')).toBeTruthy();
    expect(screen.getByLabelText('Target date')).toBeTruthy();
  });

  it('says the project exists when its folder was not taken', async () => {
    brainPost.mockResolvedValue({ object: { id: 'beacon' }, created: true });
    setProjectPath.mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Not a directory' } }), { status: 400 }));
    const { onClose, onProjectCreated } = wizard();
    typeName('Beacon');
    typeBasics();
    typeFolder('/nope');
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Beacon was created, but its folder was not set: Not a directory');
    expect(onProjectCreated).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onProjectCreated).toHaveBeenCalledWith({ id: 'beacon' });
    expect(onClose).not.toHaveBeenCalled();
    expect(brainPost).toHaveBeenCalledTimes(1);
  });
});

describe('link-folder dialog', () => {
  const project = { projectId: 'p1', displayName: 'Lighthouse', fullPath: '/work/lighthouse' } as unknown as Project;

  it('closes on Escape but not on a click beside it, and not while it saves', () => {
    const onClose = vi.fn();
    render(<ProjectFolderDialog project={project} onClose={onClose} onSaved={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Change folder' });
    fireEvent.click(scrimOf(dialog));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Link folder' }));
    escape();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on Escape when idle', () => {
    const onClose = vi.fn();
    render(<ProjectFolderDialog project={project} onClose={onClose} onSaved={() => {}} />);
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

