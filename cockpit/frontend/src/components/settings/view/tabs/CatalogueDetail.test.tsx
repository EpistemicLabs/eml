// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import type { CatalogueEntry, EntryScope, Origin, SpaceEntryState } from '@/lib/plugin-catalogue';
import type { ConnectionView, PluginView } from '@/lib/plugins-admin';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import { SettingsNavProvider } from '../SettingsNav';
import CatalogueDetail from './CatalogueDetail';

// Settings › EML Plugins › one entry: the same page for every origin, with the panels that origin has.

const space = (id: string, name: string): SpaceInfo => ({ id, name, main: id === 'main-id', agent: 'juno', agentName: 'Juno', upgrade: null, shared: false });
const SPACES = [space('main-id', 'Main'), space('other-id', 'Other')];

const on: SpaceEntryState = { on: true, state: 'on' };
const off: SpaceEntryState = { on: false, state: 'off' };
const entry = (id: string, name: string, origin: Origin, spaces: Record<string, SpaceEntryState>, over: Partial<CatalogueEntry> = {}): CatalogueEntry => ({
  id, name, origin, parts: ['mcp'], scope: { kind: 'space' }, locked: false, imported: false, addedBy: null, removable: false, version: null, installedAt: null, target: '', spaces, ...over,
});
const PROJECT: EntryScope = { kind: 'project', projectId: 'voice', projectName: 'Voice', file: '.mcp.json', sameNameIn: {} };

const plugin = (over: Partial<PluginView>): PluginView => ({
  id: 'x', name: 'X', description: '', tier: 'official', parts: ['mcp'], pane: null, channel: null, mcp: null, auth: null, enabled: true, spaces: {}, partsOff: [], imported: false, ...over,
});
const GMAIL = plugin({ id: 'gmail', name: 'Gmail', parts: ['mcp', 'channel'], channel: 'gmail', mcp: { transport: 'stdio', target: 'node', settings: [{ name: 'GMAIL_ADDRESS', secret: true }] }, auth: { kind: 'google-oauth', scopes: [] }, spaces: { 'main-id': ['work'] } });
const QONTO = plugin({ id: 'qonto', name: 'Qonto', tier: 'custom', mcp: { transport: 'http', target: 'https://mcp.qonto.example/mcp', settings: [] }, auth: { kind: 'mcp-oauth', scopes: [] }, spaces: { 'main-id': ['qonto-a'] } });
const CONNECTIONS: ConnectionView[] = [
  { id: 'work', plugin: 'gmail', label: 'Work mailbox', secrets: ['address'], slug: null, address: 'me@work.example' },
  { id: 'qonto-a', plugin: 'qonto', label: 'Company A', secrets: [], slug: null, address: null, oauth: true, relayed: true, health: 'ok', expiresAt: '2030-01-01T00:00:00.000Z', spaces: ['main-id'] },
];

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let back: Mock<() => void>;

beforeEach(() => {
  calls = [];
  back = vi.fn<() => void>();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ spaces: [], entries: [], importNotice: null, repairNotice: null }), { status: 200 });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(item: CatalogueEntry, pluginView?: PluginView, spaceId = 'main-id') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <CatalogueDetail entry={item} plugin={pluginView} spaceId={spaceId} spaces={SPACES} connections={CONNECTIONS} onBack={back} />
    </QueryClientProvider>,
  );
}

