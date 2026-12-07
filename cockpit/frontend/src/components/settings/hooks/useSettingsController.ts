// Kept: tab normalisation on open, the "saved" flash, now for the one setting that changed (Preferences shows it next
// to that control) and cleared after --duration-feedback.
// Every change is written when it is made (a toggle, a select — nothing to
// debounce). Trimmed: provider permissions/login, notification
// preferences over HTTP, code-editor state — the cockpit persists one small
// client-side blob (see utils/settingsStorage.ts).
import { useCallback, useEffect, useState } from 'react';

import { durationMs } from '@/lib/time';

import { DEFAULT_SETTINGS_TAB, KNOWN_MAIN_TABS } from '../constants/constants';
import type { ProjectSortOrder, SavedSetting, SaveStatus, SettingsMainTab } from '../types/types';
import { readSettings, writeSettings } from '../utils/settingsStorage';

type UseSettingsControllerArgs = {
  isOpen: boolean;
  initialTab: string;
};

const normalizeMainTab = (tab: string): SettingsMainTab => {
  // Older callers say "appearance", "theme" or "notifications" — all live in Preferences now.
  if (tab === 'appearance' || tab === 'theme' || tab === 'notifications') return 'preferences';
  // Models became Subscriptions & APIs.
  if (tab === 'models') return 'subscriptions';
  return KNOWN_MAIN_TABS.includes(tab as SettingsMainTab) ? (tab as SettingsMainTab) : DEFAULT_SETTINGS_TAB;
};

export function useSettingsController({ isOpen, initialTab }: UseSettingsControllerArgs) {
  const [activeTab, setActiveTab] = useState<SettingsMainTab>(() => normalizeMainTab(initialTab));
  const [saveStatus, setSaveStatus] = useState<SaveStatus>(null);
  const [projectSortOrder, setProjectSortOrder] = useState<ProjectSortOrder>(() => readSettings().projectSortOrder);
  const [greetOnStart, setGreetOnStart] = useState<boolean>(() => readSettings().greetOnStart);

  const loadSettings = useCallback(() => {
    const settings = readSettings();
    setProjectSortOrder(settings.projectSortOrder);
    setGreetOnStart(settings.greetOnStart);
  }, []);

  // Write one change at once. The debounced auto-save this replaces skipped
  // the first change after opening as "the load", so a first toggle was shown
  // but never stored.
  const save = useCallback((key: SavedSetting, patch: Parameters<typeof writeSettings>[0]) => {
    try {
      writeSettings(patch);
      setSaveStatus({ key, status: 'success' });
    } catch (error) {
      console.error('Error saving settings:', error);
      setSaveStatus({ key, status: 'error' });
    }
  }, []);

  const changeProjectSortOrder = useCallback((value: ProjectSortOrder) => {
    setProjectSortOrder(value);
    save('projectSortOrder', { projectSortOrder: value });
  }, [save]);

  const changeGreetOnStart = useCallback((value: boolean) => {
    setGreetOnStart(value);
    save('greetOnStart', { greetOnStart: value });
  }, [save]);

  /** A setting saved elsewhere (the theme, by ThemeContext): its "Saved" shows all the same. */
  const noteSaved = useCallback((key: SavedSetting) => setSaveStatus({ key, status: 'success' }), []);

  // Re-sync tab + values every time the modal opens.
  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(normalizeMainTab(initialTab));
    loadSettings();
  }, [initialTab, isOpen, loadSettings]);

  // Clear the "Saved" flash after --duration-feedback; an error stays until the next change.
  useEffect(() => {
    if (saveStatus?.status !== 'success') return;
    const timer = window.setTimeout(() => setSaveStatus(null), durationMs('--duration-feedback'));
    return () => window.clearTimeout(timer);
  }, [saveStatus]);

  return {
    activeTab,
    setActiveTab,
    saveStatus,
    noteSaved,
    projectSortOrder,
    setProjectSortOrder: changeProjectSortOrder,
    greetOnStart,
    setGreetOnStart: changeGreetOnStart,
  };
}
