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

// One tab per space, local and shared alike; the picked one opens under the tabs. The cockpit stays in the space it is in.

const SPACES = [
  { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', agentName: 'Juno', color: 'coral', problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
  { id: 'team-id', name: 'Team', main: false, shared: true, agent: 'juno', agentName: 'Juno', color: 'blue', problem: 'Bind an agent with its own runtime in Settings › Spaces.' },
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
    const body = url.startsWith('/api/spaces') ? (init?.method === 'POST' ? { space: SPACES[2] } : init?.method === 'PATCH' ? { space: SPACES[0] } : { spaces: SPACES })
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

/** Opens a space's tab. */
const openSpace = async (name: string) => {
  fireEvent.click(await screen.findByRole('tab', { name: new RegExp(`^${name}`) }));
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
  it('shows one tab per space, local and shared alike, a shared one marked, opened on the active space', async () => {
    renderTab();
    const tabs = await screen.findByRole('tablist', { name: 'Spaces' });
    expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Main', 'Team', 'Other', 'Nova home']);
    expect(within(within(tabs).getByRole('tab', { name: /^Team/ })).getByRole('img', { name: 'Shared' })).toBeTruthy();
    expect(within(tabs).getByRole('tab', { name: /^Main/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('tab', { name: 'Local' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to Spaces' })).toBeNull();
    expect(await screen.findByText('/main-id.db')).toBeTruthy();
  });

  it('opens a picked space under the tabs and leaves the open one alone', async () => {
    const open = getActiveSpaceId();
    renderTab();
    await openSpace('Other');
    await screen.findByText('/other-id.db');
    expect(screen.getByText('Backups')).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Colour of Other' })).toBeTruthy();
    expect(screen.getByText('Local · Juno works here')).toBeTruthy();
    expect(getActiveSpaceId()).toBe(open);
  });

  it('opens New space under the tabs with a choice: Local, Shared or Join with an invite', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'New space' }));
    const choice = screen.getByRole('radiogroup', { name: 'Kind of new space' });
    expect(within(choice).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Local', 'Shared', 'Join with an invite']);
    expect(screen.getByRole('combobox', { name: 'Agent of the new space' })).toBeTruthy();
    fireEvent.click(within(choice).getByRole('radio', { name: 'Shared' }));
    expect(screen.getByText('New shared space')).toBeTruthy();
    fireEvent.click(within(choice).getByRole('radio', { name: 'Join with an invite' }));
    expect(screen.getByText('Join a shared space')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('radiogroup', { name: 'Kind of new space' })).toBeNull();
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

  it('selects the new space\'s tab after it is made, and closes the form', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'New space' }));
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Client' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(screen.queryByRole('radiogroup', { name: 'Kind of new space' })).toBeNull();
    // The host answers with the space it made (here Other): its tab is the picked one.
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Other/ }).getAttribute('aria-selected')).toBe('true'));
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
    { id: 'crew-id', name: 'Crew', main: false, shared: true, agent: 'juno', agentName: 'Juno', problem: null, use: { ...NONE, claude: 'sub-wait', codex: 'sub-wait', qwen: 'sub-qwen' }, chrome: { claude: true, codex: false, qwen: false }, run: RUN },
  ];
  let opened: string[];
  let patched: unknown[];
  /** What the host says about Qualimero's sign-in: null when Claude Code could not say. */
  let waitSignedIn: boolean | null;

  /** The tab inside the Settings window, which opens another section on a link. */
  const renderInSettings = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SettingsNavProvider value={{ open: (tab) => { opened.push(tab); }, place: null, back: null, here: () => {} }}><SpacesTab /></SettingsNavProvider>
      </QueryClientProvider>,
    );

  beforeEach(async () => {
    opened = [];
    patched = [];
    waitSignedIn = false;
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
        : url.startsWith('/api/providers/claude/sign-in?subscription=sub-work') ? { signedIn: true }
        : url.startsWith('/api/providers/claude/sign-in?subscription=sub-wait') ? { signedIn: waitSignedIn }
        : url.startsWith('/api/brain-info') ? brainInfo(space)
        : url.startsWith('/api/brain-backups') ? { backups: [], backup: {} }
        : {};
      return new Response(JSON.stringify(body));
    }));
    await loadSpaces();
  });

  it('says on top of Runs on only what stops a space, shared ones too, and marks its tab with the one most important mark', async () => {
    renderInSettings();
    const runsOn = await screen.findByRole('region', { name: 'Runs on' });
    expect(await within(runsOn).findByText('No Codex')).toBeTruthy();
    // Who works in it and that it is the main space are said once, above.
    expect(within(runsOn).queryByText(/Juno|Main space/)).toBeNull();
    const waits = await screen.findByRole('tab', { name: /^Waits/ });
    expect(await within(waits).findByRole('img', { name: 'Claude Code needs a sign-in' })).toBeTruthy();
    expect(within(screen.getByRole('tab', { name: /^Bare/ })).queryByRole('img')).toBeNull();
    // A shared space that can't start: the warning only, not the Shared mark beside it.
    const crew = screen.getByRole('tab', { name: /^Crew/ });
    expect((await within(crew).findAllByRole('img')).map((img) => img.getAttribute('aria-label'))).toEqual(['Claude Code needs a sign-in']);
    await openSpace('Crew');
    const line = await within(screen.getByRole('region', { name: 'Runs on' })).findByText('Claude Code needs a sign-in');
    expect(line.className).toContain('text-warn-ink');
    await openSpace('Bare');
    expect(await within(screen.getByRole('region', { name: 'Runs on' })).findByText('No Claude Code, Codex or Qwen Code')).toBeTruthy();
    // A space that lacks nothing says nothing there.
    await openSpace('Tokens');
    expect(await within(screen.getByRole('region', { name: 'Runs on' })).findByText('No Codex or Qwen Code')).toBeTruthy();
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

  it('marks nothing and asks for no sign-in where Claude Code could not say whether it is signed in', async () => {
    waitSignedIn = null;
    renderInSettings();
    await openSpace('Waits');
    const runsOn = await screen.findByRole('region', { name: 'Runs on' });
    expect(await within(runsOn).findByText('Qualimero · could not check sign-in')).toBeTruthy();
    expect(within(runsOn).queryByText(/not signed in|needs a sign-in/)).toBeNull();
    expect(within(runsOn).queryByRole('button', { name: 'Sign in to Qualimero' })).toBeNull();
    expect(within(screen.getByRole('tab', { name: /^Waits/ })).queryByRole('img')).toBeNull();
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
