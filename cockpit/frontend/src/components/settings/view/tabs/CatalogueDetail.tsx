// Settings › EML Plugins › one entry: the same page for every origin. What needs the user comes first, then what the
// entry gives agents, where it comes from, its sign-ins, the spaces it is on in, what it may do, and removing it.
import { useState, type ReactNode } from 'react';

import { onButNotLoading, ORIGIN_LABEL, pluginOff, stateIn, visibleIn, useSetEntry, type CatalogueEntry } from '@/lib/plugin-catalogue';
import { useRemoveCustom, type ConnectionView, type PluginView } from '@/lib/plugins-admin';
import { formatWhen } from '@/lib/time-zone';
import { cn } from '@/lib/utils';
import { Button, HUE, Switch } from '@/shared/view/ui';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import SettingsPanel, { SettingsPanelLine } from '../SettingsPanel';
import SettingsSign from '../SettingsSign';
import { useSettingsSubPage } from '../SettingsSubPage';
import { EntryIcon, NOT_LOADING, pluginOffWords, problemWords, SwitchInSkills } from './CatalogueRows';
import { SpaceName } from './CatalogueSpaces';
import PartsPanel from './PluginParts';
import { PART_LABEL, needsSignIn, trustNote } from './PluginShared';
import { SignInPicker } from './PluginSpaceCell';
import SignInsPanel from './PluginSignIns';

const SERVER_SIGN_IN = (entry: CatalogueEntry) =>
  `Not signed in: its tools fail in every space where it is on. Sign in with /mcp in a session${entry.origin === 'connector' ? ' or in claude.ai\'s connector settings' : ''}, or switch it off.`;

const COMES_FROM: Record<CatalogueEntry['origin'], string> = {
  official: 'This cockpit.',
  custom: 'This cockpit.',
  community: 'This cockpit.',
  dev: 'This cockpit.',
  connector: 'At claude.ai, in the Claude account each space is signed in to.',
  'claude-plugin': 'The Claude Code folder of each space\'s Claude account.',
  'claude-server': 'Claude Code\'s own settings for the space\'s account.',
  project: 'The project\'s own file.',
};

/** How the entry is kept up to date, in a sentence; null where nothing is worth saying. */
function updatesWords(entry: CatalogueEntry): string | null {
  switch (entry.origin) {
    case 'connector': return 'Always current: it lives at claude.ai.';
    case 'claude-plugin': {
      const version = entry.version ? ` Version ${entry.version}${entry.installedAt ? `, installed ${formatWhen(entry.installedAt)}` : ''}.` : entry.installedAt ? ` Installed ${formatWhen(entry.installedAt)}.` : '';
      return `Updated by Claude Code.${version}`;
    }
    case 'official': return 'With the cockpit (Settings › About › Updates).';
    case 'custom': return 'You change it here.';
    case 'project': return 'With the project.';
    default: return null;
  }
}

