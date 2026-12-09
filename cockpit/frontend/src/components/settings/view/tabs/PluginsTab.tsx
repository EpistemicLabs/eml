// Settings › EML Plugins:
// every plugin — the cockpit's views, services such as Gmail, the user's
// custom MCP servers — switched on or off per space, all or nothing, with one
// of the user's sign-ins where it needs one. Three tabs: Installed, Spaces (the
// plugins and, below them, the claude.ai connectors per space: a table on a
// desktop, one space at a time on a phone) and Add plugin; a plugin opens on
// its own page.
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';

import { useCompactLayout } from '@/hooks/useCompactLayout';
import { spaceTone } from '@/lib/space-color';
import {
  useConnections,
  useDismissImportNotice,
  useDismissRepairNotice,
  useOutsideServers,
  usePluginList,
  useSetOutside,
  type ConnectionView,
  type OutsideServerView,
  type PluginView,
  type RepairNotice as RepairNoticeData,
} from '@/lib/plugins-admin';
import { cn } from '@/lib/utils';
import { Button, FOCUS, HUE, Select, Switch } from '@/shared/view/ui';
import { spaceRuns, useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';

import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSign from '../SettingsSign';
import SettingsTabs from '../SettingsTabs';
import AddCustomMcp from './AddCustomMcp';
import PluginDetail from './PluginDetail';
import SpaceCell from './PluginSpaceCell';
import { PluginIcon, TIER_LABEL, needsSignIn, onInWords, partsInWords } from './PluginShared';

type View = 'installed' | 'spaces' | 'add';

const TABS: Array<{ id: View; label: string }> = [{ id: 'installed', label: 'Installed' }, { id: 'spaces', label: 'Spaces' }, { id: 'add', label: 'Add plugin' }];

export default function PluginsTab() {
  const [view, setView] = useState<View>('installed');
  const [open, setOpen] = useState<string | null>(null);
  const [onlyImported, setOnlyImported] = useState(false);
  const list = usePluginList();
  const spaces = useSpaces();
  const connections = useConnections();
  const plugins = list.data?.plugins ?? [];

  const opened = open ? plugins.find((p) => p.id === open) : undefined;
  if (opened) return <PluginDetail plugin={opened} spaces={spaces} connections={connections.data ?? []} onBack={() => setOpen(null)} />;

  return (
    <>
      <SettingsTabs items={TABS} value={view} onChange={(id) => { setView(id); setOnlyImported(false); }} ariaLabel="Plugins" />
      {list.isError && <p role="alert" className="text-ui leading-4.5 text-stopped-ink">{list.error.message} Check that the cockpit is running, then reopen Settings.</p>}
      {list.isPending && <p className="text-ui text-(--color-v2-faint)">Reading the plugins…</p>}
      {view !== 'add' && list.data?.importNotice && (
        <ImportNotice count={list.data.importNotice.count} onReview={() => { setView('installed'); setOnlyImported(true); }} />
      )}
      {view !== 'add' && list.data?.repairNotice && (
        <RepairNotice notice={list.data.repairNotice} spaces={spaces} onReview={() => { setView('spaces'); setOnlyImported(false); }} />
      )}
      {view === 'installed' && list.data && (
        <Installed
          plugins={onlyImported ? plugins.filter((p) => p.imported) : plugins}
          filtered={onlyImported}
          onShowAll={() => setOnlyImported(false)}
          spaces={spaces}
          connections={connections.data ?? []}
          onOpen={setOpen}
        />
      )}
      {view === 'spaces' && list.data && <SpacesView plugins={plugins} spaces={spaces} connections={connections.data ?? []} onOpen={setOpen} />}
      {view === 'add' && <AddCustomMcp spaces={spaces} onAdded={(id) => { setView('installed'); setOpen(id); }} />}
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

/** A plugin's sign-ins in words on the right of its row: who needs signing in again, none yet, or which there are. */
function SignInState({ plugin, own }: { plugin: PluginView; own: ConnectionView[] }) {
  if (!needsSignIn(plugin)) return <>No sign-in needed</>;
  if (own.length === 0) return <span className={HUE.warn.ink}>No sign-in yet</span>;
  const again = own.filter((c) => c.signInNeeded);
  if (again.length > 0) return <span className="text-stopped-ink">{again.map((c) => c.label).join(', ')}: sign in again</span>;
  return <>{own.map((c) => c.label).join(', ')}</>;
}

function Installed({ plugins, filtered, onShowAll, spaces, connections, onOpen }: {
  plugins: PluginView[];
  filtered: boolean;
  onShowAll: () => void;
  spaces: SpaceInfo[];
  connections: ConnectionView[];
  onOpen: (id: string) => void;
}) {
  const spaceName = (id: string) => spaces.find((s) => s.id === id)?.name ?? id;
  return (
    <div className="flex flex-col gap-3">
      {filtered && (
        <p className="text-ui text-muted-foreground">
          Showing the imported custom MCP plugins ({plugins.length}).{' '}
          <button type="button" onClick={onShowAll} className={cn('min-h-(--target-min) text-foreground underline underline-offset-2', FOCUS)}>Show all</button>
        </p>
      )}
      <SettingsCard divided>
        {plugins.length === 0 && <p className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">No plugins. Add one under Add plugin.</p>}
        {plugins.map((plugin) => {
          const own = connections.filter((c) => c.plugin === plugin.id);
          const renew = own.some((c) => c.signInNeeded);
          return (
            <div key={plugin.id}>
              <button
                type="button"
                onClick={() => onOpen(plugin.id)}
                className={cn('group grid w-full grid-cols-(--grid-plugin-row) items-center gap-x-3 gap-y-0.5 py-2.5 text-left max-md:grid-cols-(--grid-plugin-row-phone)', FOCUS)}
              >
                <PluginIcon plugin={plugin} />
                <span className="flex min-w-0 flex-col">
                  <span className="flex items-center gap-2 text-body font-medium text-foreground">
                    <span className="truncate">{plugin.name}</span>
                    {renew && <SettingsSign tone="stopped" label="A sign-in needs renewing">!</SettingsSign>}
                  </span>
                  <span className="text-ui leading-4.5 text-(--color-v2-faint)">
                    {TIER_LABEL[plugin.tier]} · {partsInWords(plugin)} · {onInWords(plugin, spaceName)}
                  </span>
                </span>
                <span className="min-w-0 text-right text-ui leading-4.5 text-muted-foreground max-md:col-start-2 max-md:row-start-2 max-md:text-left">
                  <SignInState plugin={plugin} own={own} />
                </span>
                <ChevronRight className="size-4 shrink-0 text-(--color-v2-faint) group-hover:text-foreground max-md:col-start-3 max-md:row-start-1" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </SettingsCard>
      <p className="text-ui leading-4.5 text-(--color-v2-faint)">
        Each space starts its sessions with exactly the plugins switched on for it. Sending always goes through the channel bridge; a plugin's tools for a task woken by messages only read and look up.
      </p>
    </div>
  );
}

const CONNECTOR_SIGN_IN = (server: OutsideServerView) =>
  `Not signed in: its tools fail in every space where it is on. Sign in with /mcp in a session${server.kind === 'connector' ? ' or in claude.ai\'s connector settings' : ''}, or switch it off.`;

/** The plugins per space, and under them the connectors and Claude Code servers: a table on a desktop, one space at a time on a phone. */
function SpacesView({ plugins, spaces, connections, onOpen }: { plugins: PluginView[]; spaces: SpaceInfo[]; connections: ConnectionView[]; onOpen: (id: string) => void }) {
  const compact = useCompactLayout();
  const servers = useOutsideServers();
  return (
    <div className="flex flex-col gap-3" data-wide={compact ? undefined : true}>
      {compact
        ? <SpacesPicked plugins={plugins} spaces={spaces} connections={connections} servers={servers.data} serversPending={servers.isPending} onOpen={onOpen} />
        : <SpacesTable plugins={plugins} spaces={spaces} connections={connections} servers={servers.data} serversPending={servers.isPending} onOpen={onOpen} />}
      {servers.isError && <p role="alert" className="text-ui leading-4.5 text-stopped-ink">{servers.error.message}</p>}
      <p className="max-w-measure text-ui leading-4.5 text-(--color-v2-faint)">
        A plugin is all or nothing per space: switched on, a space gets every part that is on for the plugin. From this table the cockpit writes each space's MCP config, its channel accounts and its visible panes; a running session keeps what it started with. Where you have several sign-ins for a plugin, the space picks one. The claude.ai connectors and the servers Claude Code brings (its plugins' and those added to it) are switched per space the same way; a new one stays off until you switch it on.
        {spaces.some((s) => s.shared) && ' A channel takes no messages in a shared space yet.'}
      </p>
    </div>
  );
}

type SpacesViewProps = {
  plugins: PluginView[];
  spaces: SpaceInfo[];
  connections: ConnectionView[];
  servers: OutsideServerView[] | undefined;
  serversPending: boolean;
  onOpen: (id: string) => void;
};

/**
 * A connector's switch in one space: on where the host lists it on (an older host lists only where it is off). Why
 * it could not be switched (the server's address not found in that space's folder) shows at the switch.
 */
function ConnectorSwitch({ server, space }: { server: OutsideServerView; space: SpaceInfo }) {
  const setOutside = useSetOutside();
  return (
    <div className="flex flex-col items-start gap-1.5 max-md:items-end">
      <Switch
        checked={server.on ? server.on.includes(space.id) : !server.off.includes(space.id)}
        disabled={setOutside.isPending}
        onChange={(enabled) => setOutside.mutate({ space: space.id, server: server.name, enabled })}
        ariaLabel={`${server.name} in ${space.name}`}
      />
      {setOutside.isError && <span role="alert" className="text-ui text-stopped-ink">{setOutside.error.message}</span>}
    </div>
  );
}

const connectorName = (server: OutsideServerView) => server.name.replace(/^claude\.ai /, '');
const KIND_LABEL: Record<OutsideServerView['kind'], string> = {
  connector: 'claude.ai connector',
  'claude-plugin': 'Claude Code plugin',
  'claude-server': 'Added to Claude Code',
};
const connectorKind = (server: OutsideServerView) => KIND_LABEL[server.kind] ?? KIND_LABEL['claude-plugin'];

function SpacesTable({ plugins, spaces, connections, servers, serversPending, onOpen }: SpacesViewProps) {
  const cell = 'border-b border-border py-2 pr-2.5 text-left align-middle';
  const head = 'border-b border-border py-2 pr-2.5 text-left align-bottom text-ui font-semibold text-(--color-v2-faint)';
  return (
    <div className="overflow-x-auto">
      {/* Every space gets a column of the same width; past a few spaces the table scrolls sideways. */}
      <table className="w-full min-w-measure table-fixed border-collapse text-body">
        <thead>
          <tr>
            <th className={cn(head, 'w-1/4')}>Plugin</th>
            {spaces.map((space) => (
              <th key={space.id} className={head}>
                <span className="flex items-center gap-1.5 text-foreground">
                  <span aria-hidden className="size-2 flex-shrink-0 rounded-full" style={{ backgroundColor: spaceTone(space) }} />
                  {space.name}
                </span>
                <span className="block font-normal">{space.agentName ?? space.agent ?? 'No agent'}{space.shared ? ' · shared' : ''}{spaceRuns(space) ? ' · own environment' : ''}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {plugins.map((plugin) => (
            <tr key={plugin.id}>
              <th scope="row" className={cn(cell, 'font-medium')}>
                <button type="button" onClick={() => onOpen(plugin.id)} className={cn('inline-flex min-h-(--target-min) items-center text-left hover:underline', FOCUS)}>{plugin.name}</button>
                <span className="block text-ui leading-4.5 font-normal text-(--color-v2-faint)">{partsInWords(plugin)}</span>
              </th>
              {spaces.map((space) => (
                <td key={space.id} className={cell}><SpaceCell plugin={plugin} space={space} connections={connections} /></td>
              ))}
            </tr>
          ))}
          <tr>
            <th scope="colgroup" colSpan={spaces.length + 1} className="border-b border-border bg-(--color-v2-band) px-2 py-1.5 text-left text-ui font-semibold text-(--color-v2-faint)">
              Connectors and Claude Code servers
              {serversPending && <span className="ml-2 font-normal">asking Claude Code…</span>}
            </th>
          </tr>
          {servers?.map((server) => (
            <tr key={server.name}>
              <th scope="row" className={cn(cell, 'font-medium')}>
                {connectorName(server)}
                <span className="block text-ui leading-4.5 font-normal text-(--color-v2-faint)">{connectorKind(server)}</span>
                {server.signIn === 'needs-sign-in' && (
                  <span className={cn('block text-ui leading-4.5 font-normal', HUE.warn.ink)}>{CONNECTOR_SIGN_IN(server)}</span>
                )}
              </th>
              {spaces.map((space) => (
                <td key={space.id} className={cell}><ConnectorSwitch server={server} space={space} /></td>
              ))}
            </tr>
          ))}
          {servers?.length === 0 && (
            <tr><td colSpan={spaces.length + 1} className={cn(cell, 'text-ui text-(--color-v2-faint)')}>Claude Code names no connectors for the cockpit's login.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** On a phone: one space, picked, with each plugin's switch and sign-in there, then the connectors. */
function SpacesPicked({ plugins, spaces, connections, servers, serversPending, onOpen }: SpacesViewProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const space = spaces.find((s) => s.id === picked) ?? spaces[0];
  if (!space) return <p className="text-ui text-(--color-v2-faint)">No space yet.</p>;
  return (
    <>
      <SettingsCard>
        <SettingsRow label="Space" inline>
          <Select aria-label="Space" value={space.id} onChange={(e) => setPicked(e.target.value)}>
            {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </SettingsRow>
      </SettingsCard>
      <SettingsSection title={`Plugins in ${space.name}`}>
        <SettingsCard divided>
          {plugins.map((plugin) => (
            <SettingsRow
              key={plugin.id}
              label={<button type="button" onClick={() => onOpen(plugin.id)} className={cn('min-h-(--target-min) text-left', FOCUS)}>{plugin.name}</button>}
              description={`${TIER_LABEL[plugin.tier]} · ${partsInWords(plugin)}`}
              inline
            >
              <SpaceCell plugin={plugin} space={space} connections={connections} />
            </SettingsRow>
          ))}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={<>Connectors and Claude Code servers{serversPending && <span className="font-normal">asking Claude Code…</span>}</>}>
        <SettingsCard divided>
          {servers?.map((server) => (
            <SettingsRow
              key={server.name}
              label={connectorName(server)}
              description={server.signIn === 'needs-sign-in' ? <span className={HUE.warn.ink}>{CONNECTOR_SIGN_IN(server)}</span> : connectorKind(server)}
              inline
            >
              <ConnectorSwitch server={server} space={space} />
            </SettingsRow>
          ))}
          {servers?.length === 0 && <p className="py-2.5 text-ui text-(--color-v2-faint)">Claude Code names no connectors for the cockpit's login.</p>}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
