// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SPACE_HEADER } from '@/lib/space-header';
import { getActiveSpaceId } from '@/stores/usePaneStore';
import { getSpaces, loadSpaces } from '@/stores/useSpaceStore';
import { SettingsNavProvider } from '../SettingsNav';
import SpacesTab from './SpacesTab';

// The list opens a space's page; the cockpit stays in the space it is in.

const SPACES = [
  { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', agentName: 'Juno', color: 'coral', problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
  { id: 'other-id', name: 'Other', main: false, shared: false, agent: 'juno', agentName: 'Juno', color: 'violet', problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
  { id: 'nova-id', name: 'Nova home', main: false, shared: false, agent: 'nova', agentName: 'Nova', color: 'slate', problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
];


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

  it('keeps what the host says about a space: its colour, its agent\'s name, why it starts nothing', async () => {
    expect(getSpaces()[0]).toEqual(expect.objectContaining({ color: 'coral', agentName: 'Juno', problem: 'Bind an agent with its own runtime in Settings › Spaces.' }));
    expect(getSpaces()[0]).not.toHaveProperty('login');
    expect(getSpaces()[0]).not.toHaveProperty('ownRuntime');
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

describe('Settings › Spaces › no login', () => {
  it('shows a space\'s agent and no login row or picker, the new-space form included', async () => {
    renderTab();
    await openSpace('Main');
    await screen.findByText('/main-id.db');
    expect(screen.queryByRole('combobox', { name: /Login/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/\blogins?\b/i);
  });

  it('creates a new space without naming a login', async () => {
    renderTab();
    await screen.findByRole('combobox', { name: 'Agent of the new space' });
    expect(screen.queryByRole('combobox', { name: /Login/ })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Client' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(fetchMock).toHaveBeenCalledWith('/api/spaces', expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Client', agent: 'juno' }) }));
  });
});

describe('Settings › Spaces › Agent', () => {
  const posted = () => fetchMock.mock.calls.filter(([url, init]) => String(url) === '/api/spaces' && init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));

  it('creates a space for an existing agent', async () => {
    renderTab();
    const agent = await screen.findByRole('combobox', { name: 'Agent of the new space' }) as HTMLSelectElement;
    await waitFor(() => expect(agent.value).toBe('juno'));
    fireEvent.change(agent, { target: { value: 'nova' } });
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Client' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(posted()).toEqual([{ name: 'Client', agent: 'nova' }]);
  });

  it('creates a space with a new agent, named', async () => {
    renderTab();
    const agent = await screen.findByRole('combobox', { name: 'Agent of the new space' });
    fireEvent.change(agent, { target: { value: 'new' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Name of the new agent' }), { target: { value: 'Vera' } });
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Client' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(posted()).toEqual([{ name: 'Client', newAgent: { name: 'Vera' } }]);
  });

  it('moves a space to another agent after saying what moves along', async () => {
    renderTab();
    await openSpace('Other');
    const agent = await screen.findByRole('combobox', { name: 'Agent' }) as HTMLSelectElement;
    await waitFor(() => expect(agent.value).toBe('juno'));
    fireEvent.change(agent, { target: { value: 'nova' } });
    expect(screen.getByText(/Its chats move along and continue with Nova's persona, subscriptions and tools\./)).toBeTruthy();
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

describe('Settings › Spaces › Runs on', () => {
  const WORK = { id: 'sub-work', cli: 'claude', kind: 'signin', name: 'Lasse Max', label: 'Claude Max', who: 'work@example.com', agents: [], removable: true, removalProblem: null };
  const TOKEN = { id: 'sub-token', cli: 'claude', kind: 'token', name: 'Team token', label: null, who: null, agents: [], removable: true, removalProblem: null };
  const QWEN = { id: 'sub-qwen', cli: 'qwen', kind: 'api', name: 'Qwen at MaaS', label: null, who: null, agents: [], removable: true, removalProblem: null };
  const NONE = { claude: null, codex: null, qwen: null };
  const RUNS = [
    { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', agentName: 'Juno', problem: null, use: { ...NONE, claude: 'sub-work', qwen: 'sub-qwen' }, chrome: { claude: true, codex: false, qwen: false } },
    { id: 'token-id', name: 'Tokens', main: false, shared: false, agent: 'juno', agentName: 'Juno', problem: null, use: { ...NONE, claude: 'sub-token' }, chrome: { claude: false, codex: false, qwen: false } },
    { id: 'bare-id', name: 'Bare', main: false, shared: false, agent: 'juno', agentName: 'Juno', problem: null, use: NONE, chrome: { claude: true, codex: false, qwen: false } },
    { id: 'lost-id', name: 'Lost', main: false, shared: false, agent: null, agentName: null, problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
  ];
  let opened: string[];

  /** The tab inside the Settings window, which opens another section on a link. */
  const renderInSettings = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SettingsNavProvider value={(tab) => opened.push(tab)}><SpacesTab /></SettingsNavProvider>
      </QueryClientProvider>,
    );

  beforeEach(async () => {
    opened = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const space = new Headers(init?.headers).get(SPACE_HEADER) ?? 'none';
      const body = url.startsWith('/api/spaces') ? { spaces: RUNS }
        : url === '/api/agents' ? { handle: 'alex', name: 'Alex', agents: AGENTS }
        : url === '/api/subscriptions' ? { subscriptions: [WORK, TOKEN, QWEN] }
        : url.startsWith('/api/providers/claude/sign-in?agent=juno&subscription=sub-work') ? { signedIn: true }
        : url.startsWith('/api/brain-info') ? brainInfo(space)
        : url.startsWith('/api/brain-backups') ? { backups: [], backup: {} }
        : {};
      return new Response(JSON.stringify(body));
    }));
    await loadSpaces();
  });

  it('says per CLI what a space runs on and whether it is signed in, with no picker, and links to Subscriptions & APIs', async () => {
    renderInSettings();
    await openSpace('Main');
    const runsOn = await screen.findByRole('region', { name: 'Runs on' });
    expect(within(runsOn).getByText(/Pick what this space runs on in/)).toBeTruthy();
    expect(await within(runsOn).findByText('Lasse Max · Signed in')).toBeTruthy();
    expect(within(runsOn).getByText('Qwen at MaaS')).toBeTruthy();
    expect(within(runsOn).getByText('None')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: /subscription/ })).toBeNull();
    expect(within(runsOn).queryByRole('button', { name: /^Sign in/ })).toBeNull();
    fireEvent.click(within(runsOn).getByRole('button', { name: 'Subscriptions & APIs' }));
    expect(opened).toEqual(['subscriptions']);
  });

  it('says None for each CLI a space has no subscription for', async () => {
    renderInSettings();
    await openSpace('Bare');
    const runsOn = await screen.findByRole('region', { name: 'Runs on' });
    expect(await within(runsOn).findAllByText('None')).toHaveLength(3);
  });

  it('says a setup-token runs without Chrome and the claude.ai connectors, as the host says of the space', async () => {
    renderInSettings();
    await openSpace('Tokens');
    expect(await screen.findByText('Team token')).toBeTruthy();
    expect(screen.getByText('Runs without Chrome and without your claude.ai connectors.')).toBeTruthy();
  });

  it('says nothing of Chrome where the host says it works', async () => {
    renderInSettings();
    await openSpace('Main');
    expect(await screen.findByText('Lasse Max · Signed in')).toBeTruthy();
    expect(screen.queryByText('Runs without Chrome and without your claude.ai connectors.')).toBeNull();
  });

  it('shows why a space starts nothing in place of what it runs on', async () => {
    renderInSettings();
    await openSpace('Lost');
    expect(await screen.findByText('Bind an agent with its own runtime in Settings › Spaces.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Subscriptions & APIs' })).toBeNull();
  });
});
