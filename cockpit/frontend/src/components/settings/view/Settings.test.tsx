// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { SETTINGS_MAIN_TABS } from '../constants/constants';
import { useState } from 'react';

import type { ConnectionView } from '@/lib/plugins-admin';
import type { Team } from '@/lib/team';
import { useSettingsSubPage } from './SettingsSubPage';

vi.mock('../hooks/useSettingsController', () => ({
  useSettingsController: () => ({
    activeTab: 'data', setActiveTab: () => {}, saveStatus: null, noteSaved: () => {},
    projectSortOrder: 'name', setProjectSortOrder: () => {}, greetOnStart: true, setGreetOnStart: () => {},
  }),
}));

// The nav's markers read the teams and the plugin sign-ins.
let teams: Record<string, Team> = {};
let connections: Partial<ConnectionView>[] = [];
vi.mock('@/stores/useTeamStore', () => ({ useTeams: () => teams }));
vi.mock('@/lib/plugins-admin', async (importOriginal) => ({ ...(await importOriginal<object>()), useConnections: () => ({ data: connections }) }));
// …and the agents.
let agents: Array<Record<string, unknown>> = [];
vi.mock('../hooks/useAgents', async (importOriginal) => ({ ...(await importOriginal<object>()), useAgents: () => ({ agents, loaded: true }) }));
// …and the spaces on a browser sign-in whose agent is not signed in there.
let needs: Array<{ subscription: { id: string; name: string }; agent: string; spaces: Array<{ id: string; name: string }> }> = [];
vi.mock('@/lib/sign-in-needs', () => ({ useSignInNeeds: () => needs }));

/** Data, with a page inside it that the test opens and leaves. */
function DataWithPage() {
  const [open, setOpen] = useState(false);
  useSettingsSubPage(open ? { key: 'page', title: 'Inner page', blurb: 'What the page is', back: 'Data', onBack: () => setOpen(false) } : null);
  return <button type="button" onClick={() => setOpen(true)}>Open the page</button>;
}
vi.mock('./tabs/DataTab', () => ({ default: () => <DataWithPage /> }));

import Settings from './Settings';

afterEach(() => {
  cleanup();
  teams = {};
  connections = [];
  agents = [];
  needs = [];
});

const team = (role: 'owner' | 'member', pending: number): Team => ({
  shared: true, brain: 'b', relay: null, mode: 'member', state: { kind: 'live' } as never, read_only: null,
  member: { role } as never, members: [],
  invites: Array.from({ length: pending + 1 }, (_, i) => ({ invite_id: `i${i}`, role: 'member', expires_at: '', pending: i < pending ? { member: 'm', fingerprint: 'f', handle: 'h', received_at: '' } : null })) as never,
});

