// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { useSettingsBack, useSettingsHere, useSettingsNav, useSettingsPlace } from './SettingsNav';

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
/** EML Plugins at a view, space and entry page it tells the window, with a link to Skills that comes back here. */
function PluginsWithLink() {
  const place = useSettingsPlace();
  useSettingsHere({ view: 'spaces', space: 'other-id', item: 'outside:plugin:tools:docs' });
  const nav = useSettingsNav();
  return (
    <>
      <p>EML Plugins at {place ? `${place.view} / ${place.space} / ${place.item}` : 'its start'}</p>
      <button type="button" onClick={() => nav?.('skills', { item: 'ccplugin:tools@market' }, { back: true })}>Switch it in Skills</button>
    </>
  );
}
/** Skills, saying at which page it was opened and offering the way back where it has one. */
function SkillsAt() {
  const back = useSettingsBack();
  return (
    <>
      <p>Skills at {useSettingsPlace()?.item ?? 'its start'}</p>
      {back && <button type="button" onClick={back.go}>Back to {back.label}</button>}
    </>
  );
}
vi.mock('./tabs/DataTab', () => ({ default: () => <DataWithLink /> }));
vi.mock('./tabs/PluginsTab', () => ({ default: () => <PluginsWithLink /> }));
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

describe('a section another one\'s link opened', () => {
  it('goes back to that section at the view, space and page it was at', () => {
    render(<Settings isOpen onClose={() => {}} initialTab="plugins" />);
    expect(screen.getByText('EML Plugins at its start')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Switch it in Skills' }));
    expect(screen.getByText('Skills at ccplugin:tools@market')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to EML Plugins' }));
    expect(screen.getByText('EML Plugins at spaces / other-id / outside:plugin:tools:docs')).toBeTruthy();
  });

  it('offers no way back when it was opened from the sidebar, nor by a link that does not ask for one', () => {
    render(<Settings isOpen onClose={() => {}} initialTab="plugins" />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch it in Skills' }));
    expect(screen.getByRole('button', { name: 'Back to EML Plugins' })).toBeTruthy();
    const sections = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    fireEvent.click(sections.getByRole('button', { name: 'Data' }));
    fireEvent.click(sections.getByRole('button', { name: 'Skills' }));
    expect(screen.queryByRole('button', { name: 'Back to EML Plugins' })).toBeNull();
    fireEvent.click(sections.getByRole('button', { name: 'Data' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open the plugin in Skills' }));
    expect(screen.getByText('Skills at ccplugin:tools@market')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back to EML Plugins' })).toBeNull();
  });
});
