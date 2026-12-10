// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SPACE_HEADER } from '@/lib/space-header';
import { getActiveSpaceId } from '@/stores/usePaneStore';
import { getSpaces, loadSpaces } from '@/stores/useSpaceStore';
import { takeSubscriptionsTarget } from '../../hooks/useAgents';
import { SettingsNavProvider } from '../SettingsNav';
import SpacesTab from './SpacesTab';

// The list opens a space's page; the cockpit stays in the space it is in.

const SPACES = [
  { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', agentName: 'Juno', color: 'coral', problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
  { id: 'other-id', name: 'Other', main: false, shared: false, agent: 'juno', agentName: 'Juno', color: 'violet', problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
  { id: 'nova-id', name: 'Nova home', main: false, shared: false, agent: 'nova', agentName: 'Nova', color: 'slate', problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
];


const AGENT = (id: string, name: string, ownRuntime: boolean, login: string | null) => ({ id, name, brainId: `b-${id}`, spaces: [], ownRuntime, login, chrome: ownRuntime ? true : null, skills: ownRuntime ? 'all' : null, problem: null });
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
  it('lists the spaces with who works in each, "Main space" for the cockpit\'s only, and has no way to switch the space from the list', async () => {
    renderTab();
    expect(await screen.findByText('Juno · Main space')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /^Nova home/ })).getByText('Nova')).toBeTruthy();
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
    // New space, at the right of the tabs, opens the forms under them.
    fireEvent.click(screen.getByRole('button', { name: 'New space' }));
    expect(screen.getByText('Join a shared space')).toBeTruthy();
  });

  it('deletes a further local space only with its name typed; the main space and an agent\'s first space never', async () => {
    renderTab();
    await openSpace('Main');
    await screen.findByText('This is the main space. It cannot be deleted.');
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    cleanup();
    renderTab();
    await openSpace('Nova home');
    await screen.findByText("This is Nova's first space: the agent needs one. Give Nova another space first to delete it.");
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
    fireEvent.click(await screen.findByRole('button', { name: 'New space' }));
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
    fireEvent.click(await screen.findByRole('button', { name: 'New space' }));
    const agent = await screen.findByRole('combobox', { name: 'Agent of the new space' }) as HTMLSelectElement;
    await waitFor(() => expect(agent.value).toBe('juno'));
    fireEvent.change(agent, { target: { value: 'nova' } });
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Client' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(posted()).toEqual([{ name: 'Client', agent: 'nova' }]);
  });

  it('creates a space with a new agent, named', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'New space' }));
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

