// Small pieces Settings › Skills shares between its views: a skill's tile, where it comes from in words, and its
// switch in a space or why it has none.
import { BookOpen, Cloud, Download, Folder, type LucideIcon } from 'lucide-react';

import { namesInWords } from '@/lib/runtime-migration';
import { cellWords, GROUP_LABEL, switchable, type SkillEntry, type SkillGroup } from '@/lib/skill-catalogue';
import { Switch } from '@/shared/view/ui';

import { IconTile } from './PluginShared';

/** The tiles mean what they mean on the plugin page: claude.ai a cloud, Claude Code's plugins a download, a project a folder. */
const GROUP_ICON: Record<SkillGroup, LucideIcon> = { eml: BookOpen, library: BookOpen, synced: Cloud, ccplugin: Download, project: Folder };

export function SkillIcon({ entry, small }: { entry: SkillEntry; small?: boolean }) {
  return <IconTile icon={GROUP_ICON[entry.group]} small={small} />;
}

/** Where a skill comes from, as its row and its page's header say it. */
export function sourceWords(entry: SkillEntry, entries: SkillEntry[]): string {
  switch (entry.group) {
    case 'eml': return 'EML';
    case 'library': return 'Library';
    case 'synced': return 'claude.ai';
    case 'ccplugin':
      if (entry.parent) return `In ${entries.find((e) => e.id === entry.parent)?.name ?? 'its plugin'}`;
      return entry.onlyInProjects.length > 0 ? `Claude Code plugin, in ${namesInWords(entry.onlyInProjects)}` : 'Claude Code plugin';
    case 'project': return `Only in ${entry.project?.name ?? 'its project'}`;
  }
}

/**
 * Where a skill comes from, where its group's title does not say it already: a plugin's skill names its plugin, a
 * project's skill its project; null for the others.
 */
export const sourceBeyondGroup = (entry: SkillEntry, entries: SkillEntry[]): string | null =>
  entry.parent || entry.group === 'project' ? sourceWords(entry, entries) : null;

/** A skill's name as its switch says it: a project's skill says its project, as a library skill may have its name. */
const baseName = (entry: SkillEntry): string => (entry.project ? `${entry.name} of ${entry.project.name}` : entry.name);

/**
 * A switch's name: the skill's, with its source in brackets where another skill of the catalogue (`entries`) has the
 * same name, so "pdf (claude.ai)" and "pdf (Library)" can be told apart without seeing the row.
 */
export function switchName(entry: SkillEntry, entries: SkillEntry[]): string {
  const name = baseName(entry);
  if (!entries.some((other) => other.id !== entry.id && baseName(other) === name)) return name;
  const plugin = entry.parent ? entries.find((other) => other.id === entry.parent)?.name : undefined;
  return `${name} (${plugin ?? GROUP_LABEL[entry.group]})`;
}

/** A skill's switch in a space, or why it has none there, in words. */
export function SkillControl({ entry, entries, spaceId, spaceName, busy, onSwitch }: {
  entry: SkillEntry;
  /** Every skill: a switch's name says its source where another has its name. */
  entries: SkillEntry[];
  spaceId: string;
  spaceName: string;
  busy: boolean;
  onSwitch: (enabled: boolean) => void;
}) {
  const state = entry.spaces[spaceId];
  if (state === undefined) return <span className="text-ui text-(--color-v2-faint)">–</span>;
  if (!switchable(entry, state)) return <span className="text-ui text-(--color-v2-faint)">{cellWords(entry, state)}</span>;
  return <Switch checked={state === 'on'} disabled={busy} onChange={onSwitch} ariaLabel={`${switchName(entry, entries)} in ${spaceName}`} />;
}

/** The quiet line every view of the page ends with: when a switch takes effect. */
export const APPLIES_TO_NEW_SESSIONS = 'A switch applies to the space\'s next session; a running session keeps the skills it started with until you restart it.';