describe('a Claude Code plugin\'s server whose plugin is off in a space', () => {
  it('says Plugin off there instead of a switch, and leads to the plugin in Skills', () => {
    const opened: Array<[string, string | undefined]> = [];
    const docs = entry('outside:plugin:tools:docs', 'plugin:tools:docs', 'claude-plugin', { 'main-id': { on: true, state: 'plugin-off', claudePlugin: 'tools@market' }, 'other-id': on });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SettingsNavProvider value={{ open: (tab, place) => { opened.push([tab, place?.item]); }, place: null, back: null, here: () => {} }}>
          <CatalogueDetail entry={docs} plugin={undefined} spaceId="main-id" spaces={SPACES} connections={CONNECTIONS} onBack={() => {}} />
        </SettingsNavProvider>
      </QueryClientProvider>,
    );
    const spaces = screen.getByRole('heading', { name: 'Spaces' }).closest('section') as HTMLElement;
    expect(within(spaces).queryByRole('switch', { name: 'plugin:tools:docs in Main' })).toBeNull();
    expect(within(spaces).getByRole('switch', { name: 'plugin:tools:docs in Other' })).toBeTruthy();
    expect(within(spaces).getByText('Plugin off')).toBeTruthy();
    fireEvent.click(within(spaces).getByRole('button', { name: 'Switch it in Skills: tools@market in Main' }));
    expect(opened).toEqual([['skills', 'ccplugin:tools@market']]);
  });

  it('says Off in Claude Code where the space\'s Claude folder leaves the plugin off, with no switch to offer, only the way to see it', () => {
    const opened: Array<[string, string | undefined]> = [];
    const docs = entry('outside:plugin:tools:docs', 'plugin:tools:docs', 'claude-plugin', { 'main-id': { on: true, state: 'off-in-claude-code', claudePlugin: 'tools@market' }, 'other-id': on });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SettingsNavProvider value={{ open: (tab, place) => { opened.push([tab, place?.item]); }, place: null, back: null, here: () => {} }}>
          <CatalogueDetail entry={docs} plugin={undefined} spaceId="main-id" spaces={SPACES} connections={CONNECTIONS} onBack={() => {}} />
        </SettingsNavProvider>
      </QueryClientProvider>,
    );
    const spaces = screen.getByRole('heading', { name: 'Spaces' }).closest('section') as HTMLElement;
    expect(within(spaces).getByText('Off in Claude Code')).toBeTruthy();
    expect(within(spaces).queryByText('Plugin off')).toBeNull();
    expect(within(spaces).queryByRole('button', { name: /^Switch/ })).toBeNull();
    expect(within(spaces).queryByRole('switch', { name: 'plugin:tools:docs in Main' })).toBeNull();
    fireEvent.click(within(spaces).getByRole('button', { name: 'See it in Skills: tools@market in Main' }));
    expect(opened).toEqual([['skills', 'ccplugin:tools@market']]);
  });

  it('leads each space to the plugin that is off there, where two marketplaces have one of that name', () => {
    const opened: Array<[string, string | undefined]> = [];
    const docs = entry('outside:plugin:tools:docs', 'plugin:tools:docs', 'claude-plugin', {
      'main-id': { on: true, state: 'plugin-off', claudePlugin: 'tools@market' },
      'other-id': { on: true, state: 'plugin-off', claudePlugin: 'tools@other' },
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SettingsNavProvider value={{ open: (tab, place) => { opened.push([tab, place?.item]); }, place: null, back: null, here: () => {} }}>
          <CatalogueDetail entry={docs} plugin={undefined} spaceId="main-id" spaces={SPACES} connections={CONNECTIONS} onBack={() => {}} />
        </SettingsNavProvider>
      </QueryClientProvider>,
    );
    const spaces = within(screen.getByRole('heading', { name: 'Spaces' }).closest('section') as HTMLElement);
    fireEvent.click(spaces.getByRole('button', { name: 'Switch it in Skills: tools@market in Main' }));
    fireEvent.click(spaces.getByRole('button', { name: 'Switch it in Skills: tools@other in Other' }));
    expect(opened).toEqual([['skills', 'ccplugin:tools@market'], ['skills', 'ccplugin:tools@other']]);
  });
});

const panel = (title: string | RegExp) => screen.getByRole('heading', { name: title }).closest('section') as HTMLElement;
const patches = () => calls.filter((c) => c.url === '/api/v1/plugins/catalogue' && c.method === 'PATCH');

