// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import type { Project } from '@/types/app';

const mocks = vi.hoisted(() => ({
  brainGet: vi.fn(),
  brainPost: vi.fn(),
  linkProject: vi.fn(),
  deleteProject: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ brainGet: mocks.brainGet, brainPost: mocks.brainPost }));
vi.mock('@/utils/api', () => ({ api: { linkProject: mocks.linkProject, deleteProject: mocks.deleteProject } }));
// The Locked space is a shared brain that takes no writes now.
vi.mock('@/stores/useTeamStore', () => ({
  useWritable: (space?: string) => (space === 'locked' ? { writable: false, reason: 'Locked is offline.' } : { writable: true, reason: null }),
}));

import LinkFoldersBanner from '@/components/app/LinkFoldersBanner';
import { showSpace } from '@/stores/usePaneStore';
import LinkProjectDialog from './LinkProjectDialog';

const ok = (body: unknown = { success: true }) => new Response(JSON.stringify(body));
const fail = (status: number, message: string) => new Response(JSON.stringify({ error: { code: 'X', message } }), { status });

const scratch: Project = { projectId: 'scratch', displayName: 'Scratch', kind: 'folder', linkable: true, fullPath: '/work/scratch', sessionMeta: { total: 2 } };
const notes: Project = { projectId: 'notes', displayName: 'Lighthouse', kind: 'folder', linkable: true, fullPath: '/work/notes', sessionMeta: { total: 1 } };
const ownFolder: Project = { projectId: 'hygiene', displayName: 'Brain hygiene', kind: 'folder', linkable: false, fullPath: '/home/.cockpit/hygiene' };

// The brain has Lighthouse (free), Atlas (runs in another folder) and an archived one.
const brainProjects = [
  { id: 'lighthouse', name: 'Lighthouse', status: 'active' },
  { id: 'atlas', name: 'Atlas', status: 'active' },
  { id: 'old', name: 'Old', status: 'archived' },
];
const cockpitProjects: Project[] = [
  { projectId: 'bp-atlas', kind: 'brain', brainProjectId: 'atlas', displayName: 'Atlas', fullPath: '/work/atlas' },
];

/** Goal and target date of a new mission (brain schema 28); `of` names the folder's row in the list. */
const basics = (of?: string) => {
  const name = (what: string) => (of ? `${what} for ${of}` : what);
  fireEvent.change(screen.getByRole('textbox', { name: name('Goal') }), { target: { value: 'Scratch is tidy' } });
  fireEvent.change(screen.getByLabelText(name('Target date')), { target: { value: '2027-03-31' } });
};
const wrap = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

beforeEach(() => {
  mocks.brainGet.mockResolvedValue({ missions: brainProjects });
  mocks.brainPost.mockImplementation(async (_path: string, body: { id: string }) => ({ object: body, created: true }));
  mocks.linkProject.mockResolvedValue(ok());
  mocks.deleteProject.mockResolvedValue(ok());
  vi.stubGlobal('fetch', vi.fn(async () => ok({ projects: cockpitProjects })));
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Object.values(mocks).forEach((m) => m.mockReset());
});

