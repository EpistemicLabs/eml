// Settings › EML Plugins:
// what each space's agents can use, as one catalogue per space: the cockpit's plugins, the claude.ai connectors,
// the servers Claude Code brings and the ones a project defines, each switched on or off per space. Two tabs:
// Plugins (one space, in groups) and Spaces (every plugin in every space); an entry opens on its own page.
import { useState } from 'react';

import { useCatalogue, useCheckAgain, useSetEntry } from '@/lib/plugin-catalogue';
import {
  useConnections,
  useDismissImportNotice,
  useDismissRepairNotice,
  usePluginList,
  type RepairNotice as RepairNoticeData,
} from '@/lib/plugins-admin';
import { Button } from '@/shared/view/ui';
import { useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';

import { useSettingsHere, useSettingsPlace } from '../SettingsNav';
import SettingsTabs from '../SettingsTabs';
import AddPlugin from './AddPlugin';
import CataloguePlugins from './CataloguePlugins';
import CatalogueSpaces from './CatalogueSpaces';
import CatalogueDetail from './CatalogueDetail';

type View = 'plugins' | 'spaces';

const TABS: Array<{ id: View; label: string }> = [{ id: 'plugins', label: 'Plugins' }, { id: 'spaces', label: 'Spaces' }];

export default function PluginsTab() {
  // Where the window opened the tab (coming back from Skills, "‹ EML Plugins"): its view, space and entry page.
  const at = useSettingsPlace();
  const [view, setView] = useState<View>(at?.view === 'spaces' ? 'spaces' : 'plugins');
  const [picked, setPicked] = useState<string | null>(at?.space ?? null);
  const [open, setOpen] = useState<string | null>(at?.item ?? null);
  const [adding, setAdding] = useState(false);
  const [onlyImported, setOnlyImported] = useState(false);
  const catalogue = useCatalogue();
  const list = usePluginList();
  const connections = useConnections();
  const spaces = useSpaces();
  const setEntry = useSetEntry();
  const checkAgain = useCheckAgain();
  const data = catalogue.data;
  const space = spaces.find((s) => s.id === picked) ?? spaces[0];
  const plugins = list.data?.plugins ?? [];
  const entries = data?.entries ?? [];
  const shown = onlyImported ? entries.filter((entry) => entry.imported) : entries;
  // The window keeps where the tab is, so a link to Skills ("Switch it in Skills") comes back here.
  useSettingsHere({ view, space: space?.id, item: open ?? undefined });

  const opened = open ? entries.find((entry) => entry.id === open) : undefined;
  if (opened && space) {
    return (
      <CatalogueDetail
        entry={opened}
        plugin={plugins.find((p) => `plugin:${p.id}` === opened.id)}
        spaceId={space.id}
        spaces={spaces}
        connections={connections.data ?? []}
        onBack={() => setOpen(null)}
      />
    );
  }
  if (adding && data && space) {
    return (
      <AddPlugin
        entries={entries}
        plugins={plugins}
        spaces={spaces}
        catalogueSpaces={data.spaces}
        spaceId={space.id}
        onBack={() => setAdding(false)}
        onAdded={(entryId) => { setAdding(false); setOpen(entryId); }}
      />
    );
  }

  const busy = (spaceId: string, entryId: string) => setEntry.isPending && setEntry.variables?.space === spaceId && setEntry.variables.entry === entryId;
  const onSwitch = (spaceId: string, entryId: string, enabled: boolean) => setEntry.mutate({ space: spaceId, entry: entryId, enabled });

  return (
    <>
      <SettingsTabs items={TABS} value={view} onChange={(id) => { setView(id); setOnlyImported(false); }} ariaLabel="EML Plugins" />
      {catalogue.isError && <p role="alert" className="text-ui leading-4.5 text-stopped-ink">{catalogue.error.message} Check that the cockpit is running, then reopen Settings.</p>}
      {catalogue.isPending && <p className="text-ui text-(--color-v2-faint)">Reading the plugins…</p>}
      {setEntry.isError && <p role="alert" className="text-ui leading-4.5 text-stopped-ink">{setEntry.error.message}</p>}
      {data?.importNotice && <ImportNotice count={data.importNotice.count} onReview={() => { setView('plugins'); setOnlyImported(true); }} />}
      {data?.repairNotice && <RepairNotice notice={data.repairNotice} spaces={spaces} onReview={() => { setView('spaces'); setOnlyImported(false); }} />}
      {data && space && view === 'plugins' && (
        <CataloguePlugins
          entries={shown}
          plugins={plugins}
          space={space}
          spaces={spaces}
          catalogueSpaces={data.spaces}
          onPick={setPicked}
          onOpen={setOpen}
          onAdd={() => setAdding(true)}
          onSwitch={onSwitch}
          busy={busy}
          onCheck={(spaceId) => checkAgain.mutate(spaceId)}
          checking={checkAgain.isPending}
          filtered={onlyImported}
          onShowAll={() => setOnlyImported(false)}
        />
      )}
      {data && view === 'spaces' && <CatalogueSpaces entries={entries} spaces={spaces} onOpen={setOpen} onSwitch={onSwitch} busy={busy} />}
    </>
  );
}

/** A neutral band: it needs the user once — the servers from the Claude config became plugins. */
function ImportNotice({ count, onReview }: { count: number; onReview: () => void }) {
  const dismiss = useDismissImportNotice();
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg bg-(--color-v2-band) px-3 py-2.5 text-body">
      <span className="min-w-0 flex-1 text-foreground">
        <b className="font-semibold">{count} MCP server{count === 1 ? ' from your Claude config was' : 's from your Claude config were'} imported</b>
        {' '}as custom MCP plugins; their space assignments were kept.
      </span>
      <span className="flex gap-2">
        <Button size="sm" variant="outline" onClick={onReview}>Review imported</Button>
        <Button size="sm" variant="ghost" onClick={() => dismiss.mutate()} disabled={dismiss.isPending}>Done</Button>
      </span>
    </div>
  );
}

/**
 * A neutral band like the import's: the cockpit switched connectors on by itself once, in the spaces whose carry-over
 * missed them while Claude Code was signed out; it says where and what, so the user can switch any off again.
 */
function RepairNotice({ notice, spaces, onReview }: { notice: RepairNoticeData; spaces: SpaceInfo[]; onReview: () => void }) {
  const dismiss = useDismissRepairNotice();
  const spaceName = (id: string) => spaces.find((s) => s.id === id)?.name ?? id;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg bg-(--color-v2-band) px-3 py-2.5 text-body">
      <span className="min-w-0 flex-1 text-foreground">
        <b className="font-semibold">Connectors switched on again</b>
        {' '}that were left off while Claude Code was signed out:
        {notice.spaces.map((space) => (
          <span key={space.id} className="block">{spaceName(space.id)}: {space.servers.join(', ')}</span>
        ))}
      </span>
      <span className="flex gap-2">
        <Button size="sm" variant="outline" onClick={onReview}>Review in Spaces</Button>
        <Button size="sm" variant="ghost" onClick={() => dismiss.mutate()} disabled={dismiss.isPending}>Done</Button>
      </span>
    </div>
  );
}
