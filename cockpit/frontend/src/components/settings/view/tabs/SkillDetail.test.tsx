// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import type { CellState, SkillEntry } from '@/lib/skill-catalogue';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import { SettingsSubPageProvider, type SettingsSubPage } from '../SettingsSubPage';
import SkillDetail from './SkillDetail';

// Settings › Skills › one skill: its switch in every space, whether new spaces get it, where it lives, what it does.

const space = (id: string, name: string): SpaceInfo => ({ id, name, main: id === 'main-id', agent: 'juno', agentName: 'Juno', upgrade: null, shared: false });
const SPACES = [space('main-id', 'Main'), space('other-id', 'Other')];

const skill = (id: string, name: string, group: SkillEntry['group'], spaces: Record<string, CellState>, over: Partial<SkillEntry> = {}): SkillEntry => ({
  id, name, description: null, group, parent: null, locked: null, newSpaces: true, project: null, sameNameAs: null, onlyInProjects: [], spaces, ...over,
});
const REVIEW = skill('lib:review', 'review', 'library', { 'main-id': 'on', 'other-id': 'off' }, { description: 'Reviews a diff for bugs. Use it before every merge, on any branch.' });
const PROJECT_REVIEW = skill('project:voice:code-review', 'review', 'project', { 'main-id': 'on' }, { project: { id: 'voice', name: 'Voice' }, sameNameAs: 'lib:review' });
const PLUGIN = skill('ccplugin:tools@market', 'tools@market', 'ccplugin', { 'main-id': 'on', 'other-id': 'claude-only' });
const LINT = skill('ccplugin:tools@market:lint', 'lint', 'ccplugin', { 'main-id': 'with-plugin', 'other-id': 'claude-only' }, { parent: PLUGIN.id, locked: 'follows-plugin' });
const CONSOLIDATE = skill('eml:eml-consolidate', 'consolidate', 'eml', { 'main-id': 'always-on', 'other-id': 'always-on' }, { locked: 'always-on' });
const PDF = skill('synced:pdf', 'pdf', 'synced', { 'main-id': 'on', 'other-id': 'claude-only' });
const ENTRIES = [CONSOLIDATE, REVIEW, PDF, PLUGIN, LINT, PROJECT_REVIEW];

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let back: Mock<() => void>;
let opened: Mock<(id: string) => void>;
let page: SettingsSubPage | null;

beforeEach(() => {
  calls = [];
  page = null;
  back = vi.fn<() => void>();
  opened = vi.fn<(id: string) => void>();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === '/api/brain-info') return new Response(JSON.stringify({ home: '/home/u/.eml-cockpit' }), { status: 200 });
    return new Response(JSON.stringify({ spaces: [], entries: ENTRIES }), { status: 200 });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(entry: SkillEntry) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SettingsSubPageProvider value={(shown) => { page = shown; }}>
        <SkillDetail entry={entry} entries={ENTRIES} spaces={SPACES} onBack={back} onOpen={opened} />
      </SettingsSubPageProvider>
    </QueryClientProvider>,
  );
}

const panel = (title: string | RegExp) => screen.getByRole('heading', { name: title }).closest('section') as HTMLElement;