describe('Settings', () => {
  it('closes on Escape, even when the focus was on the page behind it', async () => {
    const behind = document.createElement('button');
    document.body.append(behind);
    behind.focus();
    const onClose = vi.fn();
    render(<Settings isOpen onClose={onClose} />);
    await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)));
    expect(screen.getByRole('dialog', { name: 'Settings' }).contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on a click beside it', () => {
    const onClose = vi.fn();
    render(<Settings isOpen onClose={onClose} />);
    fireEvent.click(screen.getByRole('dialog', { name: 'Settings' }).previousElementSibling as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('is a solid window, not glass', () => {
    render(<Settings isOpen onClose={() => {}} />);
    expect(screen.getByRole('dialog', { name: 'Settings' }).className).toContain('bg-card!');
  });

  it('says what Spaces, Subscriptions & APIs and Agents are for, in one line each', () => {
    const blurb = (id: string) => SETTINGS_MAIN_TABS.find((tab) => tab.id === id)?.blurb;
    expect(blurb('spaces')).toBe('Where your work lives. Each space has its own brain, one agent, what it runs on and what its sessions may do.');
    expect(blurb('subscriptions')).toBe('What your spaces run on: one Claude Code, one Codex and one Qwen Code subscription each. Sign in once per subscription; a space that switches keeps its chats.');
    expect(blurb('agents')).toBe('Who works in your spaces: each agent\'s persona, rules and what it knows about people, from its own brain. To change them, ask the agent in a session.');
  });

  it('heads the open section with its title and one-line blurb, and marks its row in the nav', () => {
    render(<Settings isOpen onClose={() => {}} />);
    expect(screen.getByRole('heading', { name: 'Data' })).toBeTruthy();
    expect(screen.getByText('Where this cockpit keeps its files.')).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(nav).getByRole('button', { name: 'Data' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getAllByRole('button').map((row) => row.textContent)).toEqual(['Account', 'Spaces', 'Subscriptions & APIs', 'Agents', 'EML Plugins', 'Skills', 'Preferences', 'Data', 'Advanced', 'About', 'Help']);
  });

  it('on a phone opens on the list of sections and goes into one and back, like a navigation stack', () => {
    render(<Settings isOpen onClose={() => {}} />);
    const sheet = screen.getByRole('dialog', { name: 'Settings' });
    expect(sheet.getAttribute('data-phone-view')).toBe('list');
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    expect(sheet.getAttribute('data-phone-view')).toBe('section');
    fireEvent.click(screen.getByRole('button', { name: 'Back to all settings' }));
    expect(sheet.getAttribute('data-phone-view')).toBe('list');
  });

  it('opened for a named tab shows that tab on a phone', () => {
    render(<Settings isOpen onClose={() => {}} initialTab="about" />);
    expect(screen.getByRole('dialog', { name: /Settings/ }).getAttribute('data-phone-view')).toBe('section');
  });

  it('shows a page inside a section under its own title, with a way back to the section', () => {
    render(<Settings isOpen onClose={() => {}} initialTab="data" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open the page' }));
    expect(screen.getByRole('heading', { name: 'Inner page' })).toBeTruthy();
    expect(screen.getByText('What the page is')).toBeTruthy();
    // On a phone the top row leads back to the section; on a desktop a "‹ Data" above the title.
    expect(screen.getByRole('button', { name: 'Back to Data' })).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Data' }).find((button) => button.closest('header'))!);
    expect(screen.getByRole('heading', { name: 'Data' })).toBeTruthy();
  });

  it('marks Spaces with the joins waiting for the user, and EML Plugins when a sign-in needs renewing', () => {
    teams = { a: team('owner', 2), b: team('member', 1) };
    connections = [{ id: 'c', plugin: 'gmail', label: 'Work', signInNeeded: true }];
    render(<Settings isOpen onClose={() => {}} />);
    expect(screen.getByRole('img', { name: '2 joins wait for you' }).textContent).toBe('2');
    expect(screen.getByRole('img', { name: 'A plugin sign-in needs renewing' }).textContent).toBe('!');
  });

  it('marks no agent for what its record of 0.27 names: what a space runs on is the space\'s choice', () => {
    agents = [{ id: 'nova', name: 'Nova', ownRuntime: true, start: 'claude' }];
    render(<Settings isOpen onClose={() => {}} />);
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(within(nav).getByRole('button', { name: /^Agents/ })).queryByRole('img')).toBeNull();
  });

  it('warns on Subscriptions & APIs while a space can\'t start for a missing sign-in, and not once it is signed in', () => {
    needs = [{ subscription: { id: 'sub-rp', name: 'Lasse rpvibat' }, agent: 'atlas', spaces: [{ id: 'k', name: 'Kevin' }] }];
    const { rerender } = render(<Settings isOpen onClose={() => {}} />);
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(nav).getByRole('button', { name: /Subscriptions & APIs/ }).querySelector('[aria-label="A space can\'t start until you sign in"]')).toBeTruthy();
    needs = [];
    rerender(<Settings isOpen onClose={() => {}} />);
    expect(within(nav).getByRole('button', { name: /Subscriptions & APIs/ }).querySelector('[aria-label="A space can\'t start until you sign in"]')).toBeNull();
  });

  it('shows no marker when nothing needs the user', () => {
    agents = [{ id: 'juno', name: 'Juno', ownRuntime: true, start: 'claude' }];
    teams = { a: team('owner', 0) };
    connections = [{ id: 'c', plugin: 'gmail', label: 'Work', signInNeeded: false }];
    render(<Settings isOpen onClose={() => {}} />);
    expect(screen.queryByRole('img')).toBeNull();
  });
});
