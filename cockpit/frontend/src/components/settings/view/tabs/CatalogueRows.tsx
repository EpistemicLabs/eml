// The pieces the catalogue pages build their lists from: an entry's tile, a row with its switch beside it, and the
// flat group of rows between hairlines.
import { ChevronDown, ChevronRight, Cloud, Download, Folder, Plug, SquareTerminal, type LucideIcon } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';

import { offWith, onButNotLoading, ORIGIN_LABEL, stateIn, type CatalogueEntry, type CatalogueSpace, type PluginOffState } from '@/lib/plugin-catalogue';
import { OFF_IN_CLAUDE_CODE } from '@/lib/skill-catalogue';
import type { PluginView } from '@/lib/plugins-admin';
import { ageOf } from '@/lib/time';
import { cn } from '@/lib/utils';
import { FOCUS, LINK, Switch } from '@/shared/view/ui';

import { useSettingsNav } from '../SettingsNav';
import SettingsSign from '../SettingsSign';
import { IconTile, PART_WORD, PluginIcon, partsInWords } from './PluginShared';

const ORIGIN_ICON: Partial<Record<CatalogueEntry['origin'], LucideIcon>> = {
  connector: Cloud,
  'claude-plugin': Download,
  'claude-server': SquareTerminal,
  project: Folder,
};

/** The entry's icon on a muted tile: a cockpit plugin's own, else its origin's; `small` beside a title. */
export function EntryIcon({ entry, plugin, small }: { entry: CatalogueEntry; plugin?: PluginView; small?: boolean }) {
  if (plugin) return <PluginIcon plugin={plugin} small={small} />;
  return <IconTile icon={ORIGIN_ICON[entry.origin] ?? Plug} small={small} />;
}

/** The entry's parts in words; a cockpit plugin says which part is off. */
export const entryParts = (entry: CatalogueEntry, plugin?: PluginView): string =>
  plugin ? partsInWords(plugin) : entry.parts.map((part) => PART_WORD[part]).join(', ');

/** What stops an entry from working in a space, in words; null when nothing does. */
export function problemWords(entry: CatalogueEntry, spaceId: string): string | null {
  const state = stateIn(entry, spaceId)?.state;
  if (state === 'needs-sign-in') return 'Needs sign-in';
  if (state === 'missing-in-account') return 'Missing in this account';
  return null;
}

/** The muted note of an entry that is on in a space whose Claude Code cannot load it. */
export const NOT_LOADING = 'Does not load here';

/**
 * A Claude Code plugin's server its plugin keeps off, which has no switch there: switched off in Settings › Skills, or
 * left off by the space's Claude folder (the words Settings › Skills uses for that plugin).
 */
export const PLUGIN_OFF_WORDS: Record<PluginOffState, string> = { 'plugin-off': 'Plugin off', 'off-in-claude-code': OFF_IN_CLAUDE_CODE };

/** The same in full, where only a short mark shows (the Spaces table's cell). */
export const PLUGIN_OFF_REASON: Record<PluginOffState, string> = {
  'plugin-off': 'Plugin off: its Claude Code plugin is switched off in this space, in Skills',
  'off-in-claude-code': 'Off in Claude Code: the space\'s Claude folder does not enable its plugin',
};

/** Why a Claude Code plugin's server has no switch in a space, in words; null where its plugin does not keep it off. */
export function pluginOffWords(entry: CatalogueEntry, spaceId: string): string | null {
  const off = offWith(entry, spaceId);
  return off ? PLUGIN_OFF_WORDS[off.state] : null;
}

/**
 * The way to the page in Settings › Skills of the Claude Code plugin that keeps an entry off in a space: to switch it
 * there, or, where the space's Claude folder leaves it off and Skills has no switch either, to see why; that page goes
 * back here ("‹ EML Plugins"). None outside the window or where no plugin keeps it off.
 */
export function SwitchInSkills({ entry, spaceId, spaceName }: {
  entry: CatalogueEntry;
  spaceId: string;
  /** Where the page lists several spaces: the space, which its name says too. */
  spaceName?: string;
}) {
  const nav = useSettingsNav();
  const off = offWith(entry, spaceId);
  if (!nav || !off) return null;
  const label = off.state === 'plugin-off' ? 'Switch it in Skills' : 'See it in Skills';
  // Its name starts with what it shows, then says which plugin (and space) "it" is.
  return (
    <button type="button" className={LINK} aria-label={`${label}: ${off.plugin}${spaceName ? ` in ${spaceName}` : ''}`} onClick={() => nav('skills', { item: `ccplugin:${off.plugin}` }, { back: true })}>
      {label}
    </button>
  );
}