describe('Settings › Spaces › what a space runs on and may do', () => {
  const WORK = { id: 'sub-work', cli: 'claude', kind: 'signin', name: 'Lasse Max', label: 'Claude Max', who: 'work@example.com', removable: true, removalProblem: null };
  const WAIT = { id: 'sub-wait', cli: 'claude', kind: 'signin', name: 'Qualimero', label: null, who: null, removable: true, removalProblem: null };
  const TOKEN = { id: 'sub-token', cli: 'claude', kind: 'token', name: 'Team token', label: null, who: null, removable: true, removalProblem: null };
  const QWEN = { id: 'sub-qwen', cli: 'qwen', kind: 'api', name: 'Qwen at MaaS', label: null, who: null, removable: true, removalProblem: null };
  const NONE = { claude: null, codex: null, qwen: null };
  const RUN = { start: 'claude', ask: true, chrome: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' } };
  const RUNS = [
    { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', agentName: 'Juno', problem: null, use: { ...NONE, claude: 'sub-work', qwen: 'sub-qwen' }, chrome: { claude: true, codex: false, qwen: false }, run: RUN },
    { id: 'token-id', name: 'Tokens', main: false, shared: false, agent: 'juno', agentName: 'Juno', problem: null, use: { ...NONE, claude: 'sub-token' }, chrome: { claude: false, codex: false, qwen: false }, run: RUN },
    { id: 'bare-id', name: 'Bare', main: false, shared: false, agent: 'juno', agentName: 'Juno', problem: null, use: NONE, chrome: { claude: true, codex: false, qwen: false }, run: { ...RUN, start: 'codex' } },
    { id: 'wait-id', name: 'Waits', main: false, shared: false, agent: 'juno', agentName: 'Juno', problem: null, use: { ...NONE, claude: 'sub-wait' }, chrome: { claude: true, codex: false, qwen: false }, run: RUN },
    { id: 'lost-id', name: 'Lost', main: false, shared: false, agent: null, agentName: null, problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
  ];
  let opened: string[];
  let patched: unknown[];

  /** The tab inside the Settings window, which opens another section on a link. */
  const renderInSettings = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SettingsNavProvider value={(tab) => opened.push(tab)}><SpacesTab /></SettingsNavProvider>
      </QueryClientProvider>,
    );

  beforeEach(async () => {
    opened = [];
    patched = [];
    takeSubscriptionsTarget();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const space = new Headers(init?.headers).get(SPACE_HEADER) ?? 'none';
      if (url.startsWith('/api/spaces/') && init?.method === 'PATCH') {
        patched.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ space: RUNS[0] }));
      }
      const body = url.startsWith('/api/spaces') ? { spaces: RUNS }
        : url === '/api/agents' ? { handle: 'alex', name: 'Alex', agents: AGENTS }
        : url === '/api/subscriptions' ? { subscriptions: [WORK, WAIT, TOKEN, QWEN] }
        : url.startsWith('/api/providers/claude/sign-in?agent=juno&subscription=sub-work') ? { signedIn: true }
        : url.startsWith('/api/providers/claude/sign-in?agent=juno&subscription=sub-wait') ? { signedIn: false }
        : url.startsWith('/api/brain-info') ? brainInfo(space)
        : url.startsWith('/api/brain-backups') ? { backups: [], backup: {} }
        : {};
      return new Response(JSON.stringify(body));
    }));
    await loadSpaces();
  });

  it('says in the list what a space lacks: a missing sign-in in orange, a missing CLI in grey', async () => {
    renderInSettings();
    expect(await screen.findByText('Juno · Main space · no Codex')).toBeTruthy();
    expect(screen.getByText('Juno · no Claude Code, Codex or Qwen Code')).toBeTruthy();
    const waits = await screen.findByText('Claude Code needs a sign-in');
    expect(waits.className).toContain('text-warn-ink');
  });

  it('says per CLI what a space runs on, and opens that subscription or its group in Subscriptions & APIs', async () => {
    renderInSettings();
    await openSpace('Main');
    const runsOn = await screen.findByRole('region', { name: 'Runs on' });
    expect(within(runsOn).getByText(/One subscription per CLI, chosen in Subscriptions & APIs\. Chats stay when it changes\./)).toBeTruthy();
    expect(await within(runsOn).findByText('Lasse Max · signed in')).toBeTruthy();
    expect(within(runsOn).getByText('Qwen at MaaS · API')).toBeTruthy();
    expect(within(runsOn).getByText("No Codex subscription. Main can't run Codex sessions.")).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: /subscription/ })).toBeNull();
    fireEvent.click(within(runsOn).getByRole('button', { name: 'Change Claude Code subscription of Main' }));
    expect(opened).toEqual(['subscriptions']);
    expect(takeSubscriptionsTarget()).toEqual({ cli: 'claude', subscription: 'sub-work' });
    fireEvent.click(within(runsOn).getByRole('button', { name: 'Pick a Codex subscription for Main' }));
    expect(takeSubscriptionsTarget()).toEqual({ cli: 'codex' });
  });

  it('sends a sign-in to the subscription\'s row, and says a setup-token runs without Chrome and the connectors', async () => {
    renderInSettings();
    await openSpace('Waits');
    const runsOn = await screen.findByRole('region', { name: 'Runs on' });
    expect(await within(runsOn).findByText('Qualimero · not signed in')).toBeTruthy();
    fireEvent.click(within(runsOn).getByRole('button', { name: 'Sign in to Qualimero' }));
    expect(opened).toEqual(['subscriptions']);
    expect(takeSubscriptionsTarget()).toEqual({ cli: 'claude', subscription: 'sub-wait' });
    cleanup();
    renderInSettings();
    await openSpace('Tokens');
    expect(await screen.findByText('Team token · setup-token, without Chrome and claude.ai connectors')).toBeTruthy();
  });

  it('warns when the CLI its sessions start with has nothing to run on', async () => {
    renderInSettings();
    await openSpace('Bare');
    expect(await screen.findByText('Bare starts with Codex: nothing can start here.')).toBeTruthy();
  });

  it('changes what its sessions start with and may do, a part at a time', async () => {
    renderInSettings();
    await openSpace('Main');
    const permissions = await screen.findByRole('region', { name: 'Permissions' });
    expect(within(permissions).getByText(/On \(recommended\): sessions do what is judged safe and ask before risky actions\. Sessions started by another session always ask\./)).toBeTruthy();
    await act(async () => { fireEvent.click(within(permissions).getByRole('switch', { name: 'Ask before risky actions in Main' })); });
    await act(async () => { fireEvent.click(within(permissions).getByRole('switch', { name: 'Chrome in Main' })); });
    await act(async () => { fireEvent.click(within(permissions).getByRole('switch', { name: 'Network in the Codex sandbox in Main' })); });
    await act(async () => { fireEvent.change(within(permissions).getByRole('combobox', { name: 'Codex reasoning effort in Main' }), { target: { value: 'high' } }); });
    const runsOn = screen.getByRole('region', { name: 'Runs on' });
    await act(async () => { fireEvent.click(within(within(runsOn).getByRole('radiogroup', { name: 'Starts with in Main' })).getByRole('radio', { name: 'Qwen Code' })); });
    expect(patched).toEqual([{ run: { ask: false } }, { run: { chrome: false } }, { run: { codex: { sandboxNetwork: true } } }, { run: { codex: { reasoningEffort: 'high' } } }, { run: { start: 'qwen' } }]);
  });

  it('links to its plugins in EML Plugins', async () => {
    renderInSettings();
    await openSpace('Main');
    const tools = await screen.findByRole('region', { name: 'Tools' });
    fireEvent.click(within(tools).getByRole('button', { name: 'Manage in EML Plugins' }));
    expect(opened).toEqual(['plugins']);
  });

  it('shows why a space starts nothing in place of what it runs on', async () => {
    renderInSettings();
    await openSpace('Lost');
    expect(await screen.findByText('Bind an agent with its own runtime in Settings › Spaces.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Permissions' })).toBeNull();
  });
});
