// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useCatalogue } from '@/lib/plugin-catalogue';
import type { CellState, SkillCatalogue, SkillEntry } from '@/lib/skill-catalogue';
import { loadSpaces } from '@/stores/useSpaceStore';
import { SETTINGS_MAIN_TABS } from '../../constants/constants';
import { SettingsNavProvider } from '../SettingsNav';
import { SettingsSubPageProvider, type SettingsSubPage } from '../SettingsSubPage';
import SkillsTab from './SkillsTab';

/** EML Plugins' reading of its catalogue, as the tab does when it opens. */
function PluginCatalogueReader() {
  useCatalogue();
  return null;
}

// Settings › Skills: the skills per space, built like Settings › EML Plugins: one space's skills in groups with a
// switch each, every skill by space, and a skill's own page.

const SPACES = [
  { id: 'main-id', name: 'Main', main: true, shared: false, agent: 'juno', agentName: 'Juno', use: { claude: 'sub-work', codex: null, qwen: null } },
  { id: 'other-id', name: 'Other', main: false, shared: false, agent: 'juno', agentName: 'Juno', use: { claude: null, codex: null, qwen: null } },
];

const skill = (id: string, name: string, group: SkillEntry['group'], spaces: Record<string, CellState>, over: Partial<SkillEntry> = {}): SkillEntry => ({
  id, name, description: null, group, parent: null, locked: null, newSpaces: true, project: null, sameNameAs: null, onlyInProjects: [], spaces, ...over,
});

/** What GET /api/v1/skills/catalogue says: Main runs Claude Code, Other has no Claude folder. */
const catalogueBody = (): SkillCatalogue => ({
  spaces: [{ id: 'main-id', name: 'Main' }, { id: 'other-id', name: 'Other' }],
  checkedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
  checking: false,
  entries: [
    skill('eml:eml-consolidate', 'consolidate', 'eml', { 'main-id': 'always-on', 'other-id': 'always-on' }, { locked: 'always-on', description: 'Consolidation of the session into the EML brain.' }),
    skill('lib:review', 'review', 'library', { 'main-id': 'on', 'other-id': 'off' }, { description: 'Reviews a diff for bugs. Use it before every merge, on any branch.' }),
    skill('lib:deploy', 'deploy', 'library', { 'main-id': 'off', 'other-id': 'on' }, { newSpaces: false }),
    skill('synced:pdf', 'pdf', 'synced', { 'main-id': 'on', 'other-id': 'claude-only' }),
    skill('synced:xlsx', 'xlsx', 'synced', { 'main-id': 'not-in-account', 'other-id': 'claude-only' }),
    skill('ccplugin:tools@market', 'tools@market', 'ccplugin', { 'main-id': 'on', 'other-id': 'claude-only' }),
    skill('ccplugin:tools@market:lint', 'lint', 'ccplugin', { 'main-id': 'with-plugin', 'other-id': 'claude-only' }, { parent: 'ccplugin:tools@market', locked: 'follows-plugin' }),
    skill('project:voice:review', 'review', 'project', { 'main-id': 'on' }, { project: { id: 'voice', name: 'Voice' }, sameNameAs: 'lib:review', description: 'The project\'s own review.' }),
  ],
});

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let catalogue: SkillCatalogue;
/** The answer POST /check gives instead of 202, when a test breaks it. */
let checkRefused: { status: number; body: unknown } | null;
/** The answer GET gives instead of the catalogue, when a test breaks it. */
let broken: { status: number; body: unknown } | null;
let refusal: { status: number; body: unknown } | null;
let signedIn: boolean;
/** While set, each PATCH's answer waits until the test releases it (in the order it chooses). */
let held: Array<() => void> | null;

