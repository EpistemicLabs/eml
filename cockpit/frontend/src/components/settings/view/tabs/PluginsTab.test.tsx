// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Catalogue, CatalogueEntry, EntryScope, Origin, SpaceEntryState } from '@/lib/plugin-catalogue';
import { loadSpaces } from '@/stores/useSpaceStore';
import type { SettingsMainTab } from '../../types/types';
import { SettingsNavProvider, type SettingsPlace } from '../SettingsNav';
import { SettingsSubPageProvider, type SettingsSubPage } from '../SettingsSubPage';
import PluginsTab from './PluginsTab';
import { splitCommand } from './AddCustomMcp';

// Settings › Plugins: the plugins per space, a plugin's own page, and adding a
// custom MCP server whose secret values go into a sign-in, never the plugin.

const SPACES = [
  { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', agentName: 'Juno' },
  { id: 'other-id', name: 'Other', main: false, shared: false, agent: 'juno', agentName: 'Juno' },
];

const plugin = (over: Record<string, unknown>) => ({
  description: '', tier: 'official', parts: ['pane'], pane: null, channel: null, mcp: null, auth: null, enabled: false, spaces: {}, partsOff: [], ...over,
});

const PLUGINS = [
  plugin({ id: 'note', name: 'Note', pane: 'note', enabled: true, spaces: { 'main-id': null } }),
  plugin({ id: 'stripe', name: 'stripe', tier: 'custom', parts: ['mcp'], mcp: { transport: 'stdio', target: 'npx', settings: [] }, imported: true }),
  plugin({ id: 'qonto', name: 'Qonto', tier: 'custom', parts: ['mcp'], mcp: { transport: 'http', target: 'https://mcp.qonto.example/mcp', settings: [] }, auth: { kind: 'mcp-oauth', scopes: [] }, spaces: { 'main-id': ['qonto-a'] } }),
  plugin({ id: 'pay', name: 'Pay', tier: 'custom', parts: ['mcp'], mcp: { transport: 'http', target: 'https://mcp.pay.example', settings: [] }, auth: { kind: 'mcp-oauth', scopes: [] }, spaces: { 'main-id': [] } }),
  plugin({ id: 'gmail', name: 'Gmail', parts: ['mcp', 'channel'], channel: 'gmail', mcp: { transport: 'stdio', target: 'node', settings: [{ name: 'GMAIL_ADDRESS', secret: true }] }, auth: { kind: 'google-oauth', scopes: [] }, spaces: { 'main-id': ['work'] } }),
];

const on: SpaceEntryState = { on: true, state: 'on' };
const off: SpaceEntryState = { on: false, state: 'off' };
const entry = (id: string, name: string, origin: Origin, spaces: Record<string, SpaceEntryState>, over: Partial<CatalogueEntry> = {}): CatalogueEntry => ({
  id, name, origin, parts: ['mcp'], scope: { kind: 'space' }, locked: false, imported: false, addedBy: null, removable: false, version: null, installedAt: null, target: '', spaces, ...over,
});
const PROJECT: EntryScope = { kind: 'project', projectId: 'voice', projectName: 'Voice', file: '.mcp.json', sameNameIn: {} };

/** What GET /api/v1/plugins/catalogue says: Main on a signed-in account, Other on a setup token. */
const catalogueBody = (): Catalogue => ({
  spaces: [
    { id: 'main-id', claude: { kind: 'account', signedIn: true, label: 'Max plan' }, checkedAt: new Date(Date.now() - 120_000).toISOString(), checking: false },
    { id: 'other-id', claude: { kind: 'token' }, checkedAt: new Date(Date.now() - 120_000).toISOString(), checking: false },
  ],
  entries: [
    entry('plugin:brain', 'Brain', 'official', { 'main-id': on, 'other-id': on }, { locked: true }),
    entry('plugin:note', 'Note', 'official', { 'main-id': on, 'other-id': off }, { parts: ['pane'] }),
    entry('plugin:gmail', 'Gmail', 'official', { 'main-id': on, 'other-id': off }, { parts: ['mcp', 'channel'] }),
    entry('plugin:qonto', 'Qonto', 'custom', { 'main-id': { on: true, state: 'needs-sign-in' }, 'other-id': off }),
    entry('plugin:pay', 'Pay', 'custom', { 'main-id': on, 'other-id': off }),
    entry('plugin:stripe', 'stripe', 'custom', { 'main-id': off, 'other-id': off }, { imported: true, removable: true }),
    entry('plugin:notion', 'Notion', 'official', { 'main-id': off, 'other-id': off }),
    entry('outside:claude.ai Slack', 'claude.ai Slack', 'connector', { 'main-id': on, 'other-id': { on: true, state: 'not-on-token' } }),
    entry('outside:claude.ai Drive', 'claude.ai Drive', 'connector', { 'main-id': { on: true, state: 'missing-in-account' }, 'other-id': { on: false, state: 'not-on-token' } }),
    entry('outside:plugin:pay:pay', 'plugin:pay:pay', 'claude-plugin', { 'main-id': { on: true, state: 'needs-sign-in' }, 'other-id': { on: false, state: 'not-on-token' } }, { version: '1.5.0', installedAt: '2026-10-24T09:00:00.000Z' }),
    entry('outside:lookup', 'lookup', 'claude-server', { 'main-id': off, 'other-id': off }),
    entry('outside:plugin:tools:docs', 'plugin:tools:docs', 'claude-plugin', { 'main-id': { on: true, state: 'plugin-off', claudePlugin: 'tools@market' }, 'other-id': { on: false, state: 'not-on-token' } }),
    entry('project:voice:firebase', 'firebase', 'project', { 'main-id': on, 'other-id': null }, { scope: PROJECT }),
  ],
  importNotice: { count: 1 },
  repairNotice,
});

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
/** What the catalogue says the connector repair switched on, until the user has seen it. */
let repairNotice: Catalogue['repairNotice'] = null;
/** The catalogue as a test bends it before it renders. */
let catalogue: Catalogue;

beforeEach(async () => {
  calls = [];
  comesBack = [];
  repairNotice = null;
  catalogue = catalogueBody();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === '/api/v1/plugins/catalogue/check') return new Response(JSON.stringify({ checking: true }), { status: 202 });
    if (url === '/api/v1/plugins/catalogue' && method === 'PATCH') {
      const sent = calls[calls.length - 1].body as { entry: string };
      if (sent.entry === 'outside:lookup') {
        return new Response(JSON.stringify({ error: { code: 'SERVER_UNKNOWN', message: "Claude Code reports no address for lookup in this space's Claude folder." } }), { status: 422 });
      }
      return new Response(JSON.stringify(catalogue), { status: 200 });
    }
    const body = url.startsWith('/api/spaces') ? { spaces: SPACES }
      : url === '/api/v1/plugins/catalogue' ? catalogue
      : url === '/api/plugins/connections' && method === 'GET' ? { connections: [{ id: 'work', plugin: 'gmail', label: 'Work mailbox', secrets: ['address'], slug: null, address: 'me@work.example' }, { id: 'invoice', plugin: 'gmail', label: 'Invoices', secrets: ['address'], slug: 'invoice', address: 'invoice@work.example' }, { id: 'qonto-a', plugin: 'qonto', label: 'Company A', secrets: ['accessToken'], slug: null, address: null, oauth: true, signInNeeded: true }, { id: 'pay-1', plugin: 'pay', label: 'Company P', secrets: [], slug: null, address: null, oauth: true, relayed: true, health: 'ok', expiresAt: '2030-01-01T00:00:00.000Z', spaces: [] }] }
      : url === '/api/plugins/oauth/sign-in' ? { url: 'https://mcp.qonto.example/authorize?state=s', paste: true }
      : url === '/api/plugins/oauth/finish' ? { connection: { id: 'qonto-a', label: 'Company A' } }
      : url === '/api/plugins/google/client' ? { configured: method === 'PUT', fromSignIns: [{ id: 'work', label: 'Work mailbox' }] }
      : url === '/api/plugins/connections' ? { connection: { id: 'lookup-1', plugin: 'lookup', label: 'Settings', secrets: ['API_KEY'] } }
      : url.startsWith('/api/plugins/custom') ? { plugin: {} }
      : url.startsWith('/api/plugins') ? { plugins: PLUGINS }
      : {};
    return new Response(JSON.stringify(body), { status: url.startsWith('/api/plugins/custom') && method === 'POST' ? 201 : 200 });
  }));
  await loadSpaces();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderTab = () => render(<QueryClientProvider client={new QueryClient()}><PluginsTab /></QueryClientProvider>);
