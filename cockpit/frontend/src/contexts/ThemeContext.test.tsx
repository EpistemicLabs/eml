// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// Light, dark or the system's choice (dark is back for the new interface, Lasse 5 Dec), on a phone too; the
// redesign's tokens (ui-v2) always.

let compact = false;
let systemDark = false;
beforeEach(() => {
  compact = false;
  systemDark = false;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767px)' ? compact : query === '(prefers-color-scheme: dark)' ? systemDark : false,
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

const html = () => document.documentElement.classList;

describe('the theme', () => {
  it('applies a stored dark choice, with the redesign\'s tokens', async () => {
    localStorage.setItem('themeMode', 'dark');
    expect(await mount()).toBe('dark:dark');
    expect(html().contains('dark')).toBe(true);
    expect(html().contains('ui-v2')).toBe(true);
  });

  it('stays light when light is chosen, even on a dark system', async () => {
    localStorage.setItem('themeMode', 'light');
    systemDark = true;
    expect(await mount()).toBe('light:light');
    expect(html().contains('dark')).toBe(false);
  });

  it('follows the system by default, on a phone-sized window too', async () => {
    systemDark = true;
    compact = true;
    expect(await mount()).toBe('system:dark');
    expect(html().contains('dark')).toBe(true);
    expect(html().contains('ui-v2')).toBe(true);
  });
});
