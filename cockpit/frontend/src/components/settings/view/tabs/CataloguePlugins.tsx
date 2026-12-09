// Settings › EML Plugins › Plugins: one space's plugins in groups: what needs the user, what is on, what is off
// (folded), and the servers found in its projects. A row opens the entry's page; its switch switches it in this space.
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';

import { groupEntries, type CatalogueEntry, type CatalogueSpace } from '@/lib/plugin-catalogue';
import type { PluginView } from '@/lib/plugins-admin';
import { ageOf } from '@/lib/time';
import { cn } from '@/lib/utils';
import { Button, Empty, FOCUS, Select } from '@/shared/view/ui';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import SettingsRow from '../SettingsRow';
import { SettingsPanelLine } from '../SettingsPanel';
import SettingsSection from '../SettingsSection';
import SettingsSign from '../SettingsSign';
import { EntryRow, Rows } from './CatalogueRows';

/** Whether Claude Code was asked lately, as the line under the space picker says it. */
function checkedWords(space: CatalogueSpace): string {
  const account = space.claude.kind === 'account' && space.claude.signedIn && space.claude.label ? ` Claude account: ${space.claude.label}.` : '';
  if (space.checking) return `Asking Claude Code…${account}`;
  if (space.checkedAt) return `Checked ${ageOf(space.checkedAt)}.${account}`;
  return `Claude Code could not be asked.${account}`;
}

const needsLabel = (count: number) => (count === 1 ? '1 needs you' : `${count} need you`);

export default function CataloguePlugins({ entries, plugins, space, spaces, catalogueSpaces, onPick, onOpen, onAdd, onSwitch, busy, onCheck, checking, filtered, onShowAll }: {
  entries: CatalogueEntry[];
  plugins: PluginView[];
  space: SpaceInfo;
  spaces: SpaceInfo[];
  catalogueSpaces: CatalogueSpace[];
  onPick: (spaceId: string) => void;
  onOpen: (entryId: string) => void;
  onAdd: () => void;
  onSwitch: (spaceId: string, entryId: string, enabled: boolean) => void;
  busy: (spaceId: string, entryId: string) => boolean;
  onCheck: (spaceId: string) => void;
  checking: boolean;
  filtered: boolean;
  onShowAll: () => void;
}) {
  const [open, setOpen] = useState({ off: false, found: true });
  const claudeSpace = catalogueSpaces.find((s) => s.id === space.id);
  const groups = claudeSpace ? groupEntries(entries, claudeSpace) : null;
  const row = (entry: CatalogueEntry) => (
    <EntryRow
      key={entry.id}
      entry={entry}
      plugin={entry.id.startsWith('plugin:') ? plugins.find((p) => `plugin:${p.id}` === entry.id) : undefined}
      spaceId={space.id}
      spaceName={space.name}
      onOpen={onOpen}
      onSwitch={(entryId, enabled) => onSwitch(space.id, entryId, enabled)}
      busy={busy(space.id, entry.id)}
    />
  );
  const fold = (key: 'off' | 'found', label: string, hint: string) => (
    <>
      <button
        type="button"
        aria-expanded={open[key] || (key === 'off' && filtered)}
        onClick={() => setOpen({ ...open, [key]: !open[key] })}
        className={cn('inline-flex min-h-(--target-min) items-center gap-1 text-ui font-semibold text-(--color-v2-faint) hover:text-foreground', FOCUS)}
      >
        {open[key] || (key === 'off' && filtered) ? <ChevronDown className="size-3.5" aria-hidden="true" /> : <ChevronRight className="size-3.5" aria-hidden="true" />}
        {label}
      </button>
      <span className="font-normal">{hint}</span>
    </>
  );
  const offOpen = open.off || filtered;

  return (
    <>
      <SettingsRow label="Space" description={claudeSpace ? checkedWords(claudeSpace) : undefined} inline>
        <Select aria-label="Space" value={space.id} onChange={(e) => onPick(e.target.value)}>
          {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <Button variant="ghost" size="sm" onClick={() => onCheck(space.id)} disabled={checking || claudeSpace?.checking}>Check again</Button>
        <Button size="sm" onClick={onAdd}>Add plugin</Button>
      </SettingsRow>
      {filtered && (
        <p className="text-ui text-muted-foreground">
          Showing the imported custom MCP plugins ({entries.length}).{' '}
          <button type="button" onClick={onShowAll} className={cn('min-h-(--target-min) text-foreground underline underline-offset-2', FOCUS)}>Show all</button>
        </p>
      )}
      {groups && claudeSpace && (
        <>
          {groups.claudeSide && (
            <SettingsSection title="Claude side">
              <Rows>
                <SettingsPanelLine
                  label={`Not available on ${groups.claudeSide === 'token' ? 'a setup token' : 'an API endpoint'}`}
                  note={`${space.name} runs Claude Code on ${groups.claudeSide === 'token' ? 'a setup token' : 'an API endpoint'}. claude.ai connectors and Claude Code plugins do not load there. Servers added with claude mcp add still do, and so do cockpit plugins. To use connectors, give ${space.name} a browser sign-in under Settings › Spaces.`}
                />
              </Rows>
            </SettingsSection>
          )}
          {groups.needsCount > 0 && (
            <SettingsSection title={<>Needs you <SettingsSign tone="you" label={needsLabel(groups.needsCount)}>{groups.needsCount}</SettingsSign></>}>
              <Rows>
                {groups.claudeSignedOut && (
                  <SettingsPanelLine
                    label={<span className="flex items-center gap-2"><SettingsSign tone="stopped" label="Claude Code signed out">!</SettingsSign>Claude Code is signed out for {space.name}</span>}
                    note={`${space.name}'s connectors and Claude Code plugins cannot be read until it is signed in. Sign in under Settings › Spaces. Nothing you switched on is lost.`}
                  />
                )}
                {groups.needs.map(row)}
              </Rows>
            </SettingsSection>
          )}
          <SettingsSection title={`On in ${space.name}`}>
            {groups.on.length > 0
              ? <Rows>{groups.on.map(row)}</Rows>
              : <Empty>Nothing is on for {space.name} yet. Open Off below and switch one on, or use Add plugin.</Empty>}
          </SettingsSection>
          <SettingsSection title={fold('off', 'Off', `${groups.off.length} available`)}>
            {offOpen && (groups.off.length > 0 ? <Rows>{groups.off.map(row)}</Rows> : <Empty>Everything available is already on.</Empty>)}
          </SettingsSection>
          <SettingsSection title={fold('found', 'Found in projects', groups.found.length > 0 ? `${groups.found.length} · each loads only in its own project` : 'none')}>
            {open.found && (groups.found.length > 0
              ? <Rows>{groups.found.map(row)}</Rows>
              : <Empty>No project of {space.name} defines its own servers. If one does, it shows here, switched on, and loads only in that project.</Empty>)}
          </SettingsSection>
        </>
      )}
      <p className="max-w-measure text-ui leading-4.5 text-(--color-v2-faint)">
        Each space starts its sessions with exactly the plugins switched on for it; a running session keeps what it started with. Sending always goes through the channel bridge; a plugin's tools for a task woken by messages only read and look up.
      </p>
    </>
  );
}