/** Whether Claude Code was asked lately, as the line under the space picker says it. */
export function checkedWords(space: CatalogueSpace): string {
  const account = space.claude.kind === 'account' && space.claude.signedIn && space.claude.label ? ` Claude account: ${space.claude.label}.` : '';
  if (space.checking) return `Asking Claude Code…${account}`;
  if (space.checkedAt) return `Checked ${ageOf(space.checkedAt)}.${account}`;
  return `Claude Code could not be asked.${account}`;
}

/** A folded group's title: a toggle with its label, and a hint of what it holds beside it. */
export function FoldTitle({ open, onToggle, label, hint }: { open: boolean; onToggle: () => void; label: string; hint: string }) {
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn('inline-flex min-h-(--target-min) items-center gap-1 text-ui font-semibold text-(--color-v2-faint) hover:text-foreground', FOCUS)}
      >
        {open ? <ChevronDown className="size-3.5" aria-hidden="true" /> : <ChevronRight className="size-3.5" aria-hidden="true" />}
        {label}
      </button>
      <span className="font-normal">{hint}</span>
    </>
  );
}

/** A group's rows between hairlines, no box. */
export function Rows({ children }: { children: ReactNode }) {
  return <div className="flex flex-col border-t border-border *:border-b *:border-border">{children}</div>;
}

/**
 * One row of a catalogue: tile, name, a sign beside it, and under the name its pieces joined by " · ". The whole row
 * opens the item's page; the control beside it (a switch, or why there is none) does not.
 */
export function CatalogueRow({ icon, name, sign, pieces, control, onOpen }: {
  icon: ReactNode;
  name: string;
  sign?: ReactNode;
  pieces: ReactNode[];
  control: ReactNode;
  onOpen: () => void;
}) {
  return (
    <div className="relative flex items-center gap-3 py-2.5">
      <button type="button" onClick={onOpen} className={cn('group flex min-w-0 flex-1 items-center gap-3 text-left after:absolute after:inset-0', FOCUS)}>
        {icon}
        <span className="flex min-w-0 flex-col">
          <span className="flex items-center gap-2 text-body font-medium text-foreground group-hover:underline group-hover:underline-offset-2">
            <span className="truncate">{name}</span>
            {sign}
          </span>
          <span className="text-ui leading-4.5 text-(--color-v2-faint)">
            {pieces.map((piece, index) => <Fragment key={index}>{index > 0 && ' · '}{piece}</Fragment>)}
          </span>
        </span>
      </button>
      <span className="relative flex shrink-0 items-center">{control}</span>
    </div>
  );
}

/**
 * One entry in a space: tile, name, a red sign for a problem, and under the name its origin, parts and what is wrong.
 * The whole row opens the entry's page; the switch beside it does not. A Claude Code plugin's server whose plugin is off
 * has the way to the plugin's switch instead.
 */
export function EntryRow({ entry, plugin, spaceId, spaceName, onOpen, onSwitch, busy }: {
  entry: CatalogueEntry;
  plugin?: PluginView;
  spaceId: string;
  spaceName: string;
  onOpen: (entryId: string) => void;
  onSwitch: (entryId: string, enabled: boolean) => void;
  busy: boolean;
}) {
  const problem = problemWords(entry, spaceId);
  const first = entry.scope.kind === 'project' ? `Only in ${entry.scope.projectName}` : ORIGIN_LABEL[entry.origin];
  const off = pluginOffWords(entry, spaceId);
  const pieces: ReactNode[] = [
    first, entryParts(entry, plugin), ...(problem ? [<span key="problem" className="text-stopped-ink">{problem}</span>] : []),
    ...(onButNotLoading(entry, spaceId) ? [NOT_LOADING] : []), ...(off ? [off] : []),
  ];
  return (
    <CatalogueRow
      icon={<EntryIcon entry={entry} plugin={plugin} />}
      name={entry.name}
      sign={problem && <SettingsSign tone="stopped" label={problem}>!</SettingsSign>}
      pieces={pieces}
      onOpen={() => onOpen(entry.id)}
      control={entry.locked
        ? <span className="text-ui text-(--color-v2-faint)">Always on</span>
        : off ? <SwitchInSkills entry={entry} spaceId={spaceId} />
        : <Switch checked={stateIn(entry, spaceId)?.on ?? false} disabled={busy} onChange={(enabled) => onSwitch(entry.id, enabled)} ariaLabel={`${entry.name} in ${spaceName}`} />}
    />
  );
}
