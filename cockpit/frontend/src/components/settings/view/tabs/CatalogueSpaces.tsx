// Settings › EML Plugins › Spaces: every plugin in every space at once, one switch per cell; a Claude Code plugin's
// server its plugin keeps off is marked Off, its reason in full as its title, like Settings › Skills' table (the way to
// Skills is on the entry's row and page). A project's server is not here: it loads only in its own project. The
// table's frame is shared with the other catalogue pages.
import type { ReactNode } from 'react';

import { offWith, onButNotLoading, ORIGIN_LABEL, pluginOff, stateIn, visibleIn, type CatalogueEntry } from '@/lib/plugin-catalogue';
import { spaceTone } from '@/lib/space-color';
import { cn } from '@/lib/utils';
import { FOCUS, Switch } from '@/shared/view/ui';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import SettingsSection from '../SettingsSection';
import SettingsSign from '../SettingsSign';
import { NOT_LOADING, PLUGIN_OFF_REASON } from './CatalogueRows';

/** A cell of the table. */
export const SPACES_CELL = 'border-b border-border py-2 pr-2.5 text-center align-middle';

/** A space's colour dot and name, as its column and its line on an entry's page show it. */
export function SpaceName({ space, children }: { space: SpaceInfo; children?: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <span aria-hidden className="size-2 flex-shrink-0 rounded-full" style={{ backgroundColor: spaceTone(space) }} />
      {space.name}
      {children}
    </span>
  );
}

/**
 * Every item by space: the items' column (`label`), then one column per space with its agent. `fit`: the table is as
 * wide as its content needs, no wider than the page, and a long name wraps; `legend`: a quiet line under it.
 */
export function SpacesTable({ title, description, label, spaces, children, fit, legend }: {
  title: string;
  description: ReactNode;
  label: string;
  spaces: SpaceInfo[];
  children: ReactNode;
  fit?: boolean;
  legend?: ReactNode;
}) {
  const head = 'border-b border-border py-2 pr-2.5 text-center align-bottom text-ui font-semibold text-(--color-v2-faint)';
  return (
    <SettingsSection title={title} description={description}>
      <div className="overflow-x-auto">
        <table className={cn('w-full border-collapse text-body', !fit && 'min-w-measure', fit && '[&_th[scope=row]]:max-w-56 [&_th[scope=row]]:min-w-28 [&_th[scope=row]]:wrap-anywhere')}>
          <thead>
            <tr>
              <th scope="col" className={cn(head, 'text-left')}>{label}</th>
              {spaces.map((space) => (
                <th key={space.id} scope="col" className={head}>
                  <span className="flex items-center justify-center gap-1.5 text-foreground">
                    <span aria-hidden className="size-2 flex-shrink-0 rounded-full" style={{ backgroundColor: spaceTone(space) }} />
                    {space.name}
                  </span>
                  <span className="block font-normal">{space.agentName ?? space.agent ?? 'No agent'}{space.shared ? ' · shared' : ''}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {legend && <p className="mt-2 max-w-measure text-ui leading-4.5 text-(--color-v2-faint)">{legend}</p>}
    </SettingsSection>
  );
}

/** A row's head: the item's name, which opens its page, and a faint note after it. */
export function SpacesRowHead({ name, note, onOpen, className }: { name: string; note: ReactNode; onOpen: () => void; className?: string }) {
  return (
    <th scope="row" className={cn(SPACES_CELL, 'sticky left-0 bg-card text-left font-medium', className)}>
      <button type="button" onClick={onOpen} className={cn('inline-flex min-h-(--target-min) items-center text-left hover:underline', FOCUS)}>{name}</button>
      <span className="font-normal text-(--color-v2-faint)"> · {note}</span>
    </th>
  );
}

/** A cell without a switch: why, in words. */
export function SpacesWordCell({ children }: { children: ReactNode }) {
  return <td className={cn(SPACES_CELL, 'text-ui text-(--color-v2-faint)')}>{children}</td>;
}

export default function CatalogueSpaces({ entries, spaces, onOpen, onSwitch, busy }: {
  entries: CatalogueEntry[];
  spaces: SpaceInfo[];
  onOpen: (entryId: string) => void;
  onSwitch: (spaceId: string, entryId: string, enabled: boolean) => void;
  busy: (spaceId: string, entryId: string) => boolean;
}) {
  return (
    <SpacesTable
      title="Plugins by space"
      description={`A plugin is all or nothing per space: switched on, a space gets every part that is on for the plugin. A red "!" means the space's Claude account does not have it yet.${spaces.some((s) => s.shared) ? ' A channel takes no messages in a shared space yet.' : ''}`}
      label="Plugin"
      spaces={spaces}
      legend={entries.some((entry) => spaces.some((space) => pluginOff(entry, space.id))) ? 'Off without a switch: its Claude Code plugin is off in that space. Its page says why and leads to the plugin in Skills.' : undefined}
    >
      {entries.filter((entry) => entry.scope.kind === 'space').map((entry) => (
        <tr key={entry.id}>
          <SpacesRowHead name={entry.name} note={ORIGIN_LABEL[entry.origin]} onOpen={() => onOpen(entry.id)} />
          {spaces.map((space) => {
            const state = stateIn(entry, space.id);
            if (!visibleIn(entry, space.id)) return <td key={space.id} className={cn(SPACES_CELL, 'text-(--color-v2-faint)')}>–</td>;
            if (entry.locked) return <SpacesWordCell key={space.id}>Always on</SpacesWordCell>;
            const off = offWith(entry, space.id);
            if (off) {
              const reason = PLUGIN_OFF_REASON[off.state];
              return <SpacesWordCell key={space.id}><span title={reason}><span aria-hidden="true">Off</span><span className="sr-only">{reason}</span></span></SpacesWordCell>;
            }
            return (
              <td key={space.id} className={SPACES_CELL}>
                <span className="inline-flex items-center gap-2">
                  {onButNotLoading(entry, space.id) && <span className="text-ui text-(--color-v2-faint)">{NOT_LOADING}</span>}
                  {state?.state === 'missing-in-account' && <SettingsSign tone="stopped" label="Missing in this account">!</SettingsSign>}
                  <Switch checked={state?.on ?? false} disabled={busy(space.id, entry.id)} onChange={(enabled) => onSwitch(space.id, entry.id, enabled)} ariaLabel={`${entry.name} in ${space.name}`} />
                </span>
              </td>
            );
          })}
        </tr>
      ))}
    </SpacesTable>
  );
}