describe('link to brain project dialog', () => {
  it('offers the open brain projects; one in another folder is disabled, archived ones are left out', async () => {
    wrap(<LinkProjectDialog project={scratch} onClose={() => {}} onLinked={() => {}} />);
    const select = screen.getByRole('combobox', { name: 'Existing project' });
    await waitFor(() => expect(within(select).getByRole('option', { name: 'Lighthouse' })).toBeTruthy());
    expect((within(select).getByRole('option', { name: 'Atlas (runs in another folder)' }) as HTMLOptionElement).disabled).toBe(true);
    expect(within(select).queryByRole('option', { name: 'Old' })).toBeNull();
  });

  it('links to the picked project', async () => {
    const onLinked = vi.fn();
    const onClose = vi.fn();
    wrap(<LinkProjectDialog project={scratch} onClose={onClose} onLinked={onLinked} />);
    const select = screen.getByRole('combobox', { name: 'Existing project' });
    await waitFor(() => expect(within(select).getByRole('option', { name: 'Lighthouse' })).toBeTruthy());
    fireEvent.change(select, { target: { value: 'lighthouse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(onLinked).toHaveBeenCalled());
    expect(mocks.linkProject).toHaveBeenCalledWith('scratch', 'lighthouse', undefined);
    expect(onClose).toHaveBeenCalled();
  });

  it('makes a new project named after the folder in the folder\'s space, then links it', async () => {
    const onLinked = vi.fn();
    wrap(<LinkProjectDialog project={{ ...scratch, __spaceId: 'work' }} onClose={() => {}} onLinked={onLinked} />);
    fireEvent.click(screen.getByRole('radio', { name: 'New mission' }));
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Scratch');
    // Brain schema 28: a new mission needs a goal and a KPI (a target date here) — without them nothing is made
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    expect((await screen.findByRole('alert')).textContent).toBe('A mission needs a goal: one line, what is true when it is reached.')
    expect(mocks.brainPost).not.toHaveBeenCalled();
    basics();
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(onLinked).toHaveBeenCalled());
    expect(mocks.brainPost).toHaveBeenCalledWith('/object/mission', expect.objectContaining({
      id: 'scratch', name: 'Scratch', goal: 'Scratch is tidy', kpi: { due: '2027-03-31' }, mode: 'ends',
    }), 'work');
    expect(mocks.linkProject).toHaveBeenCalledWith('scratch', 'scratch', 'work');
  });

  it('makes no new project while the folder\'s space is not known, and says why', async () => {
    wrap(<LinkProjectDialog project={scratch} onClose={() => {}} onLinked={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: 'New mission' }));
    const link = screen.getByRole('button', { name: 'Link' }) as HTMLButtonElement;
    expect(link.disabled).toBe(true);
    const reason = 'The folder’s space isn’t known yet, so no project can be made for it. Pick an existing project instead.';
    expect(screen.getByText(reason)).toBeTruthy();
    expect(link.title).toBe(reason);
  });

  it('makes no new project in a space that takes no writes, and says why', async () => {
    wrap(<LinkProjectDialog project={{ ...scratch, __spaceId: 'locked' }} onClose={() => {}} onLinked={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: 'New mission' }));
    const link = screen.getByRole('button', { name: 'Link' }) as HTMLButtonElement;
    expect(link.disabled).toBe(true);
    expect(link.title).toBe('Locked is offline.');
  });

  it('shows the host\'s refusal inline and keeps the dialog; a retry does not make the project twice', async () => {
    mocks.linkProject.mockResolvedValueOnce(fail(502, 'The brain did not answer. Nothing was changed; try again.'));
    const onLinked = vi.fn();
    wrap(<LinkProjectDialog project={{ ...scratch, __spaceId: 'work' }} onClose={() => {}} onLinked={onLinked} />);
    fireEvent.click(screen.getByRole('radio', { name: 'New mission' }));
    basics();
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    expect((await screen.findByRole('alert')).textContent).toContain('The brain did not answer');
    expect(onLinked).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(onLinked).toHaveBeenCalled());
    expect(mocks.brainPost).toHaveBeenCalledTimes(1);
    expect(mocks.linkProject).toHaveBeenLastCalledWith('scratch', 'scratch', 'work');
  });
});