/** What the host does with a switch: the change in its catalogue, answered with the catalogue as it is then. */
function applySwitch(url: string, body: { space?: string; skill: string; enabled: boolean }): SkillCatalogue {
  catalogue = {
    ...catalogue,
    entries: catalogue.entries.map((entry) => {
      if (entry.id !== body.skill) return entry;
      if (url.endsWith('/new-spaces')) return { ...entry, newSpaces: body.enabled };
      return { ...entry, spaces: { ...entry.spaces, [body.space ?? '']: body.enabled ? 'on' : 'off' } };
    }),
  };
  // A plugin's skills follow it.
  if (!url.endsWith('/new-spaces')) {
    catalogue.entries = catalogue.entries.map((entry) => (entry.parent === body.skill
      ? { ...entry, spaces: { ...entry.spaces, [body.space ?? '']: body.enabled ? 'with-plugin' : 'plugin-off' } }
      : entry));
  }
  return structuredClone(catalogue);
}

beforeEach(async () => {
  calls = [];
  catalogue = catalogueBody();
  broken = null;
  refusal = null;
  signedIn = true;
  held = null;
  checkRefused = null;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url === '/api/v1/skills/check') return checkRefused ? json(checkRefused.body, checkRefused.status) : json({ checking: true }, 202);
    if (url === '/api/v1/skills/catalogue' && method === 'GET') return broken ? json(broken.body, broken.status) : json(catalogue);
    if (url.startsWith('/api/v1/skills/') && method === 'PATCH') {
      if (refusal) return json(refusal.body, refusal.status);
      const answer = applySwitch(url, JSON.parse(String(init?.body)) as { space?: string; skill: string; enabled: boolean });
      if (held) await new Promise<void>((release) => held?.push(release));
      return json(answer);
    }
    if (url.startsWith('/api/spaces')) return json({ spaces: SPACES });
    if (url === '/api/subscriptions') return json({ subscriptions: [{ id: 'sub-work', cli: 'claude', kind: 'signin', name: 'Work', label: null, who: null, agents: [], removable: false, removalProblem: null }] });
    if (url.startsWith('/api/providers/claude/sign-in')) return json({ signedIn });
    if (url === '/api/brain-info') return json({ home: '/home/u/.eml-cockpit' });
    if (url === '/api/v1/plugins/catalogue') return json({ spaces: [], entries: [], importNotice: null, repairNotice: null });
    return json({});
  }));
  await loadSpaces();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The page the tab tells the window it has open (a skill's), with its back control. */
let subPage: SettingsSubPage | null = null;
const renderTab = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <SettingsSubPageProvider value={(page) => { subPage = page; }}><SkillsTab /></SettingsSubPageProvider>
  </QueryClientProvider>,
);
/** "‹ Skills" in the window's header. */
const goBack = () => act(() => { subPage?.onBack(); });
const patches = (path = '/api/v1/skills/catalogue') => calls.filter((c) => c.url === path && c.method === 'PATCH');
const group = (name: string | RegExp) => screen.getByRole('heading', { name }).closest('section') as HTMLElement;

