// Settings › EML Plugins › Spaces: every plugin in every space at once, one switch per cell. A project's server is
// not here: it loads only in its own project.
import { onButNotLoading, ORIGIN_LABEL, stateIn, visibleIn, type CatalogueEntry } from '@/lib/plugin-catalogue';
import { spaceTone } from '@/lib/space-color';
import { cn } from '@/lib/utils';
import { FOCUS, Switch } from '@/shared/view/ui';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import SettingsSection from '../SettingsSection';
import SettingsSign from '../SettingsSign';
import { NOT_LOADING } from './CatalogueRows';

export default function CatalogueSpaces({ entries, spaces, onOpen, onSwitch, busy }: {
  entries: CatalogueEntry[];
  spaces: SpaceInfo[];
  onOpen: (entryId: string) => void;
  onSwitch: (spaceId: string, entryId: string, enabled: boolean) => void;
  busy: (spaceId: string, entryId: string) => boolean;
}) {
  const cell = 'border-b border-border py-2 pr-2.5 text-center align-middle';
  const head = 'border-b border-border py-2 pr-2.5 text-center align-bottom text-ui font-semibold text-(--color-v2-faint)';
  return (
    <SettingsSection
      title="Plugins by space"
      description={`A plugin is all or nothing per space: switched on, a space gets every part that is on for the plugin. A red "!" means the space's Claude account does not have it yet.${spaces.some((s) => s.shared) ? ' A channel takes no messages in a shared space yet.' : ''}`}
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-measure border-collapse text-body">
          <thead>
            <tr>
              <th scope="col" className={cn(head, 'text-left')}>Plugin</th>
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
          <tbody>
            {entries.filter((entry) => entry.scope.kind === 'space').map((entry) => (
              <tr key={entry.id}>
                <th scope="row" className={cn(cell, 'sticky left-0 bg-card text-left font-medium')}>
                  <button type="button" onClick={() => onOpen(entry.id)} className={cn('inline-flex min-h-(--target-min) items-center text-left hover:underline', FOCUS)}>{entry.name}</button>
                  <span className="font-normal text-(--color-v2-faint)"> · {ORIGIN_LABEL[entry.origin]}</span>
                </th>
                {spaces.map((space) => {
                  const state = stateIn(entry, space.id);
                  if (!visibleIn(entry, space.id)) return <td key={space.id} className={cn(cell, 'text-(--color-v2-faint)')}>–</td>;
                  if (entry.locked) return <td key={space.id} className={cn(cell, 'text-ui text-(--color-v2-faint)')}>Always on</td>;
                  return (
                    <td key={space.id} className={cell}>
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
          </tbody>
        </table>
      </div>
    </SettingsSection>
  );
}
