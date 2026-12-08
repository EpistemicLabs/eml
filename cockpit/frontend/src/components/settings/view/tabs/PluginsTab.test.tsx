// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadSpaces } from '@/stores/useSpaceStore';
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

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
/** What GET /api/plugins says the connector repair switched on, until the user has seen it. */
let repairNotice: unknown = null;

beforeEach(async () => {
  calls = [];
  repairNotice = null;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    const body = url.startsWith('/api/spaces') ? { spaces: SPACES }
      : url === '/api/plugins/connections' && method === 'GET' ? { connections: [{ id: 'work', plugin: 'gmail', label: 'Work mailbox', secrets: ['address'], slug: null, address: 'me@work.example' }, { id: 'invoice', plugin: 'gmail', label: 'Invoices', secrets: ['address'], slug: 'invoice', address: 'invoice@work.example' }, { id: 'qonto-a', plugin: 'qonto', label: 'Company A', secrets: ['accessToken'], slug: null, address: null, oauth: true, signInNeeded: true }, { id: 'pay-1', plugin: 'pay', label: 'Company P', secrets: [], slug: null, address: null, oauth: true, relayed: true, health: 'ok', expiresAt: '2030-01-01T00:00:00.000Z', spaces: [] }] }
      : url === '/api/plugins/oauth/sign-in' ? { url: 'https://mcp.qonto.example/authorize?state=s', paste: true }
      : url === '/api/plugins/oauth/finish' ? { connection: { id: 'qonto-a', label: 'Company A' } }
      : url === '/api/plugins/google/client' ? { configured: method === 'PUT', fromSignIns: [{ id: 'work', label: 'Work mailbox' }] }
      : url === '/api/plugins/connections' ? { connection: { id: 'lookup-1', plugin: 'lookup', label: 'Settings', secrets: ['API_KEY'] } }
      : url.startsWith('/api/plugins/custom') ? { plugin: {} }
      : url.startsWith('/api/plugins/outside') ? { servers: [{ name: 'claude.ai Slack', kind: 'connector', on: ['main-id'], off: ['other-id'] }, { name: 'plugin:pay:pay', kind: 'claude-plugin', on: ['main-id', 'other-id'], off: [], signIn: 'needs-sign-in' }, { name: 'claude.ai Drive', kind: 'connector', on: [], off: [] }, { name: 'lookup', kind: 'claude-server', on: [], off: [] }] }
      : url.startsWith('/api/plugins') ? { plugins: PLUGINS, importNotice: { count: 1 }, repairNotice }
      : {};
    if (url === '/api/plugins/outside' && method === 'PATCH' && (calls[calls.length - 1].body as { server?: string }).server === 'lookup') {
      return new Response(JSON.stringify({ error: { code: 'SERVER_UNKNOWN', message: "Claude Code names no address for lookup in this space's folder." } }), { status: 422 });
    }
    return new Response(JSON.stringify(body), { status: url.startsWith('/api/plugins/custom') && method === 'POST' ? 201 : 200 });
  }));
  await loadSpaces();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderTab = () => render(<QueryClientProvider client={new QueryClient()}><PluginsTab /></QueryClientProvider>);

