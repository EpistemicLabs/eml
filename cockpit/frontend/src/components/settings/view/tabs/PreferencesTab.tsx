// Settings › Preferences: the user's personal setup, one group per area
// (Appearance, Time, Projects, Sessions, Temporary files, Notifications). A change is saved at once; "Saved" shows next to the
// control that changed, or what went wrong with what to do.
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';

import { LIGHT_ONLY, useTheme, type ThemeMode } from '@/contexts/ThemeContext';
import { Select, Switch } from '@/shared/view/ui';
import type { ProjectSortOrder, SavedSetting, SaveStatus } from '../../types/types';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';
import NotificationsSection from './NotificationsSection';
import SessionLimitsRows from './SessionLimitsRows';
import TempFilesSection from './TempFilesSection';
import TimeZoneSection from './TimeZoneSection';

type PreferencesTabProps = {
  projectSortOrder: ProjectSortOrder;
  onProjectSortOrderChange: (value: ProjectSortOrder) => void;
  greetOnStart: boolean;
  onGreetOnStartChange: (value: boolean) => void;
  saveStatus?: SaveStatus;
  onThemeSaved?: () => void;
  /** Close Settings: opening a session from a group leaves them. */
  onCloseSettings?: () => void;
};

const THEMES: ReadonlyArray<{ value: ThemeMode; label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const SAVE_FAILED = 'Not saved: this browser did not store it. Allow site data for the cockpit, then change it again.';

export default function PreferencesTab({
  projectSortOrder,
  onProjectSortOrderChange,
  greetOnStart,
  onGreetOnStartChange,
  saveStatus = null,
  onThemeSaved,
  onCloseSettings,
}: PreferencesTabProps) {
  const { themeMode, setThemeMode } = useTheme();
  // Off while the cockpit is light only (LIGHT_ONLY).
  const lightOnly = LIGHT_ONLY;
  /** The feedback for one setting: "Saved" while it is fresh, the error until the next change. */
  const feedback = (key: SavedSetting): ReactNode => (saveStatus?.key === key ? <SaveFeedback status={saveStatus.status} /> : null);
  const failed = (key: SavedSetting, description: string) => (saveStatus?.key === key && saveStatus.status === 'error' ? <span className="text-stopped-ink">{SAVE_FAILED}</span> : description);

  return (
    <>
      <SettingsSection title="Appearance">
        <SettingsCard divided>
          <SettingsRow
            label="Theme"
            description={failed('theme', lightOnly ? 'Light only for now' : 'Match your system, or pick light or dark')}
          >
            <fieldset disabled={lightOnly} className={lightOnly ? 'opacity-60' : 'contents'}>
              <SettingsSegmented
                value={themeMode}
                options={THEMES}
                onChange={(mode) => { setThemeMode(mode); onThemeSaved?.(); }}
                ariaLabel="Theme"
              />
            </fieldset>
            {feedback('theme')}
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <TimeZoneSection />

      <SettingsSection title="Projects">
        <SettingsCard divided>
          <SettingsRow
            label="Project order"
            description={failed('projectSortOrder', 'How projects are ordered in lists')}
            inline
          >
            {feedback('projectSortOrder')}
            <Select
              value={projectSortOrder}
              onChange={(event) => onProjectSortOrderChange(event.target.value as ProjectSortOrder)}
              aria-label="Project order"
              className="w-36"
            >
              <option value="name">Alphabetical</option>
              <option value="date">Recent Activity</option>
            </Select>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Sessions" description="Memory, quiet stop and the cap hold on the host, for every device.">
        <SettingsCard divided>
          <SettingsRow
            label="Greeting at session start"
            description={failed('greetOnStart', 'A new session opens with a short greeting and where the project stands. Sessions started with their own task stay as they are.')}
            inline
          >
            {feedback('greetOnStart')}
            <Switch
              checked={greetOnStart}
              onChange={onGreetOnStartChange}
              ariaLabel="Greeting at session start"
            />
          </SettingsRow>
          <SessionLimitsRows />
        </SettingsCard>
      </SettingsSection>

      <TempFilesSection onCloseSettings={onCloseSettings} />

      <NotificationsSection />
    </>
  );
}

/** "✓ Saved" in the faint grey for a moment, or that it was not saved. Announced either way. */
function SaveFeedback({ status }: { status: 'success' | 'error' }) {
  if (status === 'error') return <span role="alert" className="sr-only">{SAVE_FAILED}</span>;
  return (
    <span role="status" className="inline-flex items-center gap-1 text-ui text-(--color-v2-faint)">
      <Check aria-hidden className="size-3.5" />
      Saved
    </span>
  );
}
