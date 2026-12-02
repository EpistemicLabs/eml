// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

// Settings › Preferences › New interface: switching stores the choice, shows a short notice and
// reloads; while the new interface is on, the Theme choice is locked to light.

const fx = vi.hoisted(() => ({ reloads: 0 }));
vi.mock('@/stores/useNewInterfaceStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  reloadForNewInterface: () => { fx.reloads++; },
}));

beforeEach(() => {
  fx.reloads = 0;
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.resetModules(); vi.unstubAllGlobals(); });

describe('the New interface row', () => {
  it('is off by default; switching it on stores it, says the cockpit reloads, and reloads', async () => {
    const { NewInterfaceRow } = await import('./NewInterfaceRow');
    render(<NewInterfaceRow />);
    const toggle = screen.getByRole('switch', { name: 'New interface' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    expect(localStorage.getItem('cockpit-new-interface')).toBe('1');
    expect(screen.getByText('Reloading the cockpit…')).toBeTruthy();
    expect(fx.reloads).toBe(1);
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
  });

  it('locks the Theme choice in Preferences while the new interface is on', async () => {
    localStorage.setItem('cockpit-new-interface', '1');
    const { ThemeProvider } = await import('@/contexts/ThemeContext');
    const { default: PreferencesTab } = await import('@/components/settings/view/tabs/PreferencesTab');
    render(
      <ThemeProvider>
        <PreferencesTab projectSortOrder="name" onProjectSortOrderChange={() => {}} greetOnStart={false} onGreetOnStartChange={() => {}} />
      </ThemeProvider>,
    );
    expect(screen.getByText('The new interface is light only for now')).toBeTruthy();
    for (const radio of screen.getAllByRole('radio')) expect((radio as HTMLButtonElement).matches(':disabled')).toBe(true);
  });
});
