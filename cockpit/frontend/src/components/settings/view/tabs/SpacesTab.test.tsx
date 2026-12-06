// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SPACE_HEADER } from '@/lib/space-header';
import { getActiveSpaceId } from '@/stores/usePaneStore';
import { getSpaces, loadSpaces } from '@/stores/useSpaceStore';
import SpacesTab from './SpacesTab';

// The list opens a space's page; the cockpit stays in the space it is in.

const SPACES = [
  { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', agentName: 'Juno', color: 'coral', login: { id: 'home', label: 'Home' } },
  { id: 'other-id', name: 'Other', main: false, shared: false, agent: 'juno', agentName: 'Juno', color: 'violet', login: { id: 'home', label: 'Home' } },
  { id: 'nova-id', name: 'Nova home', main: false, shared: false, agent: 'nova', agentName: 'Nova', color: 'slate', login: { id: 'work', label: 'Work' } },
];

const LOGIN = (id: string, label: string, spaces: string[] = []) => ({ id, label, home: id === 'home', default: id === 'home', spaces, agents: [], providers: {}, removalProblem: null });
let logins = [LOGIN('home', 'Home')];

const AGENT = (id: string, name: string, ownRuntime: boolean, login: string | null) => ({ id, name, brainId: `b-${id}`, spaces: [], ownRuntime, login, chrome: ownRuntime ? true : null, skills: ownRuntime ? 'all' : null, signedIn: null, problem: null });
const AGENTS = [AGENT('juno', 'Juno', false, null), AGENT('nova', 'Nova', true, 'work')];
let moveAnswer: { status: number; body: unknown } | null = null;

const brainInfo = (id: string) => ({ source: 'local', home: '/home', brainId: `brain-of-${id}`, brainFile: `/${id}.db`, agents: [], users: [] });

function hostAnswers() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const space = new Headers(init?.headers).get(SPACE_HEADER) ?? 'none';
    if (moveAnswer && init?.method === 'PATCH' && String(init.body).includes('"agent"')) return new Response(JSON.stringify(moveAnswer.body), { status: moveAnswer.status });
    const body = url.startsWith('/api/spaces') ? (init?.method === 'PATCH' || init?.method === 'POST' ? { space: SPACES[0] } : { spaces: SPACES })
      : url.startsWith('/api/logins') ? { logins, defaultId: 'home' }
      : url === '/api/agents' ? { handle: 'alex', name: 'Alex', agents: AGENTS }
      : url.startsWith('/api/brain-info') ? brainInfo(space)
      : url.startsWith('/api/brain-backups') ? { backups: [], backup: {} }
      : {};
    return new Response(JSON.stringify(body));
  });
}

let fetchMock: ReturnType<typeof hostAnswers>;

const renderTab = () =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SpacesTab /></QueryClientProvider>);

