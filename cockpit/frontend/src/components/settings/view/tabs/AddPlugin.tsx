// Settings › EML Plugins › Add plugin: three places to add from, and whatever is added is on in the space picked.
// The cockpit's own list, a server of your own, and what your Claude accounts and projects hold that is not on yet.
import { useState } from 'react';

import { loadsIn, ORIGIN_LABEL, stateIn, visibleIn, useSetEntry, type CatalogueEntry, type CatalogueSpace, type Origin } from '@/lib/plugin-catalogue';
import type { PluginView } from '@/lib/plugins-admin';
import { Button, Empty, Select, Switch } from '@/shared/view/ui';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';
import { useSettingsSubPage } from '../SettingsSubPage';
import AddCustomMcp from './AddCustomMcp';
import { checkedWords, entryParts, EntryIcon, Rows } from './CatalogueRows';

type Source = 'list' | 'own' | 'found';

const SOURCES: Array<{ value: Source; label: string }> = [
  { value: 'list', label: 'From the list' },
  { value: 'own', label: 'Your own server' },
  { value: 'found', label: 'From your accounts and projects' },
];

/** The cockpit's own plugins: ones that ship with it or come from the community. */
const LISTED: Origin[] = ['official', 'community', 'dev'];
/** What Claude Code and the projects bring. */
const FOUND: Origin[] = ['connector', 'claude-plugin', 'claude-server', 'project'];

export default function AddPlugin({ entries, plugins, spaces, catalogueSpaces, spaceId, onBack, onAdded }: {
  entries: CatalogueEntry[];
  plugins: PluginView[];
  spaces: SpaceInfo[];
  catalogueSpaces: CatalogueSpace[];
  /** The space the list was showing: where the plugin is added unless another is picked. */
  spaceId: string;
  onBack: () => void;
  /** The entry that was added, on in the picked space. */
  onAdded: (entryId: string) => void;
}) {
  const [source, setSource] = useState<Source>('list');
  const [picked, setPicked] = useState(spaceId);
  /** What this visit switched on, kept in the list so its switch can still be undone. */
  const [switchedOn, setSwitchedOn] = useState<string[]>([]);
  const setEntry = useSetEntry();
  const space = spaces.find((s) => s.id === picked) ?? spaces[0];
  useSettingsSubPage({
    key: 'add-plugin',
    title: 'Add plugin',
    blurb: 'It is added on in the space you pick. Switch it on for more spaces afterwards.',
    back: 'EML Plugins',
    onBack,
  });
  if (!space) return <Empty>No space yet.</Empty>;
  const claudeSpace = catalogueSpaces.find((s) => s.id === space.id);
  const off = (entry: CatalogueEntry) => loadsIn(entry, space.id) && !stateIn(entry, space.id)?.on;
  const listed = entries.filter((entry) => LISTED.includes(entry.origin) && off(entry));
  const found = entries.filter((entry) => FOUND.includes(entry.origin) && (off(entry) || (switchedOn.includes(`${space.id}:${entry.id}`) && visibleIn(entry, space.id))));

  return (
    <>
      <SettingsRow label="Add to" inline>
        <Select aria-label="Add to" value={space.id} onChange={(e) => setPicked(e.target.value)}>
          {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
      </SettingsRow>
      <SettingsSegmented value={source} options={SOURCES} onChange={setSource} ariaLabel="Where from" />
      {source === 'list' && (
        <SettingsSection title={`Add to ${space.name}`}>
          {listed.length > 0 ? (
            <Rows>
              {listed.map((entry) => {
                const plugin = plugins.find((p) => `plugin:${p.id}` === entry.id);
                return (
                  <div key={entry.id} className="flex items-center gap-3 py-2.5">
                    <EntryIcon entry={entry} plugin={plugin} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-body font-medium text-foreground">{entry.name}</span>
                      <span className="text-ui leading-4.5 text-(--color-v2-faint)">{ORIGIN_LABEL[entry.origin]} · {plugin?.description || entryParts(entry, plugin)}</span>
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Add ${entry.name}`}
                      disabled={setEntry.isPending}
                      onClick={() => setEntry.mutate({ space: space.id, entry: entry.id, enabled: true }, { onSuccess: () => onAdded(entry.id) })}
                    >
                      Add
                    </Button>
                  </div>
                );
              })}
            </Rows>
          ) : <Empty>Everything the cockpit ships with is already on in {space.name}.</Empty>}
        </SettingsSection>
      )}
      {source === 'own' && <AddCustomMcp spaceId={space.id} onAdded={(id) => onAdded(`plugin:${id}`)} />}
      {source === 'found' && (
        <SettingsSection
          title={`Add to ${space.name}`}
          description={`Found by asking Claude Code for ${space.name}'s Claude account, and by looking in its projects.${claudeSpace ? ` ${checkedWords(claudeSpace)}` : ''}`}
        >
          {found.length > 0 ? (
            <Rows>
              {found.map((entry) => (
                <div key={entry.id} className="flex items-center gap-3 py-2.5">
                  <EntryIcon entry={entry} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body font-medium text-foreground">{entry.name}</span>
                    <span className="text-ui leading-4.5 text-(--color-v2-faint)">{ORIGIN_LABEL[entry.origin]}{entry.scope.kind === 'project' ? ` · ${entry.scope.projectName}` : ''}</span>
                  </span>
                  <Switch
                    checked={stateIn(entry, space.id)?.on ?? false}
                    disabled={setEntry.isPending}
                    onChange={(enabled) => setEntry.mutate({ space: space.id, entry: entry.id, enabled }, { onSuccess: () => setSwitchedOn([...switchedOn, `${space.id}:${entry.id}`]) })}
                    ariaLabel={`${entry.name} in ${space.name}`}
                  />
                </div>
              ))}
            </Rows>
          ) : <Empty>Nothing new found.</Empty>}
        </SettingsSection>
      )}
      {setEntry.isError && <p role="alert" className="text-ui leading-4.5 text-stopped-ink">{setEntry.error.message}</p>}
    </>
  );
}