describe('CatalogueDetail', () => {
  it('tells a connector that needs a sign-in how to sign in, says it lives at claude.ai, and has no sign-ins of its own', () => {
    show(entry('outside:claude.ai Slack', 'claude.ai Slack', 'connector', { 'main-id': { on: true, state: 'needs-sign-in' }, 'other-id': { on: false, state: 'not-on-token' } }));
    const needs = panel(/Needs you/);
    expect(within(needs).getByRole('img', { name: 'Needs sign-in' })).toBeTruthy();
    expect(needs.textContent).toContain("Sign in with /mcp in a session or in claude.ai's connector settings, or switch it off.");
    expect(screen.queryByRole('heading', { name: 'Sign-ins' })).toBeNull();
    expect(panel('Where it comes from').textContent).toContain('Always current: it lives at claude.ai.');
    expect(panel('Trust and permissions').textContent).toContain('Lives at claude.ai');
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
  });

  it('says a Claude Code plugin is updated by Claude Code, with its version and when it was installed', () => {
    show(entry('outside:plugin:pay:pay', 'plugin:pay:pay', 'claude-plugin', { 'main-id': on }, { version: '1.5.0', installedAt: '2020-10-24T09:00:00.000Z' }));
    const source = panel('Where it comes from').textContent ?? '';
    expect(source).toContain('Updated by Claude Code.');
    expect(source).toContain('Version 1.5.0');
    expect(source).toMatch(/installed .*24.*2020/);
    expect(panel('Trust and permissions').textContent).toContain('Installed by Claude Code');
  });

  it('says a connector missing in the account is not there, and marks the space', () => {
    show(entry('outside:claude.ai Drive', 'claude.ai Drive', 'connector', { 'main-id': { on: true, state: 'missing-in-account' }, 'other-id': { on: false, state: 'not-on-token' } }));
    expect(panel(/Needs you/).textContent).toContain("Main's Claude account does not have claude.ai Drive");
    const spaces = panel('Spaces');
    expect(within(spaces).getByRole('img', { name: 'Missing in this account' })).toBeTruthy();
    expect(within(spaces).queryByText('Other')).toBeNull();
  });

  it('lists a space that cannot load what is on there, with its switch, and leaves out one where it is off', async () => {
    show(entry('outside:claude.ai Slack', 'claude.ai Slack', 'connector', { 'main-id': on, 'other-id': { on: true, state: 'not-on-token' } }));
    const spaces = panel('Spaces');
    expect(within(spaces).getByText('Does not load here')).toBeTruthy();
    fireEvent.click(within(spaces).getByRole('switch', { name: 'claude.ai Slack in Other' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'other-id', entry: 'outside:claude.ai Slack', enabled: false }));
  });

  it('shows a project server as only in its project, in the spaces that have it, and switches it off there', async () => {
    show(entry('project:voice:firebase', 'firebase', 'project', { 'main-id': on, 'other-id': null }, { scope: PROJECT }));
    const only = panel('Only in this project');
    expect(only.textContent).toContain('Loads in sessions working in Voice');
    expect(only.textContent).toContain('.mcp.json');
    const spaces = panel('Spaces');
    expect(within(spaces).queryByText('Other')).toBeNull();
    fireEvent.click(within(spaces).getByRole('switch', { name: 'firebase in Main' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'main-id', entry: 'project:voice:firebase', enabled: false }));
  });

  describe('a project server whose name another project of a space also defines', () => {
    const twin = (sameNameIn: Record<string, string[]>) => entry('project:voice:docs', 'docs', 'project', { 'main-id': on, 'other-id': on }, { scope: { ...PROJECT, sameNameIn } });

    it('says in the listed space that the switch is by name and names the other project', () => {
      show(twin({ 'main-id': ['Shop'] }));
      const only = panel('Only in this project');
      expect(within(only).getByText('Same name elsewhere')).toBeTruthy();
      expect(only.textContent).toContain('Shop also defines a server named docs. A space switches a project\'s servers by name: docs loads in Main while either is on.');
    });

    it('says "this one or any of them" when more than one other project defines the name', () => {
      show(twin({ 'main-id': ['Shop', 'Blog'] }));
      const note = panel('Only in this project').textContent;
      expect(note).toContain('Shop, Blog also define a server named docs.');
      expect(note).toContain('docs loads in Main while this one or any of them is on.');
      expect(note).not.toContain('while either is on');
    });

    it('says nothing when the project\'s name is alone in the listed space, or when only another space has the duplicate', () => {
      show(twin({}));
      expect(panel('Only in this project').textContent).not.toContain('Same name');
      cleanup();
      show(twin({ 'other-id': ['Shop'] }));
      expect(panel('Only in this project').textContent).not.toContain('Same name');
    });
  });

  it('shows a cockpit plugin\'s parts with a switch each, its sign-ins, its spaces and what comes with the cockpit', async () => {
    show(entry('plugin:gmail', 'Gmail', 'official', { 'main-id': on, 'other-id': off }, { parts: ['mcp', 'channel'] }), GMAIL);
    fireEvent.click(within(panel('Parts')).getByRole('switch', { name: 'Gmail Channel' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/plugins/parts')?.body).toEqual({ id: 'gmail', part: 'channel', enabled: false }));
    expect(within(panel('Sign-ins')).getByText('Work mailbox')).toBeTruthy();
    expect(panel('Where it comes from').textContent).toContain('With the cockpit');
    const spaces = panel('Spaces');
    expect(within(spaces).getByRole('switch', { name: 'Gmail in Other' }).getAttribute('aria-checked')).toBe('false');
    expect(spaces.textContent).toContain('Incoming messages are routed across all 1 space where this plugin is on');
    fireEvent.click(within(spaces).getByRole('switch', { name: 'Gmail in Other' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'other-id', entry: 'plugin:gmail', enabled: true }));
  });

  it('keeps the brain on: always on in every space, nothing to remove', () => {
    show(entry('plugin:brain', 'Brain', 'official', { 'main-id': on, 'other-id': on }, { locked: true }), plugin({ id: 'brain', name: 'Brain' }));
    expect(within(panel('Spaces')).getAllByText('Always on')).toHaveLength(2);
    expect(screen.queryByRole('switch', { name: /Brain in/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
  });

  it('asks a new relay key for a sign-in only after a yes', async () => {
    show(entry('plugin:qonto', 'Qonto', 'custom', { 'main-id': on }, { removable: true }), QONTO);
    fireEvent.click(within(panel('Sign-ins')).getByRole('button', { name: 'New relay key…' }));
    expect(calls.some((c) => c.url.endsWith('/rotate-key'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Change key' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/plugins/connections/qonto-a/rotate-key')?.method).toBe('POST'));
  });

  it('removes a custom plugin only after the confirmation, and leaves the page', async () => {
    show(entry('plugin:qonto', 'Qonto', 'custom', { 'main-id': on }, { removable: true }), QONTO);
    expect(screen.getByText('Runs with your user rights.')).toBeTruthy();
    const trust = panel('Trust and permissions');
    fireEvent.click(within(trust).getByRole('button', { name: 'Remove…' }));
    fireEvent.click(within(trust).getByRole('button', { name: 'Cancel' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(within(trust).getByRole('button', { name: 'Remove…' }));
    fireEvent.click(within(trust).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'DELETE')?.url).toBe('/api/plugins/custom/qonto'));
    await waitFor(() => expect(back).toHaveBeenCalled());
  });

  it('says a plugin that needs a sign-in has none yet, on its page', () => {
    show(entry('plugin:gmail', 'Gmail', 'official', { 'main-id': { on: true, state: 'needs-sign-in' } }), { ...GMAIL, spaces: {} });
    expect(panel(/Needs you/).textContent).toContain('Gmail asks for a sign-in before agents can use it in Main');
  });
});
