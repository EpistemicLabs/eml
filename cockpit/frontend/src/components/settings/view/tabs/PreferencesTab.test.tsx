// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { ThemeProvider } from '@/contexts/ThemeContext';

import PreferencesTab from './PreferencesTab';

// The sections that talk to the host are tested on their own.
vi.mock('./NotificationsSection', () => ({ default: () => null }));
vi.mock('./SessionLimitsRows', () => ({ default: () => null }));
vi.mock('./TempFilesSection', () => ({ default: () => null }));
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

describe('Settings › Preferences › saved', () => {
  const renderTab = (props: Partial<Parameters<typeof PreferencesTab>[0]> = {}) => render(
    <ThemeProvider>
      <PreferencesTab projectSortOrder="name" onProjectSortOrderChange={() => {}} greetOnStart onGreetOnStartChange={() => {}} {...props} />
    </ThemeProvider>,
  );

  it('says "Saved" next to the setting that changed, and only there', () => {
    renderTab({ saveStatus: { key: 'projectSortOrder', status: 'success' } });
    const saved = screen.getByRole('status');
    expect(saved.textContent).toBe('Saved');
    expect(saved.parentElement!.querySelector('select[aria-label="Project order"]')).toBeTruthy();
  });

  it('says what to do when a setting was not saved', () => {
    renderTab({ saveStatus: { key: 'greetOnStart', status: 'error' } });
    expect(screen.getAllByText(/Not saved: this browser did not store it\. Allow site data for the cockpit, then change it again\./).length).toBeGreaterThan(0);
  });

  it('reports a theme change so its "Saved" shows', () => {
    const onThemeSaved = vi.fn();
    renderTab({ onThemeSaved });
    fireEvent.click(screen.getByRole('radio', { name: 'Light' }));
    expect(onThemeSaved).toHaveBeenCalledTimes(1);
  });

  it('orders projects under Projects › Project order', () => {
    renderTab();
    expect(screen.getByText('Project order')).toBeTruthy();
    expect(screen.getByText('How projects are ordered in lists')).toBeTruthy();
  });
});