describe('Settings › Plugins', () => {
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
    expect(await screen.findByText('Company A: sign in again')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Qonto/ }));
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

  it('marks a Claude Code server that has no sign-in in the spaces table', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
    expect(await screen.findByText(/Not signed in: its tools fail/)).toBeTruthy();
  });

  it('switches a plugin in one space from the table', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
    fireEvent.click(await screen.findByRole('switch', { name: 'Note in Other' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ id: 'note', space: 'other-id', enabled: true }));
  });

  it('shows the connectors as rows of the spaces table, each switch per space', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
    expect((await screen.findByRole('switch', { name: 'claude.ai Slack in Main' })).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'claude.ai Slack in Other' }).getAttribute('aria-checked')).toBe('false');
  });

  it('reads a connector\'s switch from the spaces it is on in: a new one is off everywhere', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
    expect((await screen.findByRole('switch', { name: 'claude.ai Drive in Main' })).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('switch', { name: 'claude.ai Drive in Other' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('switch', { name: 'claude.ai Drive in Main' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ space: 'main-id', server: 'claude.ai Drive', enabled: true }));
  });

  it('names a server added to Claude Code by hand as such, and says at its switch why it could not be switched on', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
    const lookup = await screen.findByRole('switch', { name: 'lookup in Main' });
    expect(screen.getByText('Added to Claude Code')).toBeTruthy();
    fireEvent.click(lookup);
    expect(await screen.findByText("Claude Code names no address for lookup in this space's folder.")).toBeTruthy();
  });

  it('offers the connector switch in a space whose agent has its own environment', async () => {
    const other = SPACES[1];
    SPACES[1] = { ...other, ownRuntime: true } as typeof other;
    try {
      await loadSpaces();
      renderTab();
      fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
      expect((await screen.findByRole('switch', { name: 'plugin:pay:pay in Other' })).getAttribute('aria-checked')).toBe('true');
      expect(screen.getByRole('switch', { name: 'claude.ai Slack in Other' }).getAttribute('aria-checked')).toBe('false');
    } finally {
      SPACES[1] = other;
    }
  });

  it('tells of the imported servers until done, and filters the list to them', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Review imported' }));
    expect(await screen.findByText(/Showing the imported custom MCP plugins \(1\)/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Gmail/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/plugins/import-notice' && c.method === 'DELETE')).toBe(true));
  });

  it('tells which servers the connector repair switched on per space, until done', async () => {
    repairNotice = { spaces: [{ id: 'other-id', servers: ['claude.ai Slack', 'claude.ai Drive'] }] };
    renderTab();
    const band = await screen.findByText(/switched on again/);
    const notice = band.closest('[role="status"]') as HTMLElement;
    expect(notice.textContent).toContain('Other: claude.ai Slack, claude.ai Drive');
    fireEvent.click(within(notice).getByRole('button', { name: 'Review in Spaces' }));
    expect(await screen.findByRole('switch', { name: 'claude.ai Slack in Other' })).toBeTruthy();
    fireEvent.click(within(notice).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/plugins/repair-notice' && c.method === 'DELETE')).toBe(true));
  });

  it('adds a custom MCP server: the secret as a reference in the plugin, its value only in a sign-in', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Add plugin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add custom MCP…' }));
    fireEvent.change(screen.getByPlaceholderText('e.g. Pipedrive'), { target: { value: 'Lookup' } });
    fireEvent.change(screen.getByPlaceholderText('npx -y @vendor/mcp-server'), { target: { value: 'lookup-mcp --region eu' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Variable name' }), { target: { value: 'API_KEY' } });
    fireEvent.change(screen.getByLabelText('Secret value'), { target: { value: 'placeholder-value' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Other/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add plugin' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const custom = calls.find((c) => c.url === '/api/plugins/custom');
    expect(custom?.body).toEqual({ id: 'lookup', name: 'Lookup', parts: { mcp: { transport: 'stdio', command: 'lookup-mcp', args: ['--region', 'eu'], env: { API_KEY: { secret: 'API_KEY' } } } } });
    expect(JSON.stringify(custom?.body)).not.toContain('placeholder-value');
    expect(calls.find((c) => c.url === '/api/plugins/connections' && c.method === 'POST')?.body).toEqual({ plugin: 'lookup', label: 'Settings', values: { API_KEY: 'placeholder-value' } });
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ id: 'lookup', space: 'other-id', enabled: true, connections: ['lookup-1'] });
  });

  it('lets a space use several Google accounts at once, each toggled on its own', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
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

  it('says each plugin in one line: tier, parts and where it is on', async () => {
    renderTab();
    expect(await screen.findByText('Official · pane · On in Main')).toBeTruthy();
    expect(screen.getByText('Custom MCP · tools · Off everywhere')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'A sign-in needs renewing' })).toBeTruthy();
  });

  it('on a phone shows one space at a time in the Spaces tab, picked from a list', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)', addEventListener: () => {}, removeEventListener: () => {} }));
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('switch', { name: 'Note in Main' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('switch', { name: 'Note in Other' })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Space' }), { target: { value: 'other-id' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Note in Other' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ id: 'note', space: 'other-id', enabled: true }));
    expect((await screen.findByRole('switch', { name: 'claude.ai Slack in Other' })).getAttribute('aria-checked')).toBe('false');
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
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /WhatsApp/ }));
    fireEvent.click(await screen.findByRole('switch', { name: 'WhatsApp Channel' }));
    expect(await screen.findByText(/Shop phone may still be linked on the phone/)).toBeTruthy();
  });

  it('splits a command line at spaces outside quotes', () => {
    expect(splitCommand('npx -y "@vendor/mcp server" --flag')).toEqual(['npx', '-y', '@vendor/mcp server', '--flag']);
  });
});
