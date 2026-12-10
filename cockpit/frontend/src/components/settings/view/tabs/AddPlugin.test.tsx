// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import type { Catalogue, CatalogueEntry, EntryScope, Origin, SpaceEntryState } from '@/lib/plugin-catalogue';
import type { PluginView } from '@/lib/plugins-admin';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import AddPlugin from './AddPlugin';

// Settings › EML Plugins › Add plugin: three places to add from, and whatever is added is on in the space picked.

const space = (id: string, name: string): SpaceInfo => ({ id, name, main: id === 'main-id', agent: 'juno', agentName: 'Juno', upgrade: null, shared: false });
const SPACES = [space('main-id', 'Main'), space('other-id', 'Other')];

const on: SpaceEntryState = { on: true, state: 'on' };
const off: SpaceEntryState = { on: false, state: 'off' };
const entry = (id: string, name: string, origin: Origin, spaces: Record<string, SpaceEntryState>, over: Partial<CatalogueEntry> = {}): CatalogueEntry => ({
  id, name, origin, parts: ['mcp'], scope: { kind: 'space' }, locked: false, imported: false, addedBy: null, removable: false, version: null, installedAt: null, claudePlugin: null, target: '', spaces, ...over,
});
const PROJECT: EntryScope = { kind: 'project', projectId: 'voice', projectName: 'Voice', file: '.mcp.json' };

const ENTRIES = [
  entry('plugin:time', 'Time', 'official', { 'main-id': on, 'other-id': off }),
  entry('plugin:notion', 'Notion', 'official', { 'main-id': off, 'other-id': off }),
  entry('plugin:qonto', 'Qonto', 'custom', { 'main-id': off, 'other-id': off }),
  entry('outside:claude.ai Drive', 'claude.ai Drive', 'connector', { 'main-id': off, 'other-id': { on: false, state: 'not-on-token' } }),
  entry('outside:lookup', 'lookup', 'claude-server', { 'main-id': off, 'other-id': off }),
  entry('project:voice:firebase', 'firebase', 'project', { 'main-id': off, 'other-id': null }, { scope: PROJECT }),
];
const NOTION = { id: 'notion', name: 'Notion', description: 'Pages and databases', tier: 'official', parts: ['mcp'] } as PluginView;

const answer = (): Catalogue => ({
  spaces: [
    { id: 'main-id', claude: { kind: 'account', signedIn: true, label: null }, checkedAt: new Date(Date.now() - 60_000).toISOString(), checking: false },
    { id: 'other-id', claude: { kind: 'token' }, checkedAt: null, checking: false },
  ],
  entries: ENTRIES,
  importNotice: null,
  repairNotice: null,
});

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let added: Mock<(id: string) => void>;
let back: Mock<() => void>;

beforeEach(() => {
  calls = [];
  added = vi.fn<(id: string) => void>();
  back = vi.fn<() => void>();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    const body = url === '/api/plugins/connections' ? { connection: { id: 'lookup-1', plugin: 'lookup', label: 'Settings', secrets: ['API_KEY'] } } : answer();
    return new Response(JSON.stringify(body), { status: url === '/api/plugins/custom' ? 201 : 200 });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderAdd = () => render(
  <QueryClientProvider client={new QueryClient()}>
    <AddPlugin entries={ENTRIES} plugins={[NOTION]} spaces={SPACES} catalogueSpaces={answer().spaces} spaceId="main-id" onBack={back} onAdded={added} />
  </QueryClientProvider>,
);
const patches = () => calls.filter((c) => c.url === '/api/v1/plugins/catalogue' && c.method === 'PATCH');

describe('Add plugin', () => {
  it('offers the cockpit\'s plugins that are not on yet, and switches the one picked on in the space', async () => {
    renderAdd();
    expect(screen.getByRole('radio', { name: 'From the list' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/Pages and databases/)).toBeTruthy();
    expect(screen.queryByText('Time')).toBeNull();
    expect(screen.queryByText('Qonto')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add Notion' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'main-id', entry: 'plugin:notion', enabled: true }));
    await waitFor(() => expect(added).toHaveBeenCalledWith('plugin:notion'));
  });

  it('adds to the space picked, not only the one the list showed', async () => {
    renderAdd();
    fireEvent.change(screen.getByRole('combobox', { name: 'Add to' }), { target: { value: 'other-id' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Notion' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'other-id', entry: 'plugin:notion', enabled: true }));
  });

  it('adds your own server on in the picked space: the secret in a sign-in, never in the plugin', async () => {
    renderAdd();
    fireEvent.click(screen.getByRole('radio', { name: 'Your own server' }));
    fireEvent.change(screen.getByPlaceholderText('e.g. Pipedrive'), { target: { value: 'Lookup' } });
    fireEvent.change(screen.getByPlaceholderText('npx -y @vendor/mcp-server'), { target: { value: 'lookup-mcp --region eu' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Variable name' }), { target: { value: 'API_KEY' } });
    fireEvent.change(screen.getByLabelText('Secret value'), { target: { value: 'placeholder-value' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add plugin' }));
    await waitFor(() => expect(added).toHaveBeenCalledWith('plugin:lookup'));
    const custom = calls.find((c) => c.url === '/api/plugins/custom');
    expect(custom?.body).toEqual({ id: 'lookup', name: 'Lookup', parts: { mcp: { transport: 'stdio', command: 'lookup-mcp', args: ['--region', 'eu'], env: { API_KEY: { secret: 'API_KEY' } } } } });
    expect(JSON.stringify(custom?.body)).not.toContain('placeholder-value');
    expect(calls.find((c) => c.url === '/api/plugins/connections' && c.method === 'POST')?.body).toEqual({ plugin: 'lookup', label: 'Settings', values: { API_KEY: 'placeholder-value' } });
    expect(calls.find((c) => c.url === '/api/plugins' && c.method === 'PATCH')?.body).toEqual({ id: 'lookup', space: 'main-id', enabled: true, connections: ['lookup-1'] });
  });

  it('lists what the accounts and projects hold that is off, each with a switch', async () => {
    renderAdd();
    fireEvent.click(screen.getByRole('radio', { name: 'From your accounts and projects' }));
    expect(screen.getByText(/Found by asking Claude Code/)).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'claude.ai Drive in Main' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Found in a project · Voice')).toBeTruthy();
    expect(screen.queryByText('Notion')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'lookup in Main' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'main-id', entry: 'outside:lookup', enabled: true }));
  });

  it('leaves out what the picked space cannot load: connectors on a token', async () => {
    renderAdd();
    fireEvent.click(screen.getByRole('radio', { name: 'From your accounts and projects' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Add to' }), { target: { value: 'other-id' } });
    expect(screen.queryByRole('switch', { name: /claude\.ai Drive/ })).toBeNull();
    expect(screen.getByRole('switch', { name: 'lookup in Other' })).toBeTruthy();
    expect(within(screen.getByRole('radiogroup', { name: 'Where from' })).getAllByRole('radio')).toHaveLength(3);
  });

  it('says nothing new was found when the accounts and projects hold nothing that is off', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AddPlugin entries={[ENTRIES[0]]} plugins={[]} spaces={SPACES} catalogueSpaces={answer().spaces} spaceId="main-id" onBack={back} onAdded={added} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('radio', { name: 'From your accounts and projects' }));
    expect(screen.getByText('Nothing new found.')).toBeTruthy();
  });
});
