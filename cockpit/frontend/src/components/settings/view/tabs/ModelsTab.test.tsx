// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadSpaces } from '@/stores/useSpaceStore';
import { showModelsInSettings } from '../../hooks/useAgents';
import ModelsTab from './ModelsTab';

vi.mock('./RuntimeRows', () => ({ default: () => null }));

// One login: the user picks nothing. Several: a picker says which login the sign-ins act on.

const claude = {
  id: 'claude', label: 'Claude Code', version: '2.1.0', problem: null, problemHint: '', signedIn: false, isDefault: true, settings: null,
  runtime: { channel: 'stable', autoUpdate: true, current: '2.1.0', previous: null, lastCheckAt: null, lastResult: null },
};

const home = {
  id: 'home', label: 'Home', home: true, default: true, spaces: ['main-id'], removalProblem: "The home login can't be removed.",
  providers: { claude: { signedIn: true, account: { email: 'name@example.com', plan: 'max' } } },
};
const work = { id: 'work', label: 'Work', home: false, default: false, spaces: [], providers: { claude: { signedIn: false, account: null } }, removalProblem: null };
const side = { id: 'side', label: 'Side', home: false, default: false, spaces: ['other-id'], providers: { claude: { signedIn: false, account: null } },
  removalProblem: 'Used by Other; give those spaces another login first.' };

const qwen = {
  id: 'qwen', label: 'Qwen Code', version: '0.29.4', problem: null, problemHint: '', signedIn: false, isDefault: false,
  settings: { permissionMode: 'auto', baseUrl: '', model: '', apiKeySet: false, sandboxed: false },
  runtime: { channel: 'stable', autoUpdate: true, current: '0.29.4', previous: null, lastCheckAt: null, lastResult: null },
};
const ON_LOGINS = [
  { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', login: { id: 'home', label: 'Home' } },
  { id: 'other-id', name: 'Other', main: false, shared: false, agent: 'juno', login: { id: 'side', label: 'Side' } },
];

let logins: unknown[] = [home];
let spaces: unknown[] = ON_LOGINS;
let providers: unknown[] = [claude];
let fetchMock: ReturnType<typeof vi.fn>;

function host() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.startsWith('/api/spaces')) {
      return Response.json({ spaces });
    }
    if (url.startsWith('/api/logins/side') && method === 'DELETE') {
      return Response.json({ error: { code: 'LOGIN_IN_USE', message: 'The login is used by Other.' } }, { status: 409 });
    }
    if (url.startsWith('/api/logins')) return Response.json({ logins, defaultId: 'home' });
    if (url.startsWith('/api/agents/login')) {
      return Response.json({ mode: 'login', permissionMode: 'auto', token: { set: false, prefix: null }, account: { loggedIn: false } });
    }
    if (url === '/api/agents') {
      return Response.json({ handle: 'alex', name: 'Alex', agents: [
        { id: 'juno', name: 'Juno', brainId: 'b1', spaces: [] },
        { id: 'nova', name: 'Nova', brainId: 'b2', spaces: [], ownRuntime: true, login: 'work', signedIn: { claude: true, codex: false } },
      ] });
    }
    if (url.startsWith('/api/providers/claude/sign-in') && method === 'POST') {
      return Response.json({ id: 'a1', state: 'waiting', url: 'https://example.com/sign-in', userCode: null, takesCode: true, error: null });
    }
    if (url.startsWith('/api/providers')) return Response.json({ providers });
    return Response.json({});
  });
}

async function show() {
  await act(async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ModelsTab /></QueryClientProvider>);
  });
}

