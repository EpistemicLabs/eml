// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { ThemeProvider } from '@/contexts/ThemeContext';

import PreferencesTab from './PreferencesTab';

// The sections that talk to the host are tested on their own.
vi.mock('./NotificationsSection', () => ({ default: () => null }));
vi.mock('./SessionLimitsRows', () => ({ default: () => null }));
vi.mock('./TimeZoneSection', () => ({ default: () => null }));

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.className = '';
  vi.unstubAllGlobals();
});

describe('Settings › Preferences › Appearance', () => {
  it('offers the theme, and picking Dark turns the cockpit dark', () => {
    render(
      <ThemeProvider>
        <PreferencesTab projectSortOrder="name" onProjectSortOrderChange={() => {}} greetOnStart onGreetOnStartChange={() => {}} />
      </ThemeProvider>,
    );
    const theme = screen.getByRole('radiogroup', { name: 'Theme' });
    expect(theme.closest('fieldset')!.disabled).toBe(false);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(screen.getByRole('radio', { name: 'Dark' }).getAttribute('aria-checked')).toBe('true');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('themeMode')).toBe('dark');
  });
});
