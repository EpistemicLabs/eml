// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { useSettingsNav, useSettingsPlace } from './SettingsNav';

// A link in one section of Settings opens another at a page inside it; the window forgets that page once it closes,
// or once a section is opened without one (the command palette's openSettings('skills') opens the list).

vi.mock('@/lib/plugins-admin', async (importOriginal) => ({ ...(await importOriginal<object>()), useConnections: () => ({ data: [] }) }));
vi.mock('@/stores/useTeamStore', () => ({ useTeams: () => ({}) }));
vi.mock('../hooks/useAgents', async (importOriginal) => ({ ...(await importOriginal<object>()), useAgents: () => ({ agents: [], loaded: true }) }));
vi.mock('@/lib/sign-in-needs', () => ({ useSignInNeeds: () => [] }));

/** Data, with a link to a page inside Skills. */
function DataWithLink() {
  const nav = useSettingsNav();
  return <button type="button" onClick={() => nav?.('skills', { item: 'ccplugin:tools@market' })}>Open the plugin in Skills</button>;
}
/** Skills, saying at which page it was opened. */
function SkillsAt() {
  return <p>Skills at {useSettingsPlace()?.item ?? 'its start'}</p>;
}
vi.mock('./tabs/DataTab', () => ({ default: () => <DataWithLink /> }));
vi.mock('./tabs/SkillsTab', () => ({ default: () => <SkillsAt /> }));

import Settings from './Settings';

afterEach(cleanup);

describe('the page a link opened a section at', () => {
  it('is forgotten when Settings closes', () => {
    const { rerender } = render(<Settings isOpen onClose={() => {}} initialTab="data" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open the plugin in Skills' }));
    expect(screen.getByText('Skills at ccplugin:tools@market')).toBeTruthy();
    rerender(<Settings isOpen={false} onClose={() => {}} initialTab="data" />);
    rerender(<Settings isOpen onClose={() => {}} initialTab="skills" />);
    expect(screen.getByText('Skills at its start')).toBeTruthy();
  });

  it('is forgotten when Settings is asked to open a section without one', () => {
    const { rerender } = render(<Settings isOpen onClose={() => {}} initialTab="data" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open the plugin in Skills' }));
    rerender(<Settings isOpen onClose={() => {}} initialTab="skills" />);
    expect(screen.getByText('Skills at its start')).toBeTruthy();
  });
});
