// Settings tabs: Account · Spaces · Subscriptions & APIs · Agents · EML Plugins · Skills · Preferences ·
// Data · Advanced · About.
export type SettingsMainTab =
  | 'account'
  | 'subscriptions'
  | 'agents'
  | 'spaces'
  | 'preferences'
  | 'plugins'
  | 'skills'
  | 'data'
  | 'advanced'
  | 'about'
  | 'help';

export type ProjectSortOrder = 'name' | 'date';
/** The Preferences settings that show "Saved" next to themselves. */
export type SavedSetting = 'theme' | 'projectSortOrder' | 'greetOnStart';
export type SaveStatus = { key: SavedSetting; status: 'success' | 'error' } | null;

export type SettingsProps = {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: string;
};

/** "Do you like EML?" was put away with ×: when last, and how often (lib/referral.ts likePromptDue). */
export type LikePromptDismissal = { dismissedAt: string; dismissCount: number };

/** What the cockpit persists client-side (localStorage `cockpit-settings`). */
export type CockpitSettings = {
  projectSortOrder: ProjectSortOrder;
  /** A plain new session opens with a greeting and the project's state (default on). */
  greetOnStart: boolean;
  likePrompt?: LikePromptDismissal;
  lastUpdated?: string;
};