export default function CatalogueDetail({ entry, plugin, spaceId, spaces, connections, onBack }: {
  entry: CatalogueEntry;
  plugin: PluginView | undefined;
  /** The space the list was showing: what needs the user is told for it. */
  spaceId: string;
  spaces: SpaceInfo[];
  connections: ConnectionView[];
  onBack: () => void;
}) {
  const setEntry = useSetEntry();
  const removeCustom = useRemoveCustom();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const spaceName = (id: string) => spaces.find((s) => s.id === id)?.name ?? id;
  const here = spaceName(spaceId);
  const problem = problemWords(entry, spaceId);
  const inScope = spaces.filter((space) => visibleIn(entry, space.id));
  const onIn = inScope.filter((space) => stateIn(entry, space.id)?.on).length;
  // Its own page: "‹ EML Plugins" and its name with its icon head it; where it comes from and what it is under the name.
  useSettingsSubPage({
    key: entry.id,
    title: entry.name,
    lead: <EntryIcon entry={entry} plugin={plugin} small />,
    blurb: [ORIGIN_LABEL[entry.origin], plugin?.description].filter(Boolean).join(' · '),
    back: 'EML Plugins',
    onBack,
  });
  const updates = updatesWords(entry);
  const sameNameHere = entry.scope.kind === 'project' ? entry.scope.sameNameIn[spaceId] ?? [] : [];

  return (
    <>
      {entry.origin === 'custom' && (
        <p className="rounded-lg bg-(--color-v2-band) px-3 py-2.5 text-body text-foreground">
          <b className={cn('font-semibold', HUE.warn.ink)}>Runs with your user rights.</b> A custom MCP server can do what your user account can do on this machine. Only add servers you trust.
        </p>
      )}

      {problem && (
        <SettingsPanel title={<>Needs you <SettingsSign tone="you" label="1 needs you">1</SettingsSign></>}>
          <SettingsPanelLine
            label={<span className="flex items-center gap-2"><SettingsSign tone="stopped" label={problem}>!</SettingsSign>{problem === 'Needs sign-in' ? 'Needs sign-in' : `Missing in ${here}'s account`}</span>}
            note={problem === 'Needs sign-in'
              ? entry.id.startsWith('plugin:') ? `${entry.name} asks for a sign-in before agents can use it in ${here}. Add one under Sign-ins below.` : SERVER_SIGN_IN(entry)
              : `${here}'s Claude account does not have ${entry.name}. Its tools fail in ${here} until you sign in to the account that has it under Settings › Subscriptions & APIs, or switch it off below.`}
          />
        </SettingsPanel>
      )}

      {entry.scope.kind === 'project' && (
        <SettingsPanel title="Only in this project">
          <SettingsPanelLine
            label={`Loads in sessions working in ${entry.scope.projectName}`}
            note={<>Defined in the project's own <span className="font-code">{entry.scope.file}</span>. It switched on by itself when the cockpit found it. Other projects of a space do not get it. Switch it off below for a space that should not use it.</>}
          />
          {sameNameHere.length > 0 && (
            <SettingsPanelLine
              label="Same name elsewhere"
              note={`${sameNameHere.join(', ')} also ${sameNameHere.length > 1 ? 'define' : 'defines'} a server named ${entry.name}. A space switches a project's servers by name: ${entry.name} loads in ${here} while ${sameNameHere.length > 1 ? 'this one or any of them is' : 'either is'} on.`}
            />
          )}
        </SettingsPanel>
      )}

      {plugin ? <PartsPanel plugin={plugin} /> : (
        <SettingsPanel title="Parts">
          {entry.parts.map((part) => (
            <SettingsPanelLine key={part} label={PART_LABEL[part]} note={entry.target ? `Agents get its tools · ${entry.target}` : 'Agents get its tools'} />
          ))}
        </SettingsPanel>
      )}

      <SettingsPanel title="Where it comes from">
        <SettingsPanelLine inline label="Comes from" note={entry.scope.kind === 'project' ? `${entry.scope.projectName}, in ${entry.scope.file}.` : COMES_FROM[entry.origin]} />
        {updates && <SettingsPanelLine inline label="Updates" note={updates} />}
      </SettingsPanel>

      {plugin && <SignInsPanel plugin={plugin} connections={connections} spaceName={spaceName} />}

      <SettingsPanel title="Spaces" description="A space gets this plugin when it is switched on there. A space uses the sign-ins picked for it.">
        {inScope.map((space) => {
          const state = stateIn(entry, space.id);
          return (
            <SettingsPanelLine
              key={space.id}
              inline
              label={(
                <SpaceName space={space}>
                  {state?.state === 'missing-in-account' && <SettingsSign tone="stopped" label="Missing in this account">!</SettingsSign>}
                </SpaceName>
              )}
              note={state?.state === 'missing-in-account' ? 'Missing in this account' : onButNotLoading(entry, space.id) ? NOT_LOADING : pluginOffWords(entry, space.id) ?? `${space.agentName ?? space.agent ?? 'No agent'}${space.shared ? ' · shared' : ''}`}
            >
              {plugin && state?.on && needsSignIn(plugin) && <SignInPicker plugin={plugin} space={space} connections={connections} />}
              {entry.locked
                ? <span className="text-ui text-(--color-v2-faint)">Always on</span>
                : pluginOff(entry, space.id) ? <SwitchInSkills entry={entry} spaceId={space.id} spaceName={space.name} />
                : <Switch checked={state?.on ?? false} disabled={setEntry.isPending} onChange={(enabled) => setEntry.mutate({ space: space.id, entry: entry.id, enabled })} ariaLabel={`${entry.name} in ${space.name}`} />}
            </SettingsPanelLine>
          );
        })}
        {setEntry.isError && <p role="alert" className="py-2.5 text-ui text-stopped-ink">{setEntry.error.message}</p>}
        {plugin?.channel && <ChannelNote channel={plugin.channel} onIn={onIn} />}
      </SettingsPanel>

      <SettingsPanel title="Trust and permissions">
        <p className="py-2.5 text-ui leading-4.5 text-muted-foreground">{trustNote(entry.origin)}</p>
        {entry.removable && plugin && (
          <SettingsPanelLine label="Remove plugin" note="Its sign-ins and secrets are deleted from this cockpit.">
            {confirmRemove ? (
              <>
                <Button variant="destructive" size="sm" onClick={() => removeCustom.mutate(plugin.id, { onSuccess: onBack })} loading={removeCustom.isPending}>Remove</Button>
                <Button variant="outline" size="sm" onClick={() => setConfirmRemove(false)}>Cancel</Button>
              </>
            ) : (
              <Button variant="outline" size="sm" onClick={() => setConfirmRemove(true)}>Remove…</Button>
            )}
          </SettingsPanelLine>
        )}
        {removeCustom.isError && <p role="alert" className="py-2.5 text-ui text-stopped-ink">{removeCustom.error.message}</p>}
      </SettingsPanel>
    </>
  );
}

/** Where a channel's messages go: across the spaces it is on in. */
function ChannelNote({ channel, onIn }: { channel: string; onIn: number }): ReactNode {
  const spaces = `${onIn} space${onIn === 1 ? '' : 's'}`;
  return (
    <p className="pt-2.5 text-ui leading-4.5 text-(--color-v2-faint)">
      {channel === 'whatsapp'
        ? `A message in a chat a task holds wakes that task. One from a number no task holds shows as a new contact in the Inbox of each of the ${spaces} where this plugin is on.`
        : `Incoming messages are routed across all ${spaces} where this plugin is on: thread owner first, then exact address, then verified domain. Unmatched or ambiguous ones show in the inbox of each of those spaces.`}
    </p>
  );
}