/** Opens a space's page from the list. */
const openSpace = async (name: string) => {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}`) }));
};

beforeEach(async () => {
  logins = [LOGIN('home', 'Home')];
  moveAnswer = null;
  fetchMock = hostAnswers();
  vi.stubGlobal('fetch', fetchMock);
  await loadSpaces();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Settings › Spaces', () => {
  it('lists the spaces with where each stands, and has no way to switch the space from the list', async () => {
    renderTab();
    expect(await screen.findByText('Main space · Juno')).toBeTruthy();
    expect(screen.getByText('Main space · Nova')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /^Other/ })).getByText('Juno')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Switch' })).toBeNull();
    expect(screen.queryByText('active')).toBeNull();
    expect(screen.queryByText('/main-id.db')).toBeNull();
  });

  it('opens a picked space on its own page and leaves the open one alone', async () => {
    const open = getActiveSpaceId();
    renderTab();
    await openSpace('Other');
    await screen.findByText('/other-id.db');
    expect(screen.getByText('Backups')).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Colour of Other' })).toBeTruthy();
    expect(getActiveSpaceId()).toBe(open);
  });

  it('switches between local and shared spaces with tabs', async () => {
    renderTab();
    const local = await screen.findByRole('tab', { name: 'Local' });
    expect(local.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Shared' }));
    expect(screen.getByRole('tab', { name: 'Shared' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText(/No shared space yet/)).toBeTruthy();
    expect(screen.getByText('Join a shared space')).toBeTruthy();
  });

  it('deletes a further local space only with its name typed, and an agent\'s main space never', async () => {
    renderTab();
    await openSpace('Main');
    await screen.findByText("This is Juno's main space. It cannot be deleted.");
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    cleanup();
    renderTab();
    await openSpace('Nova home');
    await screen.findByText("This is Nova's main space. It cannot be deleted.");
    cleanup();
    renderTab();
    await openSpace('Other');
    await screen.findByText('/other-id.db');
    const remove = screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Name of the space to delete'), { target: { value: 'Other' } });
    expect(remove.disabled).toBe(false);
  });

  it('renames a space from its page', async () => {
    renderTab();
    await openSpace('Other');
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));
    fireEvent.change(screen.getByLabelText('Space name'), { target: { value: 'Elsewhere' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(fetchMock).toHaveBeenCalledWith('/api/spaces/other-id', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ name: 'Elsewhere' }) }));
  });

  it('keeps what the host says about a space: its colour, its agent\'s name, its own runtime', async () => {
    expect(getSpaces()[0]).toMatchObject({ color: 'coral', agentName: 'Juno', ownRuntime: false, login: { id: 'home', label: 'Home' } });
  });

  it('backs up the opened space', async () => {
    renderTab();
    await openSpace('Other');
    await screen.findByText('/other-id.db');
    fireEvent.click(screen.getByRole('button', { name: 'Back up now' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([url, init]) => String(url) === '/api/brain-backups' && init?.method === 'POST');
      expect(new Headers(post?.[1]?.headers).get(SPACE_HEADER)).toBe('other-id');
    });
  });
});

describe('Settings › Spaces › Login', () => {
  const twoLogins = () => { logins = [LOGIN('home', 'Home', ['main-id', 'other-id']), LOGIN('work', 'Work', ['nova-id'])]; };

  it('with one login offers no login to pick', async () => {
    renderTab();
    await openSpace('Main');
    await screen.findByText('/main-id.db');
    expect(screen.queryByRole('combobox', { name: 'Login' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Login for the new space' })).toBeNull();
  });

  it('switches a space\'s login only after saying what happens to its chats', async () => {
    twoLogins();
    renderTab();
    await openSpace('Main');
    const picker = await screen.findByRole('combobox', { name: 'Login' }) as HTMLSelectElement;
    expect(picker.value).toBe('home');
    fireEvent.change(picker, { target: { value: 'work' } });
    screen.getByText(/Running chats keep the old login until they restart\. Chats from the old login stay readable but can't be continued\./);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Switch' })); });
    expect(fetchMock).toHaveBeenCalledWith('/api/spaces/main-id', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ login: 'work' }) }));
  });

  it('shows the login of a space on its agent\'s own runtime read-only, as its agent\'s login', async () => {
    twoLogins();
    SPACES[2] = { ...SPACES[2], ownRuntime: true, login: null } as unknown as (typeof SPACES)[number];
    try {
      await loadSpaces();
      renderTab();
      await openSpace('Nova home');
      expect(await screen.findByText('Work')).toBeTruthy();
      expect(screen.getByText(/Nova's login\. Change it in Settings › Agents\./)).toBeTruthy();
      expect(screen.queryByRole('combobox', { name: 'Login' })).toBeNull();
    } finally {
      SPACES[2] = { ...SPACES[2], ownRuntime: false, login: { id: 'work', label: 'Work' } } as unknown as (typeof SPACES)[number];
    }
  });

  it('creates a new space on the login picked, the default first', async () => {
    twoLogins();
    renderTab();
    const picker = await screen.findByRole('combobox', { name: 'Login for the new space' }) as HTMLSelectElement;
    expect(picker.value).toBe('home');
    fireEvent.change(picker, { target: { value: 'work' } });
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Client' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(fetchMock).toHaveBeenCalledWith('/api/spaces', expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Client', agent: 'juno', login: 'work' }) }));
  });
});

describe('Settings › Spaces › Agent', () => {
  const posted = () => fetchMock.mock.calls.filter(([url, init]) => String(url) === '/api/spaces' && init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));

  it('creates a space for an existing agent; one with its own environment takes no login', async () => {
    logins = [LOGIN('home', 'Home'), LOGIN('work', 'Work')];
    renderTab();
    const agent = await screen.findByRole('combobox', { name: 'Agent of the new space' }) as HTMLSelectElement;
    await waitFor(() => expect(agent.value).toBe('juno'));
    fireEvent.change(agent, { target: { value: 'nova' } });
    expect(screen.queryByRole('combobox', { name: 'Login for the new space' })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Client' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(posted()).toEqual([{ name: 'Client', agent: 'nova' }]);
  });

  it('creates a space with a new agent, named and on the login picked', async () => {
    logins = [LOGIN('home', 'Home'), LOGIN('work', 'Work')];
    renderTab();
    const agent = await screen.findByRole('combobox', { name: 'Agent of the new space' });
    fireEvent.change(agent, { target: { value: 'new' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Name of the new agent' }), { target: { value: 'Vera' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Login for the new agent' }), { target: { value: 'work' } });
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Client' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(posted()).toEqual([{ name: 'Client', newAgent: { name: 'Vera', login: 'work' } }]);
  });

  it('moves a space to another agent after saying what moves along', async () => {
    renderTab();
    await openSpace('Other');
    const agent = await screen.findByRole('combobox', { name: 'Agent' }) as HTMLSelectElement;
    await waitFor(() => expect(agent.value).toBe('juno'));
    fireEvent.change(agent, { target: { value: 'nova' } });
    expect(screen.getByText(/Its chats move along/)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Move' })); });
    expect(fetchMock).toHaveBeenCalledWith('/api/spaces/other-id', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ agent: 'nova' }) }));
  });

  it('says to stop the space\'s sessions first when they run', async () => {
    moveAnswer = { status: 409, body: { error: { code: 'SESSIONS_RUNNING', message: 'Sessions are running in this space. Stop them first.' } } };
    renderTab();
    await openSpace('Other');
    const agent = await screen.findByRole('combobox', { name: 'Agent' }) as HTMLSelectElement;
    await waitFor(() => expect(agent.value).toBe('juno'));
    fireEvent.change(agent, { target: { value: 'nova' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Move' })); });
    expect(await screen.findByText(/Stop its sessions first/)).toBeTruthy();
  });
});