describe('Settings › Skills', () => {
  it('sits next to EML Plugins in the settings, found by the word skills', () => {
    const ids = SETTINGS_MAIN_TABS.map((tab) => tab.id);
    expect(ids.indexOf('skills')).toBe(ids.indexOf('plugins') + 1);
    const tab = SETTINGS_MAIN_TABS.find((t) => t.id === 'skills');
    expect(tab?.label).toBe('Skills');
    expect(tab?.keywords).toContain('skills');
    expect(SETTINGS_MAIN_TABS.find((t) => t.id === 'agents')?.keywords).not.toContain('skills');
  });

  it('groups a space\'s skills by where they come from, each with its short description, and a source only where the group does not say it', async () => {
    renderTab();
    await screen.findByRole('button', { name: /^deploy/ });
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(expect.arrayContaining(['Library', 'claude.ai', 'Claude Code plugins', 'Projects']));
    const review = within(group('Library')).getByRole('button', { name: /^review/ });
    expect(review.textContent).toBe('reviewReviews a diff for bugs.');
    expect(within(group('claude.ai')).getByRole('button', { name: /^pdf/ }).textContent).toBe('pdf');
    expect(within(group('Claude Code plugins')).getByRole('button', { name: /^tools@market/ }).textContent).toBe('tools@market');
    expect(within(group('Claude Code plugins')).getByRole('button', { name: /^lint/ }).textContent).toContain('In tools@market');
    expect(within(group('Projects')).getByRole('button', { name: /^review/ }).textContent).toContain('Only in Voice');
    // What Main's account does not have is not listed for Main.
    expect(screen.queryByRole('button', { name: /^xlsx/ })).toBeNull();
  });

  it('keeps the EML skills folded with their count, always on and without a switch', async () => {
    renderTab();
    const fold = await screen.findByRole('button', { name: 'EML' });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(group(/EML/).textContent).toContain('1 · always on');
    fireEvent.click(fold);
    expect(within(group(/EML/)).getByText('Always on')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: /consolidate/ })).toBeNull();
  });

  it('switches a skill in the space without opening it', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('switch', { name: 'deploy in Main' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'main-id', skill: 'lib:deploy', enabled: true }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'deploy in Main' }).getAttribute('aria-checked')).toBe('true'));
    expect(screen.queryByRole('heading', { name: 'Where it lives' })).toBeNull();
  });

  it('ends in the host\'s state when two switches are answered out of order', async () => {
    renderTab();
    const deploy = await screen.findByRole('switch', { name: 'deploy in Main' });
    held = [];
    fireEvent.click(deploy);
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.click(screen.getByRole('switch', { name: 'review in Main' }));
    await waitFor(() => expect(held).toHaveLength(2));
    const [first, second] = held;
    held = null;
    // The later switch is answered first; the earlier answer, which does not have it yet, comes last.
    second();
    await waitFor(() => expect(screen.getByRole('switch', { name: 'review in Main' }).getAttribute('aria-checked')).toBe('false'));
    first();
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/v1/skills/catalogue' && c.method === 'GET').length).toBeGreaterThan(1));
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'deploy in Main' }).getAttribute('aria-checked')).toBe('true');
      expect(screen.getByRole('switch', { name: 'review in Main' }).getAttribute('aria-checked')).toBe('false');
    });
  });

  it('names a switch by its source too where another skill has its name', async () => {
    catalogue.entries = [...catalogue.entries, skill('lib:pdf', 'pdf', 'library', { 'main-id': 'off', 'other-id': 'on' })];
    renderTab();
    expect((await screen.findByRole('switch', { name: 'pdf (claude.ai) in Main' })).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'pdf (Library) in Main' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('switch', { name: 'deploy in Main' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Spaces' }));
    expect(await screen.findByRole('switch', { name: 'pdf (Library) in Other' })).toBeTruthy();
  });

  it('switches a Claude Code plugin in the space, its skills under it following it without a switch', async () => {
    renderTab();
    await screen.findByRole('heading', { name: 'Claude Code plugins' });
    const plugins = group('Claude Code plugins');
    expect(within(plugins).getByText('Follows its plugin')).toBeTruthy();
    expect(within(plugins).getAllByRole('switch')).toHaveLength(1);
    fireEvent.click(within(plugins).getByRole('switch', { name: 'tools@market in Main' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'main-id', skill: 'ccplugin:tools@market', enabled: false }));
    await waitFor(() => expect(within(group('Claude Code plugins')).getByRole('switch', { name: 'tools@market in Main' }).getAttribute('aria-checked')).toBe('false'));
    expect(within(group('Claude Code plugins')).getByText('Plugin off')).toBeTruthy();
  });

  it('has EML Plugins read its catalogue again once a Claude Code plugin\'s switch, or Check again settles', async () => {
    // As in the cockpit, an answer counts as fresh for a while, so the catalogue EML Plugins read before is kept.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    const pluginGets = () => calls.filter((c) => c.url === '/api/v1/plugins/catalogue' && c.method === 'GET').length;
    await client.fetchQuery({ queryKey: ['plugins-admin', 'catalogue'], queryFn: async () => (await fetch('/api/v1/plugins/catalogue')).json() });
    expect(pluginGets()).toBe(1);
    render(
      <QueryClientProvider client={client}>
        <SettingsSubPageProvider value={(page) => { subPage = page; }}><SkillsTab /></SettingsSubPageProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: 'Claude Code plugins' });
    const pluginCatalogueStale = () => client.getQueryState(['plugins-admin', 'catalogue'])?.isInvalidated === true;
    const fresh = () => client.setQueryData(['plugins-admin', 'catalogue'], client.getQueryData(['plugins-admin', 'catalogue']));
    fireEvent.click(within(group('Claude Code plugins')).getByRole('switch', { name: 'tools@market in Main' }));
    await waitFor(() => expect(pluginCatalogueStale()).toBe(true));
    // EML Plugins opened again reads it anew.
    const { unmount } = render(<QueryClientProvider client={client}><PluginCatalogueReader /></QueryClientProvider>);
    await waitFor(() => expect(pluginGets()).toBe(2));
    unmount();
    // A library skill's switch leaves it be.
    fresh();
    fireEvent.click(within(group('Library')).getByRole('switch', { name: 'review in Main' }));
    await waitFor(() => expect(patches()).toHaveLength(2));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(pluginCatalogueStale()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(pluginCatalogueStale()).toBe(true));
  });

  it('says a plugin its Claude folder leaves off is off in Claude Code, without a switch', async () => {
    catalogue.entries = catalogue.entries.map((entry) => (entry.group === 'ccplugin' ? { ...entry, spaces: { ...entry.spaces, 'main-id': 'plugin-off' } } : entry));
    renderTab();
    await screen.findByRole('heading', { name: 'Claude Code plugins' });
    const plugins = group('Claude Code plugins');
    expect(within(plugins).getByText('Off in Claude Code')).toBeTruthy();
    expect(within(plugins).getByText('Plugin off')).toBeTruthy();
    expect(within(plugins).queryByRole('switch')).toBeNull();
  });

  it('finds skills by name or description, and says when nothing matches', async () => {
    renderTab();
    const search = await screen.findByRole('searchbox', { name: 'Search the skills' });
    fireEvent.change(search, { target: { value: 'bugs' } });
    expect(screen.getByRole('button', { name: /^review.*Reviews a diff/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^deploy/ })).toBeNull();
    fireEvent.change(search, { target: { value: 'nothing like it' } });
    expect(screen.getByText(/No skill in Main matches “nothing like it”/)).toBeTruthy();
  });

  it('lists the skills of the space picked', async () => {
    renderTab();
    fireEvent.change(await screen.findByRole('combobox', { name: 'Space' }), { target: { value: 'other-id' } });
    expect(await screen.findByRole('switch', { name: 'deploy in Other' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^pdf/ })).toBeNull();
  });

  it('says how old the check is, reads the folders again on "Check again", and says a switch applies to new sessions', async () => {
    renderTab();
    expect(await screen.findByText('Checked 2m ago.')).toBeTruthy();
    const gets = () => calls.filter((c) => c.url === '/api/v1/skills/catalogue' && c.method === 'GET').length;
    const before = gets();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/v1/skills/check' && c.method === 'POST')).toBe(true));
    await waitFor(() => expect(gets()).toBeGreaterThan(before));
    expect(screen.getByText(/a running session keeps the skills it started with/)).toBeTruthy();
  });

  it('says while Check again reads', async () => {
    catalogue.checking = true;
    renderTab();
    expect(await screen.findByText('Reading…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check again' }).hasAttribute('disabled')).toBe(true);
  });

  it('says in words when Check again could not start', async () => {
    checkRefused = { status: 503, body: { error: { code: 'UNAVAILABLE', message: 'The cockpit is shutting down' } } };
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Check again did not start: The cockpit is shutting down.')).toBeTruthy();
  });

  it('says in the host\'s words why a switch was refused', async () => {
    refusal = { status: 409, body: { error: { code: 'LOCKED', message: 'An EML skill is always on.' } } };
    renderTab();
    fireEvent.click(await screen.findByRole('switch', { name: 'review in Main' }));
    expect(await screen.findByText('An EML skill is always on.')).toBeTruthy();
  });

  it('says what to do when the skills cannot be read', async () => {
    broken = { status: 500, body: { error: { code: 'INTERNAL', message: 'Unexpected token } in JSON at position 12' } } };
    renderTab();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Unexpected token } in JSON at position 12');
    expect(alert.textContent).toContain('plugins/skills.json');
  });

  it('says while the skills are read', () => {
    renderTab();
    expect(screen.getByText('Reading the skills…')).toBeTruthy();
  });

  it('says how to fill an empty library', async () => {
    catalogue.entries = catalogue.entries.filter((e) => e.group !== 'library');
    renderTab();
    expect(await screen.findByText(/No skills in the library yet/)).toBeTruthy();
  });

  it('says when no space is open, in either view, without an empty table', async () => {
    catalogue.spaces = [];
    renderTab();
    expect(await screen.findByText(/No space is open/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Spaces' }));
    expect(screen.getByText(/No space is open/)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('lists a long library whole, and the search narrows it', async () => {
    catalogue.entries = [...catalogue.entries, ...Array.from({ length: 60 }, (_, i) => skill(`lib:skill-${i}`, `skill-${i}`, 'library', { 'main-id': 'on', 'other-id': 'on' }))];
    renderTab();
    await screen.findByRole('button', { name: /^skill-59/ });
    expect(within(group('Library')).getAllByRole('switch')).toHaveLength(62);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the skills' }), { target: { value: 'skill-5' } });
    expect(within(group('Library')).getAllByRole('switch')).toHaveLength(11);
  });

  it('says a space whose Claude Code is signed out cannot read its claude.ai skills and plugins, and counts it', async () => {
    signedIn = false;
    renderTab();
    const needs = await screen.findByRole('heading', { name: /Needs you/ });
    expect(within(needs).getByRole('img', { name: '1 needs you' })).toBeTruthy();
    const line = screen.getByText(/Claude Code is signed out for Main/);
    expect(line.closest('section')?.textContent).toContain('Sign in under Settings › Subscriptions & APIs.');
  });

  it('shows every skill by space, a switch where it has one and why not where it has none', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
    const table = await screen.findByRole('table');
    const row = (name: RegExp) => within(table).getAllByRole('row').find((r) => name.test(within(r).queryByRole('rowheader')?.textContent ?? '')) as HTMLElement;
    // A cell without a switch shows a short mark; its full reason is its accessible name and its title.
    const mark = (r: HTMLElement, reason: string) => within(r).getAllByTitle(reason);
    expect(mark(row(/^consolidate/), 'Always on').map((cell) => cell.textContent)).toEqual(['OnAlways on', 'OnAlways on']);
    expect(within(row(/^consolidate/)).getAllByText('Always on')).toHaveLength(2);
    expect(mark(row(/^pdf/), 'Claude Code only')[0].textContent).toBe('–Claude Code only');
    expect(mark(row(/^xlsx/), 'Not in this account')[0].textContent).toBe('–Not in this account');
    expect(mark(row(/^lint/), 'Follows its plugin')[0].textContent).toBe('OnFollows its plugin');
    expect(mark(row(/^review · Only in Voice/), 'Only in Voice')[0].textContent).toBe('–Only in Voice');
    expect(screen.getByText(/^On and Off without a switch: set elsewhere/)).toBeTruthy();
    expect(within(row(/^review · Only in Voice/)).getByRole('switch', { name: 'review of Voice in Main' })).toBeTruthy();
    fireEvent.click(within(table).getByRole('switch', { name: 'review in Other' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'other-id', skill: 'lib:review', enabled: true }));
    await waitFor(() => expect(within(table).getByRole('switch', { name: 'review in Other' }).getAttribute('aria-checked')).toBe('true'));
  });

  it('switches a Claude Code plugin in the Spaces view, its skills marked Plugin off', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
    const table = await screen.findByRole('table');
    fireEvent.click(within(table).getByRole('switch', { name: 'tools@market in Main' }));
    await waitFor(() => expect(patches()[0]?.body).toEqual({ space: 'main-id', skill: 'ccplugin:tools@market', enabled: false }));
    await waitFor(() => expect(within(screen.getByRole('table')).getByTitle('Plugin off').textContent).toBe('OffPlugin off'));
  });

  it('keeps the search and the open EML group when going to a skill\'s page and back', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'EML' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the skills' }), { target: { value: 'review' } });
    fireEvent.click(within(group('Library')).getByRole('button', { name: /^review/ }));
    await screen.findByRole('heading', { name: 'Where it lives' });
    goBack();
    expect((await screen.findByRole('searchbox', { name: 'Search the skills' }) as HTMLInputElement).value).toBe('review');
    expect(screen.queryByRole('button', { name: /^deploy/ })).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the skills' }), { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'EML' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps the Spaces view when going to a skill\'s page and back', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'Spaces' }));
    fireEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: 'deploy' }));
    await screen.findByRole('heading', { name: 'Where it lives' });
    goBack();
    expect((await screen.findByRole('tab', { name: 'Spaces' })).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('opens at a skill\'s page when a link elsewhere in Settings opened it there, and goes back to the list', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SettingsNavProvider value={{ open: () => {}, place: { item: 'ccplugin:tools@market' }, back: null, here: () => {} }}>
          <SettingsSubPageProvider value={(page) => { subPage = page; }}><SkillsTab /></SettingsSubPageProvider>
        </SettingsNavProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('switch', { name: 'tools@market in new spaces' })).toBeTruthy();
    expect(subPage?.title).toBe('tools@market');
    goBack();
    expect(await screen.findByRole('searchbox', { name: 'Search the skills' })).toBeTruthy();
  });

  it('goes back to the section whose link opened it at a page, by that section\'s name, until it leaves that page', async () => {
    const backs: string[] = [];
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SettingsNavProvider value={{ open: () => {}, place: { item: 'ccplugin:tools@market' }, back: { label: 'EML Plugins', go: () => backs.push('EML Plugins') }, here: () => {} }}>
          <SettingsSubPageProvider value={(page) => { subPage = page; }}><SkillsTab /></SettingsSubPageProvider>
        </SettingsNavProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('switch', { name: 'tools@market in new spaces' })).toBeTruthy();
    await waitFor(() => expect(subPage?.back).toBe('EML Plugins'));
    goBack();
    expect(backs).toEqual(['EML Plugins']);
    // A skill of the plugin, and back from there, is inside Skills.
    fireEvent.click(within(screen.getByRole('heading', { name: 'Skills' }).closest('section') as HTMLElement).getByRole('button', { name: /lint/ }));
    await waitFor(() => expect(subPage?.title).toBe('lint'));
    expect(subPage?.back).toBe('Skills');
    goBack();
    expect(await screen.findByRole('searchbox', { name: 'Search the skills' })).toBeTruthy();
    expect(backs).toEqual(['EML Plugins']);
  });

  it('opens a skill\'s page from its row', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /^deploy/ }));
    expect(await screen.findByRole('heading', { name: 'Where it lives' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'deploy in new spaces' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('switch', { name: 'deploy in new spaces' }));
    await waitFor(() => expect(patches('/api/v1/skills/new-spaces')[0]?.body).toEqual({ skill: 'lib:deploy', enabled: true }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'deploy in new spaces' }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByRole('switch', { name: 'deploy in Other' }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'deploy in Other' }).getAttribute('aria-checked')).toBe('false'));
  });
});