/** The tab inside the window, which opens another section (at a page inside it) for a link. */
const renderInWindow = (opened: Array<[SettingsMainTab, string | undefined]>, at: SettingsPlace | null = null, here: (place: SettingsPlace) => void = () => {}) => render(
  <QueryClientProvider client={new QueryClient()}>
    <SettingsNavProvider value={{ open: (tab, place, options) => { opened.push([tab, place?.item]); comesBack.push(options?.back === true); }, place: at, back: null, here }}><PluginsTab /></SettingsNavProvider>
  </QueryClientProvider>,
);
/** Whether each section a link opened was asked to offer the way back here. */
let comesBack: boolean[] = [];
const patches = () => calls.filter((c) => c.url === '/api/v1/plugins/catalogue' && c.method === 'PATCH');

describe('Settings › Plugins', () => {
  it('locks a Claude Code plugin\'s server where its plugin is off, with the way to switch the plugin in Skills', async () => {
    const opened: Array<[SettingsMainTab, string | undefined]> = [];
    renderInWindow(opened);
    await screen.findByRole('button', { name: /^Gmail/ });
    expect(screen.getByRole('heading', { name: 'On in Main' }).closest('section')?.textContent).not.toContain('plugin:tools:docs');
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    const row = screen.getByRole('button', { name: /^plugin:tools:docs/ }).parentElement as HTMLElement;
    expect(row.textContent).toContain('Plugin off');
    expect(within(row).queryByRole('switch')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Switch it in Skills: tools@market' }));
    expect(opened).toEqual([['skills', 'ccplugin:tools@market']]);
  });

  it('says Off in Claude Code for a server whose plugin the Claude folder leaves off, without offering a switch', async () => {
    catalogue.entries = catalogue.entries.map((one) => (one.id === 'outside:plugin:tools:docs' ? { ...one, spaces: { ...one.spaces, 'main-id': { on: true, state: 'off-in-claude-code', claudePlugin: 'tools@market' } } } : one));
    const opened: Array<[SettingsMainTab, string | undefined]> = [];
    renderInWindow(opened);
    await screen.findByRole('button', { name: /^Gmail/ });
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    const row = screen.getByRole('button', { name: /^plugin:tools:docs/ }).parentElement as HTMLElement;
    expect(row.textContent).toContain('Off in Claude Code');
    expect(row.textContent).not.toContain('Plugin off');
    expect(within(row).queryByRole('switch')).toBeNull();
    expect(within(row).queryByRole('button', { name: /^Switch/ })).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'See it in Skills: tools@market' }));
    expect(opened).toEqual([['skills', 'ccplugin:tools@market']]);
  });

  it('asks Skills to offer the way back, and tells the window the view, space and entry page it is at', async () => {
    const places: SettingsPlace[] = [];
    const opened: Array<[SettingsMainTab, string | undefined]> = [];
    renderInWindow(opened, null, (place) => places.push(place));
    await screen.findByRole('button', { name: /^Gmail/ });
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    fireEvent.click(screen.getByRole('button', { name: /^plugin:tools:docs/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Switch it in Skills: tools@market in Main' }));
    expect(opened).toEqual([['skills', 'ccplugin:tools@market']]);
    expect(comesBack).toEqual([true]);
    await waitFor(() => expect(places.at(-1)).toEqual({ view: 'plugins', space: 'main-id', item: 'outside:plugin:tools:docs' }));
  });

  it('opens at the view, space and entry page the window says it was at', async () => {
    let page: SettingsSubPage | null = null;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SettingsNavProvider value={{ open: () => {}, place: { view: 'spaces', space: 'other-id', item: 'outside:plugin:tools:docs' }, back: null, here: () => {} }}>
          <SettingsSubPageProvider value={(shown) => { page = shown; }}><PluginsTab /></SettingsSubPageProvider>
        </SettingsNavProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('heading', { name: 'Where it comes from' })).toBeTruthy();
    await waitFor(() => expect(page?.title).toBe('plugin:tools:docs'));
    act(() => { page?.onBack(); });
    expect((await screen.findByRole('tab', { name: 'Spaces' })).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Plugins' }));
    expect(await screen.findByRole('heading', { name: /in Other/ })).toBeTruthy();
  });

  it('says Plugin off without a link where no window can open Skills', async () => {
    renderTab();
    await screen.findByRole('button', { name: /^Gmail/ });
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    const row = screen.getByRole('button', { name: /^plugin:tools:docs/ }).parentElement as HTMLElement;
    expect(row.textContent).toContain('Plugin off');
    expect(within(row).queryByRole('button', { name: /in Skills/ })).toBeNull();
  });

  it('marks the cell of a Claude Code plugin\'s server Off in the Spaces view, its reason in full as its title and for a reader, without a link', async () => {
    renderInWindow([]);
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
    const table = await screen.findByRole('table');
    const row = within(table).getAllByRole('row').find((r) => /^plugin:tools:docs/.test(within(r).queryByRole('rowheader')?.textContent ?? '')) as HTMLElement;
    const cell = within(row).getAllByRole('cell')[0];
    const mark = within(cell).getByText('Off');
    expect(mark.getAttribute('aria-hidden')).toBe('true');
    const reason = 'Plugin off: its Claude Code plugin is switched off in this space, in Skills';
    expect(within(cell).getByTitle(reason)).toBeTruthy();
    expect(within(cell).getByText(reason).className).toContain('sr-only');
    expect(within(row).queryByRole('switch')).toBeNull();
    expect(within(row).queryByRole('button', { name: /in Skills/ })).toBeNull();
  });

  it('lists each plugin with its tier and parts, and opens its page with sign-ins and spaces', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /Gmail/ }));
    expect(await screen.findByText('Sign-ins')).toBeTruthy();
    expect(screen.getAllByText('Work mailbox').length).toBeGreaterThan(0);
    expect(screen.getByText(/its tools: gmail-invoice/)).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Gmail in Other' }).getAttribute('aria-checked')).toBe('false');
  });

  it('shows an OAuth sign-in that ran out, and opens the server\'s sign-in page for it and for another account', async () => {
    const tab = { location: { href: '' }, close: vi.fn() };
    vi.stubGlobal('open', vi.fn(() => tab));
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /Qonto/ }));
    expect(await screen.findByText(/refused to renew this sign-in/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/plugins/oauth/sign-in')?.body).toEqual({ plugin: 'qonto', connection: 'qonto-a' }));
    await waitFor(() => expect(tab.location.href).toBe('https://mcp.qonto.example/authorize?state=s'));
    // Opened through remote access: the address the tab ended on is pasted back.
    const pasteField = await screen.findByPlaceholderText(/^http:\/\/127\.0\.0\.1:4317/);
    fireEvent.change(pasteField, { target: { value: 'http://127.0.0.1:4317/api/plugins/oauth/callback?code=c&state=s' } });
    fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/plugins/oauth/finish')?.body).toEqual({ redirect: 'http://127.0.0.1:4317/api/plugins/oauth/callback?code=c&state=s' }));
    fireEvent.change(screen.getByPlaceholderText('Company B'), { target: { value: 'Company B' } });
    fireEvent.change(screen.getByPlaceholderText('invoice'), { target: { value: 'b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/plugins/oauth/sign-in').at(-1)?.body).toEqual({ plugin: 'qonto', label: 'Company B', slug: 'b' }));
  });

  it('says when a sign-in is used in no space, and puts it to work there in one click', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /^Pay/ }));
    expect(await screen.findByText(/no space uses it/)).toBeTruthy();
    expect(screen.getByText('not used here')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use Company P' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ id: 'pay', space: 'main-id', enabled: true, connections: ['pay-1'] }));
  });

  it('groups a space\'s plugins: what needs the user, what is on, Off folded with its count, projects open', async () => {
    renderTab();
    const needs = await screen.findByRole('heading', { name: /Needs you/ });
    expect(within(needs).getByRole('img', { name: '3 need you' })).toBeTruthy();
    const group = (heading: HTMLElement) => heading.closest('section') as HTMLElement;
    expect(within(group(needs)).getByRole('button', { name: /Qonto/ })).toBeTruthy();
    expect(within(group(needs)).getByRole('button', { name: /claude\.ai Drive/ })).toBeTruthy();
    const onGroup = group(screen.getByRole('heading', { name: 'On in Main' }));
    expect(within(onGroup).getAllByRole('button').map((b) => b.textContent)).toEqual([
      expect.stringMatching(/^Brain/), expect.stringMatching(/^Note/), expect.stringMatching(/^Gmail/), expect.stringMatching(/^Pay/), expect.stringMatching(/^claude\.ai Slack/),
    ]);
    const fold = screen.getByRole('button', { name: /^Off/ });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(fold.parentElement?.textContent).toContain('4 available');
    expect(screen.queryByRole('button', { name: /Notion/ })).toBeNull();
    fireEvent.click(fold);
    expect(screen.getByRole('button', { name: /Notion/ })).toBeTruthy();
    const found = screen.getByRole('heading', { name: /Found in projects/ });
    expect(found.textContent).toContain('each loads only in its own project');
    expect(within(group(found)).getByRole('button', { name: /firebase/ }).textContent).toContain('Only in Voice');
  });

  it('says what each entry is in one line: origin, parts, and why it cannot work yet', async () => {
    renderTab();
    expect(await screen.findByRole('button', { name: /^Note/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Note/ }).textContent).toBe('NoteOfficial · pane');
    expect(screen.getByRole('button', { name: /Qonto/ }).textContent).toContain('Custom MCP · tools · Needs sign-in');
    expect(screen.getByRole('button', { name: /claude\.ai Drive/ }).textContent).toContain('claude.ai connector · tools · Missing in this account');
    expect(screen.getByRole('button', { name: /plugin:pay:pay/ }).textContent).toContain('Claude Code plugin · tools · Needs sign-in');
    expect(screen.getAllByRole('img', { name: 'Needs sign-in' })).toHaveLength(2);
    expect(screen.getByRole('img', { name: 'Missing in this account' })).toBeTruthy();
  });

  it('shows the brain as always on, without a switch', async () => {
    renderTab();
    const brain = (await screen.findByRole('button', { name: /^Brain/ })).closest('div') as HTMLElement;
    expect(within(brain).getByText('Always on')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: /Brain/ })).toBeNull();
  });

  it('opens the entry\'s page when its row is clicked, and switches it without opening when its switch is', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('switch', { name: 'Note in Main' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'main-id', entry: 'plugin:note', enabled: false }));
    expect(screen.queryByText('Sign-ins')).toBeNull();
    expect(screen.getByRole('button', { name: /Gmail/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Gmail/ }));
    expect(await screen.findByText('Sign-ins')).toBeTruthy();
  });

  it('says in words why a switch could not be turned on', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /^Off/ }));
    fireEvent.click(await screen.findByRole('switch', { name: 'lookup in Main' }));
    expect(await screen.findByText("Claude Code reports no address for lookup in this space's Claude folder.")).toBeTruthy();
  });

  it('points a space whose Claude Code is signed out to Settings › Subscriptions & APIs, and counts it as needing the user', async () => {
    catalogue.spaces[0].claude = { kind: 'account', signedIn: false, label: null };
    for (const e of catalogue.entries) if (e.origin === 'connector' || e.origin === 'claude-plugin') e.spaces['main-id'] = { on: e.spaces['main-id']?.on ?? false, state: 'claude-signed-out' as const };
    renderTab();
    const needs = await screen.findByRole('heading', { name: /Needs you/ });
    expect(within(needs).getByRole('img', { name: '2 need you' })).toBeTruthy();
    const line = screen.getByText(/Claude Code is signed out for Main/);
    expect(line.closest('section')?.textContent).toContain('Sign in under Settings › Subscriptions & APIs.');
    expect(line.closest('section')?.textContent).not.toContain('Settings › Spaces');
    const slack = screen.getByRole('button', { name: /claude\.ai Slack/ });
    expect(slack.textContent).toContain('Does not load here');
    expect(screen.getByRole('switch', { name: 'claude.ai Slack in Main' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('button', { name: /claude\.ai Docs/ })).toBeNull();
  });

  it('says a space on a setup token has no connectors and Claude Code plugins, and what still works', async () => {
    renderTab();
    fireEvent.change(await screen.findByRole('combobox', { name: 'Space' }), { target: { value: 'other-id' } });
    expect(await screen.findByText('Not available on a setup token')).toBeTruthy();
    expect(screen.getByText(/Servers added with claude mcp add still do/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /claude\.ai Slack/ }).textContent).toContain('Does not load here');
    fireEvent.click(screen.getByRole('switch', { name: 'claude.ai Slack in Other' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'other-id', entry: 'outside:claude.ai Slack', enabled: false }));
    expect(screen.queryByRole('button', { name: /claude\.ai Drive/ })).toBeNull();
  });

  it('says how old the check is, asks again on "Check again", and says while Claude Code is being asked', async () => {
    const { unmount } = renderTab();
    expect(await screen.findByText(/Checked 2m ago/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/v1/plugins/catalogue/check')?.body).toEqual({ space: 'main-id' }));
    unmount();
    catalogue.spaces[0].checking = true;
    catalogue.spaces[0].checkedAt = null;
    renderTab();
    expect(await screen.findByText(/Asking Claude Code/)).toBeTruthy();
  });

  it('has Skills read its catalogue again once Check again settles, as the Claude Code plugins were read again too', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    client.setQueryData(['skills-catalogue'], { spaces: [], entries: [], checkedAt: new Date().toISOString(), checking: false });
    render(<QueryClientProvider client={client}><PluginsTab /></QueryClientProvider>);
    expect(await screen.findByText(/Checked 2m ago/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(client.getQueryState(['skills-catalogue'])?.isInvalidated).toBe(true));
  });

  it('says Claude Code could not be asked when no check has ever answered', async () => {
    catalogue.spaces[0].checkedAt = null;
    renderTab();
    expect(await screen.findByText(/Claude Code could not be asked/)).toBeTruthy();
  });

  it('shows every plugin by space in a table: "–" where a space cannot load what is off, a note where it cannot load what is on, the brain as always on', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
    const table = await screen.findByRole('table');
    const row = (name: RegExp) => within(table).getAllByRole('row').find((r) => name.test(r.querySelector('th')?.textContent ?? '')) as HTMLElement;
    expect(within(row(/^Brain/)).getAllByText('Always on')).toHaveLength(2);
    expect(within(row(/^claude\.ai Drive/)).getByText('–')).toBeTruthy();
    expect(within(row(/^claude\.ai Slack/)).getByText('Does not load here')).toBeTruthy();
    expect(within(row(/^claude\.ai Slack/)).getByRole('switch', { name: 'claude.ai Slack in Other' }).getAttribute('aria-checked')).toBe('true');
    expect(within(row(/^claude\.ai Slack/)).getByRole('switch', { name: 'claude.ai Slack in Main' }).getAttribute('aria-checked')).toBe('true');
    expect(within(row(/^claude\.ai Drive/)).getByRole('img', { name: 'Missing in this account' })).toBeTruthy();
    expect(within(table).queryByText(/firebase/)).toBeNull();
    fireEvent.click(within(row(/^Note/)).getByRole('switch', { name: 'Note in Other' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'other-id', entry: 'plugin:note', enabled: true }));
  });

  it('tells of the imported servers until done, and shows only those', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Review imported' }));
    expect(await screen.findByText(/Showing the imported custom MCP plugins \(1\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /stripe/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Gmail/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(await screen.findByRole('button', { name: /Gmail/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/plugins/import-notice' && c.method === 'DELETE')).toBe(true));
  });

  it('tells which servers the connector repair switched on per space, until done', async () => {
    repairNotice = { spaces: [{ id: 'other-id', servers: ['claude.ai Slack', 'claude.ai Drive'] }] };
    catalogue = catalogueBody();
    renderTab();
    const band = await screen.findByText(/switched on again/);
    const notice = band.closest('[role="status"]') as HTMLElement;
    expect(notice.textContent).toContain('Other: claude.ai Slack, claude.ai Drive');
    fireEvent.click(within(notice).getByRole('button', { name: 'Review in Spaces' }));
    expect(await screen.findByRole('table')).toBeTruthy();
    fireEvent.click(within(notice).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/plugins/repair-notice' && c.method === 'DELETE')).toBe(true));
  });

  it('opens Add plugin from the list, adds a plugin on in the space and opens its page', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Add plugin' }));
    fireEvent.click(screen.getByRole('radio', { name: 'From the list' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add Notion' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'main-id', entry: 'plugin:notion', enabled: true }));
    expect(await screen.findByRole('heading', { name: 'Where it comes from' })).toBeTruthy();
  });

  it('offers a server of your own under Add plugin, in the space the list showed', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Add plugin' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Your own server' }));
    expect(screen.getByPlaceholderText('e.g. Pipedrive')).toBeTruthy();
    expect(patches()).toHaveLength(0);
  });

  it('lets a space use several Google accounts at once, each toggled on its own', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /Gmail/ }));
    const invoice = await screen.findByRole('button', { name: 'Gmail Invoices in Main' });
    expect(invoice.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(invoice);
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ id: 'gmail', space: 'main-id', enabled: true, connections: ['work', 'invoice'] }));
  });

  it('asks for the own Google OAuth client before the first Google sign-in', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /Gmail/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add another Google account' }));
    expect(await screen.findByRole('textbox', { name: 'OAuth client JSON' })).toBeTruthy();
  });

  it('offers the OAuth client of an earlier sign-in instead of asking for the JSON', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /Gmail/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add another Google account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Work mailbox' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/plugins/google/client' && c.method === 'PUT')?.body).toEqual({ fromConnection: 'work' }));
  });

  it('links a WhatsApp number on its page: each number\'s link, a way to link it, and adding another number', async () => {
    const before = vi.mocked(fetch).getMockImplementation();
    const whatsapp = plugin({ id: 'whatsapp', name: 'WhatsApp', parts: ['mcp', 'channel'], channel: 'whatsapp', mcp: { transport: 'stdio', target: 'whatsapp-mcp.cjs', settings: [] }, auth: { kind: 'device-link', scopes: [] }, spaces: { 'main-id': [] } });
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/plugins/connections' && (init?.method ?? 'GET') === 'GET') {
        return new Response(JSON.stringify({ connections: [{ id: 'whatsapp-1', plugin: 'whatsapp', label: 'Shop phone', secrets: [], slug: null, address: null, spaces: ['main-id'], link: { state: 'logged_out' }, signInNeeded: true }] }));
      }
      if (url.startsWith('/api/plugins?') || url === '/api/plugins') return new Response(JSON.stringify({ plugins: [...PLUGINS, whatsapp] }));
      return before!(input, init);
    });
    catalogue.entries.push(entry('plugin:whatsapp', 'WhatsApp', 'official', { 'main-id': on, 'other-id': off }, { parts: ['mcp', 'channel'] }));
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /WhatsApp/ }));
    expect(await screen.findByText('Ended on the phone: link it again · in Main')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Link again with a QR code' })).toBeTruthy();
    expect(screen.getByText(/WhatsApp's terms do not allow/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add another number' })).toBeTruthy();
    expect(screen.getByText(/shows as a new contact in the Inbox of each of the 1 space where/)).toBeTruthy();
  });

  it('says a number may still be linked on the phone when its channel went off without unlinking it', async () => {
    const before = vi.mocked(fetch).getMockImplementation();
    const whatsapp = plugin({ id: 'whatsapp', name: 'WhatsApp', parts: ['mcp', 'channel'], channel: 'whatsapp', mcp: { transport: 'stdio', target: 'whatsapp-mcp.cjs', settings: [] }, auth: { kind: 'device-link', scopes: [] }, spaces: {} });
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/plugins/parts') return new Response(JSON.stringify({ plugins: [...PLUGINS, whatsapp], note: 'Shop phone may still be linked on the phone: remove it there in WhatsApp › Settings › Linked devices.' }));
      if (url.startsWith('/api/plugins?') || url === '/api/plugins') return new Response(JSON.stringify({ plugins: [...PLUGINS, whatsapp] }));
      return before!(input, init);
    });
    catalogue.entries.push(entry('plugin:whatsapp', 'WhatsApp', 'official', { 'main-id': on, 'other-id': off }, { parts: ['mcp', 'channel'] }));
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /WhatsApp/ }));
    fireEvent.click(await screen.findByRole('switch', { name: 'WhatsApp Channel' }));
    expect(await screen.findByText(/Shop phone may still be linked on the phone/)).toBeTruthy();
  });

  it('splits a command line at spaces outside quotes', () => {
    expect(splitCommand('npx -y "@vendor/mcp server" --flag')).toEqual(['npx', '-y', '@vendor/mcp server', '--flag']);
  });
});