describe('folders banner and list', () => {
  it('counts only the linkable folders and is gone when none is left', () => {
    const props = { onChanged: () => {}, onRemoved: () => {} };
    const { rerender } = wrap(<LinkFoldersBanner space="work" projects={[scratch, notes, ownFolder]} {...props} />);
    expect(screen.getByRole('status').textContent).toContain('2 folders aren’t in a brain project yet.');
    rerender(<QueryClientProvider client={new QueryClient()}><LinkFoldersBanner space="work" projects={[ownFolder]} {...props} /></QueryClientProvider>);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('applies each row in turn, says which worked and keeps the failed one', async () => {
    mocks.linkProject.mockImplementation(async (id: string) => (id === 'notes' ? fail(409, 'Lighthouse already runs in /x') : ok()));
    const onChanged = vi.fn();
    const onRemoved = vi.fn();
    wrap(<LinkFoldersBanner space="work" projects={[scratch, notes]} onChanged={onChanged} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link them' }));
    const dialog = screen.getByRole('dialog', { name: 'Link folders to brain projects' });
    expect(within(dialog).getByText(/2 sessions/)).toBeTruthy();
    // First guesses: Lighthouse the brain project of that name; Scratch has none and waits (later), nothing is made unasked.
    const scratchChoice = screen.getByRole('combobox', { name: 'What to do with Scratch' }) as HTMLSelectElement;
    const notesChoice = screen.getByRole('combobox', { name: 'What to do with Lighthouse' }) as HTMLSelectElement;
    await waitFor(() => expect(notesChoice.value).toBe('link:lighthouse'));
    expect(scratchChoice.value).toBe('later');
    fireEvent.change(scratchChoice, { target: { value: 'remove' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(within(dialog).getByText('Removed from the cockpit')).toBeTruthy());
    expect(await within(dialog).findByText('Lighthouse already runs in /x')).toBeTruthy();
    expect(mocks.deleteProject).toHaveBeenCalledWith('scratch', false, 'work');
    expect(onRemoved).toHaveBeenCalledWith('scratch');
    expect(onChanged).toHaveBeenCalledTimes(1);
    // The failed row stays to try again; the done one has no choice left.
    expect(screen.queryByRole('combobox', { name: 'What to do with Scratch' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'What to do with Lighthouse' })).toBeTruthy();
    expect(within(dialog).getByText('1 done · 1 failed')).toBeTruthy();
  });

  it('makes a new project for a folder in the list\'s space', async () => {
    wrap(<LinkFoldersBanner space="work" projects={[scratch]} onChanged={() => {}} onRemoved={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link it' }));
    const dialog = screen.getByRole('dialog', { name: 'Link folders to brain projects' });
    const choice = screen.getByRole('combobox', { name: 'What to do with Scratch' }) as HTMLSelectElement;
    await waitFor(() => expect(choice.disabled).toBe(false));
    expect(mocks.brainGet).toHaveBeenCalledWith('/missions', undefined, 'work');
    fireEvent.change(choice, { target: { value: 'new' } });
    // a new mission needs its goal and target date before Apply
    expect((within(dialog).getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
    basics('Scratch');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(within(dialog).getByText('Linked to Scratch')).toBeTruthy());
    expect(mocks.brainPost).toHaveBeenCalledWith('/object/mission', expect.objectContaining({ id: 'scratch', name: 'Scratch', goal: 'Scratch is tidy' }), 'work');
  });

  it('links and removes in the list\'s space, even when another space is opened during Apply', async () => {
    mocks.brainPost.mockImplementation(async (_path: string, body: { id: string }) => {
      act(() => { showSpace('other'); });
      return { object: body, created: true };
    });
    wrap(<LinkFoldersBanner space="work" projects={[scratch, notes]} onChanged={() => {}} onRemoved={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link them' }));
    const dialog = screen.getByRole('dialog', { name: 'Link folders to brain projects' });
    const scratchChoice = screen.getByRole('combobox', { name: 'What to do with Scratch' }) as HTMLSelectElement;
    await waitFor(() => expect(scratchChoice.disabled).toBe(false));
    fireEvent.change(scratchChoice, { target: { value: 'new' } });
    basics('Scratch');
    fireEvent.change(screen.getByRole('combobox', { name: 'What to do with Lighthouse' }), { target: { value: 'remove' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(within(dialog).getByText('Linked to Scratch')).toBeTruthy());
    await waitFor(() => expect(within(dialog).getByText('Removed from the cockpit')).toBeTruthy());
    expect(mocks.brainPost).toHaveBeenCalledWith('/object/mission', expect.anything(), 'work');
    expect(mocks.linkProject).toHaveBeenCalledWith('scratch', 'scratch', 'work');
    expect(mocks.deleteProject).toHaveBeenCalledWith('notes', false, 'work');
    act(() => { showSpace(null); });
  });

  it('makes no new project in a space that takes no writes', async () => {
    wrap(<LinkFoldersBanner space="locked" projects={[scratch]} onChanged={() => {}} onRemoved={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link it' }));
    const choice = screen.getByRole('combobox', { name: 'What to do with Scratch' }) as HTMLSelectElement;
    await waitFor(() => expect(choice.disabled).toBe(false));
    fireEvent.change(choice, { target: { value: 'new' } });
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Later leaves a folder alone', async () => {
    wrap(<LinkFoldersBanner space="work" projects={[scratch]} onChanged={() => {}} onRemoved={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link it' }));
    const choice = screen.getByRole('combobox', { name: 'What to do with Scratch' }) as HTMLSelectElement;
    await waitFor(() => expect(choice.disabled).toBe(false));
    fireEvent.change(choice, { target: { value: 'later' } });
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
