// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// The new interface is light only: with it on screen, a stored dark choice is kept but not applied.

let compact = false;
beforeEach(() => {
  compact = false;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767px)' ? compact : false,
    addEventListener: () => {}, removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.className = '';
  vi.resetModules();
  vi.unstubAllGlobals();
});

async function mount() {
  const { ThemeProvider, useTheme } = await import('./ThemeContext');
  function Probe() {
    const { isDarkMode, themeMode } = useTheme();
    return <span data-testid="probe">{`${themeMode}:${isDarkMode ? 'dark' : 'light'}`}</span>;
  }
  render(<ThemeProvider><Probe /></ThemeProvider>);
  return screen.getByTestId('probe').textContent;
}

describe('the theme with the new interface', () => {
  it('applies dark as chosen while the new interface is off', async () => {
    localStorage.setItem('themeMode', 'dark');
    expect(await mount()).toBe('dark:dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('stays light while the new interface is on, and keeps the stored choice', async () => {
    localStorage.setItem('themeMode', 'dark');
    localStorage.setItem('cockpit-new-interface', '1');
    expect(await mount()).toBe('dark:light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(localStorage.getItem('themeMode')).toBe('dark');
  });

  it('applies dark on a phone-sized window, which keeps the old UI', async () => {
    localStorage.setItem('themeMode', 'dark');
    localStorage.setItem('cockpit-new-interface', '1');
    compact = true;
    expect(await mount()).toBe('dark:dark');
  });
});
