// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// The cockpit is light only for now: a stored dark choice is kept but not applied, on a phone too.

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

describe('the light-only theme', () => {
  it('stays light, and keeps the stored choice', async () => {
    localStorage.setItem('themeMode', 'dark');
    expect(await mount()).toBe('dark:light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(localStorage.getItem('themeMode')).toBe('dark');
  });

  it('stays light on a phone-sized window too, with the redesign\'s tokens', async () => {
    localStorage.setItem('themeMode', 'dark');
    compact = true;
    expect(await mount()).toBe('dark:light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.classList.contains('ui-v2')).toBe(true);
  });
});