beforeEach(async () => {
  spaces = ON_LOGINS;
  providers = [claude];
  fetchMock = host();
  vi.stubGlobal('fetch', fetchMock);
  await loadSpaces();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Settings › Models › Logins', () => {
  it('with one login shows its account and no picker', async () => {
    logins = [home];
    await show();
    await screen.findByText('Claude Code: name@example.com · Max');
    expect(screen.queryByRole('combobox', { name: 'Login' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add a login' })).toBeTruthy();
  });

  it('adds a login by name', async () => {
    logins = [home];
    await show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a login' }));
    fireEvent.change(screen.getByLabelText('New login name'), { target: { value: 'Work' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })); });
    expect(fetchMock).toHaveBeenCalledWith('/api/logins', expect.objectContaining({ method: 'POST', body: JSON.stringify({ label: 'Work' }) }));
  });

  it('with two logins shows the picker and why a login cannot be removed', async () => {
    logins = [home, work, side];
    await show();
    await screen.findByRole('combobox', { name: 'Login' });
    const [removeHome, removeWork, removeSide] = screen.getAllByRole('button', { name: 'Remove' }) as HTMLButtonElement[];
    expect(removeHome.disabled).toBe(true);
    expect(removeHome.getAttribute('title')).toBe("The home login can't be removed.");
    expect(removeWork.disabled).toBe(false);
    expect(removeSide.disabled).toBe(true);
    expect(removeSide.getAttribute('title')).toContain('Used by Other');
    expect(screen.getByText('Default')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Make default' })).toHaveLength(2);
  });

  it('renames a login', async () => {
    logins = [home, work];
    await show();
    await screen.findByRole('combobox', { name: 'Login' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[1]);
    fireEvent.change(screen.getByLabelText('Login name'), { target: { value: 'Office' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(fetchMock).toHaveBeenCalledWith('/api/logins/work', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ label: 'Office' }) }));
  });

  it('leaves a login unchanged when the rename is cancelled', async () => {
    logins = [home, work];
    await show();
    await screen.findByRole('combobox', { name: 'Login' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[1]);
    fireEvent.change(screen.getByLabelText('Login name'), { target: { value: 'Office' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Login name')).toBeNull();
    expect(screen.getAllByText('Work').length).toBeGreaterThan(0);
    expect(fetchMock).not.toHaveBeenCalledWith('/api/logins/work', expect.objectContaining({ method: 'PATCH' }));
  });

  it('makes a login the default', async () => {
    logins = [home, work];
    await show();
    await screen.findByRole('combobox', { name: 'Login' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Make default' })); });
    expect(fetchMock).toHaveBeenCalledWith('/api/logins/work', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ default: true }) }));
  });

  it('shows the host message when it refuses a removal', async () => {
    logins = [home, work, { ...side, spaces: [], removalProblem: null }];
    await show();
    await screen.findByRole('combobox', { name: 'Login' });
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[2]); });
    await screen.findByText('The login is used by Other.');
  });

  it('shows which agents use each login, and why one used by an agent can\'t be removed', async () => {
    logins = [
      { ...home, agents: ['juno'] },
      { ...work, agents: ['juno', 'nova'], removalProblem: 'To remove it, give its agents another login first.' },
    ];
    await show();
    await screen.findByRole('combobox', { name: 'Login' });
    expect(await screen.findByText('Used by Juno and Nova')).toBeTruthy();
    expect(screen.getByText('Used by Juno')).toBeTruthy();
    const removeWork = screen.getAllByRole('button', { name: 'Remove' })[1] as HTMLButtonElement;
    expect(removeWork.disabled).toBe(true);
    expect(screen.getByText('To remove it, give its agents another login first.')).toBeTruthy();
    // The agents are named once, in "Used by".
    expect(screen.queryByText(/Juno, Nova|Juno and Nova;/)).toBeNull();
  });

  it('shows a login\'s sign-in through the agent whose own folders hold it', async () => {
    logins = [home, { ...work, agents: ['nova'], providers: { claude: { signedIn: false, account: null }, codex: { signedIn: false, account: null } } }];
    await show();
    expect(await screen.findByText('Claude Code: signed in through Nova')).toBeTruthy();
    expect(screen.getByText('Claude Code: name@example.com · Max')).toBeTruthy();
  });

  it('signs in the picked login when it is not the open space\'s', async () => {
    logins = [home, work];
    await show();
    const picker = await screen.findByRole('combobox', { name: 'Login' });
    expect((picker as HTMLSelectElement).value).toBe('home');
    await act(async () => { fireEvent.change(picker, { target: { value: 'work' } }); });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/agents/login?login=work'));
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Claude' })); });
    expect(fetchMock).toHaveBeenCalledWith('/api/providers/claude/sign-in?login=work', expect.objectContaining({ method: 'POST' }));
  });
});

describe('Settings › Models › the login the settings act on', () => {
  it('opens on the CLI and login Settings › Agents asked for, and saves there', async () => {
    logins = [home, work];
    providers = [claude, qwen];
    showModelsInSettings({ provider: 'qwen', login: 'work' });
    await show();
    expect(((await screen.findByRole('combobox', { name: 'Login' })) as HTMLSelectElement).value).toBe('work');
    fireEvent.change(await screen.findByPlaceholderText('https://…'), { target: { value: 'http://127.0.0.1:11434/v1' } });
    fireEvent.change(screen.getByPlaceholderText('model id'), { target: { value: 'qwen3.8:9b' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(fetchMock).toHaveBeenCalledWith('/api/providers/qwen/settings?login=work', expect.objectContaining({ method: 'PATCH' }));
  });

  it('acts on the agent\'s login in a space whose agent has a runtime of its own', async () => {
    logins = [home, work];
    spaces = [{ id: 'main-id', name: 'Main', main: true, shared: false, agent: 'nova', ownRuntime: true, login: null }];
    await loadSpaces();
    await show();
    await waitFor(async () => expect(((await screen.findByRole('combobox', { name: 'Login' })) as HTMLSelectElement).value).toBe('work'));
    // The host's default for the space is the agent's login already: nothing to name.
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('login=home'), expect.anything());
  });
});