describe('Settings › Skills › one skill', () => {
  it('heads its own page with its name and source, and goes back to Skills', async () => {
    show(REVIEW);
    await waitFor(() => expect(page?.title).toBe('review'));
    expect(page?.back).toBe('Skills');
    expect(page?.blurb).toBe('Library');
    page?.onBack();
    expect(back).toHaveBeenCalled();
  });

  it('switches it per space and for new spaces, says what it does whole and where its folder is', async () => {
    show(REVIEW);
    expect(screen.getByText('Reviews a diff for bugs. Use it before every merge, on any branch.')).toBeTruthy();
    expect(await screen.findByText('/home/u/.eml-cockpit/library/skills/review')).toBeTruthy();
    const spaces = panel('Spaces');
    expect(within(spaces).getByRole('switch', { name: 'review in Main' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(spaces).getByRole('switch', { name: 'review in Other' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')).toEqual({ url: '/api/v1/skills/catalogue', method: 'PATCH', body: { space: 'other-id', skill: 'lib:review', enabled: true } }));
    fireEvent.click(within(spaces).getByRole('switch', { name: 'review in new spaces' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/v1/skills/new-spaces')?.body).toEqual({ skill: 'lib:review', enabled: false }));
    expect(spaces.textContent).toContain('a running session keeps');
  });

  it('says a project\'s skill switches together with the library skill of its name in Claude Code', () => {
    show(PROJECT_REVIEW);
    expect(panel('Same name as a library skill').textContent).toContain('switches together with the library skill review in Claude Code');
    expect(panel('Where it lives').textContent).toContain('Voice, in .claude/skills/code-review');
    expect(screen.getByText('No description in its SKILL.md.')).toBeTruthy();
    // Only the spaces of its project.
    expect(screen.queryByRole('switch', { name: 'review in Other' })).toBeNull();
    fireEvent.click(within(panel('Same name as a library skill')).getByRole('button', { name: 'Open review' }));
    expect(opened).toHaveBeenCalledWith('lib:review');
  });

  it('switches a Claude Code plugin per space and for new spaces, says what it takes along, and lists its skills', async () => {
    show(PLUGIN);
    const spaces = panel('Spaces');
    expect(within(spaces).getByText('Claude Code only')).toBeTruthy();
    expect(panel('Where it lives').textContent).toContain('its skills, commands, hooks and MCP servers');
    fireEvent.click(within(spaces).getByRole('switch', { name: 'tools@market in Main' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')).toEqual({ url: '/api/v1/skills/catalogue', method: 'PATCH', body: { space: 'main-id', skill: PLUGIN.id, enabled: false } }));
    fireEvent.click(within(spaces).getByRole('switch', { name: 'tools@market in new spaces' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/v1/skills/new-spaces')?.body).toEqual({ skill: PLUGIN.id, enabled: false }));
    fireEvent.click(within(panel('Skills')).getByRole('button', { name: /lint/ }));
    expect(opened).toHaveBeenCalledWith(LINT.id);
  });

  it('has EML Plugins read its catalogue again once a plugin\'s new spaces switch settles', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    client.setQueryData(['plugins-admin', 'catalogue'], { spaces: [], entries: [] });
    render(
      <QueryClientProvider client={client}>
        <SkillDetail entry={PLUGIN} entries={ENTRIES} spaces={SPACES} onBack={back} onOpen={opened} />
      </QueryClientProvider>,
    );
    fireEvent.click(within(panel('Spaces')).getByRole('switch', { name: 'tools@market in new spaces' }));
    await waitFor(() => expect(client.getQueryState(['plugins-admin', 'catalogue'])?.isInvalidated).toBe(true));
  });

  it('says where a plugin is off in Claude Code and that the cockpit leaves it off', () => {
    show({ ...PLUGIN, spaces: { 'main-id': 'plugin-off', 'other-id': 'claude-only' } });
    expect(within(panel('Spaces')).getByText('Off in Claude Code')).toBeTruthy();
    expect(panel('Where it lives').textContent).toContain('Main: the Claude folder it runs in does not enable it');
    expect(screen.queryByRole('switch', { name: 'tools@market in Main' })).toBeNull();
  });

  it('says in which project Claude Code enables a plugin enabled only there, and switches it per space', async () => {
    show({ ...PLUGIN, onlyInProjects: ['coaching'] });
    await waitFor(() => expect(page?.blurb).toBe('Claude Code plugin, in coaching'));
    expect(panel('Where it lives').textContent).toContain('Loads inSessions working in coaching only: that project\'s own settings enable it.');
    expect(within(panel('Spaces')).getByRole('switch', { name: 'tools@market in Main' })).toBeTruthy();
  });

  it('names every space whose Claude folder leaves a plugin off in one sentence', () => {
    show({ ...PLUGIN, spaces: { 'main-id': 'plugin-off', 'other-id': 'plugin-off' } });
    expect(panel('Where it lives').textContent).toContain('Main and Other: the Claude folder they run in does not enable it');
  });

  it('says a plugin\'s skill is off with its plugin', () => {
    show({ ...LINT, spaces: { 'main-id': 'plugin-off', 'other-id': 'claude-only' } });
    expect(within(panel('Spaces')).getByText('Plugin off')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('says a plugin\'s skill follows its plugin, and leads to it', () => {
    show(LINT);
    expect(within(panel('Spaces')).getByText('Follows its plugin')).toBeTruthy();
    fireEvent.click(within(panel('Where it lives')).getByRole('button', { name: 'Open tools@market' }));
    expect(opened).toHaveBeenCalledWith(PLUGIN.id);
  });

  it('shows an EML skill always on, with nothing to switch', () => {
    show(CONSOLIDATE);
    expect(within(panel('Spaces')).getAllByText('Always on')).toHaveLength(2);
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('says a claude.ai skill comes with the space\'s Claude account', () => {
    show(PDF);
    expect(panel('Where it lives').textContent).toContain('claude.ai');
    expect(panel('What it does').textContent).toBe('What it doesThe cockpit does not read the descriptions of claude.ai\'s skills.');
    expect(within(panel('Spaces')).getByText('Claude Code only')).toBeTruthy();
  });
});
