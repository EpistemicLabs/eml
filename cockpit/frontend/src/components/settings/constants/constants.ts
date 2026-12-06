// The cockpit's settings tab list. `keywords` feed the command palette's
// "Settings: …" entries; `blurb` is the one-liner under the section's title; `group` puts the
// sections into the nav's groups (a gap between two groups).
import type { ComponentType } from 'react';
import {
  Bot,
  Brain,
  Cpu,
  Database,
  Info,
  Puzzle,
  SlidersHorizontal,
  UserRound,
  Wrench,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import { buttonVariants, FIELD } from '@/shared/view/ui';

import type { ProjectSortOrder, SettingsMainTab } from '../types/types';

/** A small outlined button in a settings row (About, Notifications). */
export const SETTINGS_BUTTON_CLASS = buttonVariants({ variant: 'outline', size: 'sm' });
/** A small text field in a settings row; on a phone a full touch target with 16px text (no iOS zoom). */
export const SETTINGS_INPUT_CLASS = cn(FIELD, 'min-h-(--target-min) px-2 text-ui max-md:min-h-(--target-touch) max-md:text-(length:--text-field-touch)');

export type SettingsMainTabMeta = {
  id: SettingsMainTab;
  label: string;
  keywords: string;
  icon: ComponentType<{ className?: string }>;
  blurb: string;
  /** The nav's group: [Account, Agents] [Models, Spaces, EML Plugins] [Preferences] [Data, Advanced, About]. */
  group: 1 | 2 | 3 | 4;
};

export const SETTINGS_MAIN_TABS: SettingsMainTabMeta[] = [
  {
    id: 'account',
    label: 'Account',
    keywords: 'account plan free pro team subscription name profile user',
    icon: UserRound,
    blurb: 'You in this cockpit, your EML account and your plan.',
    group: 1,
  },
  {
    id: 'agents',
    label: 'Agents',
    keywords: 'agent agents identity persona profile rules always on people',
    icon: Bot,
    blurb: 'Each agent has its own brain with its persona, rules and learnings. To change any of this, ask your agent in a session.',
    group: 1,
  },
  {
    id: 'models',
    label: 'Models',
    keywords: 'models claude codex qwen openrouter endpoint api key login sign in subscription permissions version update setup-token default',
    icon: Cpu,
    blurb: 'The agent CLIs your sessions run with: sign-in, permissions and version.',
    group: 2,
  },
  {
    id: 'spaces',
    label: 'Spaces',
    keywords: 'brain spaces local token backup stats paths home folder config directory',
    icon: Brain,
    blurb: 'Each space has its own brain and never sees another space\'s brain.',
    group: 2,
  },
  {
    id: 'plugins',
    label: 'EML Plugins',
    keywords: 'plugins extensions notes worktrees worktree branch git ports localhost repository repo changes diff code files commits shell terminal console time tracking clock hours',
    icon: Puzzle,
    blurb: 'Views a pane can show, services such as Gmail, and your own MCP servers, switched on per space.',
    group: 2,
  },
  {
    id: 'preferences',
    label: 'Preferences',
    keywords: 'preferences theme appearance dark light colors font sidebar sorting project order projects time zone greeting notifications alerts done badge browser',
    icon: SlidersHorizontal,
    blurb: 'Your personal setup.',
    group: 3,
  },
  {
    id: 'data',
    label: 'Data',
    keywords: 'data import export migrate settings sessions home folder config directory backups paths',
    icon: Database,
    blurb: 'Where this cockpit keeps its files.',
    group: 4,
  },
  {
    id: 'advanced',
    label: 'Advanced',
    keywords: 'advanced debug debugging terminal fallback pty console',
    icon: Wrench,
    blurb: 'Switches for debugging the cockpit, off by default.',
    group: 4,
  },
  {
    id: 'about',
    label: 'About',
    keywords: 'about version info updates license',
    icon: Info,
    blurb: 'Versions and updates.',
    group: 4,
  },
];

export const KNOWN_MAIN_TABS: SettingsMainTab[] = SETTINGS_MAIN_TABS.map((tab) => tab.id);

export const DEFAULT_SETTINGS_TAB: SettingsMainTab = 'account';

export const DEFAULT_PROJECT_SORT_ORDER: ProjectSortOrder = 'name';
