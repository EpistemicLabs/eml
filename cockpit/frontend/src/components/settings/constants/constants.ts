// The cockpit's settings tab list. `keywords` feed the command palette's
// "Settings: …" entries; `blurb` is the one-liner under the section's title; `group` puts the
// sections into the nav's groups (a gap between two groups).
import type { ComponentType } from 'react';
import {
  BookOpen,
  Bot,
  Brain,
  Database,
  Info,
  KeyRound,
  LifeBuoy,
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
  /** The nav's group: [Account] [Spaces, Subscriptions & APIs, Agents, EML Plugins, Skills] [Preferences] [Data, Advanced, About],
   * and Help on its own at the nav's foot (5). */
  group: 1 | 2 | 3 | 4 | 5;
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
    id: 'spaces',
    label: 'Spaces',
    keywords: 'brain spaces local token backup stats paths home folder config directory permissions ask risky actions chrome codex network reasoning effort starts with default cli',
    icon: Brain,
    blurb: 'Where your work lives. Each space has its own brain, one agent, what it runs on and what its sessions may do.',
    group: 2,
  },
  {
    id: 'subscriptions',
    label: 'Subscriptions & APIs',
    keywords: 'subscriptions apis models claude codex qwen chatgpt openrouter endpoint api key login sign in subscription setup-token token',
    icon: KeyRound,
    blurb: 'What your spaces run on: one Claude Code, one Codex and one Qwen Code subscription each. Sign in once per subscription; a space that switches keeps its chats.',
    group: 2,
  },
  {
    id: 'agents',
    label: 'Agents',
    keywords: 'agent agents identity persona profile rules always on people',
    icon: Bot,
    blurb: 'Who works in your spaces: each agent\'s persona, rules and what it knows about people, from its own brain. To change them, ask the agent in a session.',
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
    id: 'skills',
    label: 'Skills',
    keywords: 'skills skill library slash commands claude.ai synced claude code plugins project skills switch per space new spaces check again',
    icon: BookOpen,
    blurb: 'What your agents know how to do: the library\'s skills, claude.ai\'s, the Claude Code plugins\' and the projects\', switched on per space.',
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
    keywords: 'about version info updates license claude code codex qwen cli check now reasoning effort sandbox network',
    icon: Info,
    blurb: 'Versions and updates, of the cockpit and of the agent CLIs it runs.',
    group: 4,
  },
  {
    id: 'help',
    label: 'Help',
    keywords: 'help support question problem contact ask makers feedback bug',
    icon: LifeBuoy,
    blurb: 'Ask the makers of EML for help.',
    group: 5,
  },
];

export const KNOWN_MAIN_TABS: SettingsMainTab[] = SETTINGS_MAIN_TABS.map((tab) => tab.id);

export const DEFAULT_SETTINGS_TAB: SettingsMainTab = 'account';

export const DEFAULT_PROJECT_SORT_ORDER: ProjectSortOrder = 'name';
