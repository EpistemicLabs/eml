// Settings › Plugins › one plugin: its parts and the user's
// sign-ins side by side, the spaces it is on in, and what its tier lets it do.
import { useState, type ReactNode } from 'react';

import {
  useAddConnection,
  useRemoveConnection,
  useRemoveCustom,
  useRotateRelayKey,
  useSetPart,
  useSetPlugin,
  type ConnectionView,
  type PluginView,
} from '@/lib/plugins-admin';
import { spaceTone } from '@/lib/space-color';
import { cn } from '@/lib/utils';
import { Button, HUE, Input, Switch } from '@/shared/view/ui';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import SettingsPanel, { SettingsPanelLine } from '../SettingsPanel';
import SettingsSection from '../SettingsSection';
import SettingsSign from '../SettingsSign';
import { useSettingsSubPage } from '../SettingsSubPage';
import { DeviceLink } from './DeviceLink';
import { GoogleSignIn, GoogleSignInAgain } from './GoogleSignIn';
import { McpOAuthSignIn, McpOAuthSignInAgain, PasteAddress, useRefreshOnReturn } from './McpOAuthSignIn';
import { PART_LABEL, PluginIcon, SlugField, TIER_LABEL, needsSignIn, signInNote, signsInWithOAuth, trustNote } from './PluginShared';
import { SignInPicker } from './PluginSpaceCell';

/** The values a gmail sign-in holds for the channel bridge (plugins/gmail/channel). */
const GMAIL_FIELDS = ['address', 'credentialsFile', 'tokenFile'];
/** The tokens a slack sign-in holds (plugins/slack/channel): one reads messages, the other opens the connection. */
const SLACK_FIELDS = ['userToken', 'appToken'];

const partNote = (plugin: PluginView, part: PluginView['parts'][number]) => ({
  pane: 'UI in a pane, next to the sessions',
  mcp: plugin.channel === 'slack' ? 'Tools for your own sessions: read, search, and send messages under your name'
    : plugin.channel ? 'Tools for your own sessions (a task woken by messages sends through the bridge)' : 'Tools the agent can call',
  channel: plugin.channel === 'slack' ? 'An answer in a thread an agent wrote in wakes that thread\'s task'
    : plugin.channel === 'whatsapp' ? 'A message in a chat a task holds wakes that task; one from a number no task holds is a new contact in the Inbox'
      : 'Incoming messages wake the matching task; replies leave through the bridge outbox',
}[part]);

export default function PluginDetail({ plugin, spaces, connections, onBack }: {
  plugin: PluginView;
  spaces: SpaceInfo[];
  connections: ConnectionView[];
  onBack: () => void;
}) {
  const setPart = useSetPart();
  const setPlugin = useSetPlugin();
  const removeConnection = useRemoveConnection();
  const removeCustom = useRemoveCustom();
  const rotateKey = useRotateRelayKey();
  const [confirmRemove, setConfirmRemove] = useState(false);
  /** The sign-in whose relay key is about to change, waiting for the user's yes. */
  const [rotateFor, setRotateFor] = useState<string | null>(null);
  const spaceName = (id: string) => spaces.find((s) => s.id === id)?.name ?? id;
  /** The sign-in whose "Sign in again" steps are open, under its line. */
  const [againFor, setAgainFor] = useState<string | null>(null);
  const own = connections.filter((c) => c.plugin === plugin.id);
  const onIn = Object.keys(plugin.spaces).length;
  const google = plugin.auth?.kind === 'google-oauth';
  /** A number linked as a device of the phone (WhatsApp): each sign-in is linked here, not signed in. */
  const device = plugin.auth?.kind === 'device-link';
  const oauth = signsInWithOAuth(plugin);
  useRefreshOnReturn();
  // Its own page: "‹ EML Plugins" and its name with its icon head it; the tier and what it is under the name.
  useSettingsSubPage({
    key: plugin.id,
    title: plugin.name,
    lead: <PluginIcon plugin={plugin} small />,
    blurb: [TIER_LABEL[plugin.tier], plugin.description].filter(Boolean).join(' · '),
    back: 'EML Plugins',
    onBack,
  });
  const cell = 'border-b border-border py-2 pr-2.5 text-left align-middle';
  const head = 'border-b border-border py-2 pr-2.5 text-left text-ui font-semibold text-(--color-v2-faint)';

  return (
    <>
      {plugin.tier === 'custom' && (
        <p className="rounded-lg bg-(--color-v2-band) px-3 py-2.5 text-body text-foreground">
          <b className={cn('font-semibold', HUE.warn.ink)}>Runs with your user rights.</b> A custom MCP server can do what your user account can do on this machine. Only add servers you trust.
        </p>
      )}

        <SettingsPanel title="Parts">
          {plugin.parts.map((part) => (
            <SettingsPanelLine key={part} inline label={PART_LABEL[part]} note={part === 'mcp' && plugin.mcp ? `${partNote(plugin, part)} · ${plugin.mcp.target}` : partNote(plugin, part)}>
              <Switch
                checked={!plugin.partsOff.includes(part)}
                disabled={setPart.isPending || plugin.parts.length === 1}
                onChange={(enabled) => setPart.mutate({ id: plugin.id, part, enabled })}
                ariaLabel={`${plugin.name} ${PART_LABEL[part]}`}
              />
            </SettingsPanelLine>
          ))}
          {setPart.isError && <p role="alert" className="py-2.5 text-ui text-stopped-ink">{setPart.error.message}</p>}
          {setPart.data?.note && <p role="status" className={cn('py-2.5 text-ui leading-4.5', HUE.warn.ink)}>{setPart.data.note}</p>}
        </SettingsPanel>

        <SettingsPanel title="Sign-ins">
          {!needsSignIn(plugin) && !oauth && <p className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">This plugin needs no sign-in.</p>}
          {oauth && !plugin.auth && <p className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">Until you sign in here, each Claude config signs in to this server itself.</p>}
          {needsSignIn(plugin) && own.length === 0 && <p className={cn('py-2.5 text-ui leading-4.5', HUE.warn.ink)}>No sign-in yet: add one to use it in a space.</p>}
          {own.map((connection) => {
            const note = signInNote(plugin, connection, spaceName);
            return (
            <div key={connection.id}>
              <SettingsPanelLine
                label={connection.signInNeeded || connection.health === 'refused'
                  ? <span className="flex items-center gap-2"><SettingsSign tone="stopped" label={device ? 'Link again' : 'Sign in again'}>!</SettingsSign>{connection.label}</span>
                  : connection.label}
                note={note.text}
                noteClassName={note.tone === 'act' ? (connection.signInNeeded || connection.health === 'refused' ? 'text-stopped-ink' : HUE.warn.ink) : undefined}
              >
                {oauth && connection.oauth && <McpOAuthSignInAgain plugin={plugin} connection={connection} onPaste={() => setAgainFor(connection.id)} />}
                {google && againFor !== connection.id && <Button variant="outline" size="sm" onClick={() => setAgainFor(connection.id)}>Sign in again</Button>}
                {connection.relayed && rotateFor !== connection.id && (
                  <Button variant="outline" size="sm" onClick={() => setRotateFor(connection.id)} title="A new key between the sessions and the cockpit; the sign-in itself stays">New relay key…</Button>
                )}
                <Button variant="outline" size="sm" onClick={() => removeConnection.mutate(connection.id)} disabled={removeConnection.isPending}>Remove</Button>
              </SettingsPanelLine>
              {rotateFor === connection.id && (
                <SettingsPanelLine label="New relay key" note="Sessions already running lose these tools until they restart; new sessions get the new key.">
                  <Button size="sm" onClick={() => rotateKey.mutate(connection.id, { onSettled: () => setRotateFor(null) })} loading={rotateKey.isPending}>Change key</Button>
                  <Button variant="outline" size="sm" onClick={() => setRotateFor(null)}>Cancel</Button>
                </SettingsPanelLine>
              )}
              {device && <DeviceLink connection={connection} />}
              {google && againFor === connection.id && <GoogleSignInAgain plugin={plugin} connection={connection} onClose={() => setAgainFor(null)} />}
              {oauth && againFor === connection.id && <div className="pb-2.5"><PasteAddress onDone={() => setAgainFor(null)} /></div>}
            </div>
            );
          })}
          {rotateKey.isError && <p role="alert" className="py-2.5 text-ui text-stopped-ink">{rotateKey.error.message}</p>}
          {(google || oauth || needsSignIn(plugin)) && (
            <div className="flex flex-col items-start gap-3 py-2.5">
              {google && <GoogleSignIn plugin={plugin} another={own.length > 0} />}
              {oauth && <McpOAuthSignIn plugin={plugin} another={own.length > 0} />}
              {needsSignIn(plugin) && !google && !oauth && <AddSignIn plugin={plugin} another={own.length > 0} device={device} />}
              {google && <AddSignIn plugin={plugin} another={own.length > 0} manual />}
            </div>
          )}
        </SettingsPanel>

      <SettingsSection title="Spaces" description="A space uses the sign-ins picked for it.">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-body">
            <thead>
              <tr><th className={head}>Space</th><th className={head}>On</th><th className={head}>Sign-in</th></tr>
            </thead>
            <tbody>
              {spaces.map((space) => {
                const on = space.id in plugin.spaces;
                return (
                  <tr key={space.id}>
                    <td className={cell}>
                      <span className="flex items-center gap-1.5 font-medium">
                        <span aria-hidden className="size-2 flex-shrink-0 rounded-full" style={{ backgroundColor: spaceTone(space) }} />
                        {space.name}
                      </span>
                      <span className="block text-ui text-(--color-v2-faint)">{space.agentName ?? space.agent ?? 'no agent'}{space.shared ? ' · shared' : ''}</span>
                    </td>
                    <td className={cell}>
                      <Switch checked={on} disabled={setPlugin.isPending} onChange={(enabled) => setPlugin.mutate({ id: plugin.id, space: space.id, enabled })} ariaLabel={`${plugin.name} in ${space.name}`} />
                    </td>
                    <td className={cell}><SignInPicker plugin={plugin} space={space} connections={connections} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {setPlugin.isError && <p role="alert" className="py-2.5 text-ui text-stopped-ink">{setPlugin.error.message}</p>}
        {plugin.channel && (
          <p className="pt-2.5 text-ui leading-4.5 text-(--color-v2-faint)">
            {plugin.channel === 'whatsapp'
              ? `A message in a chat a task holds wakes that task. One from a number no task holds shows as a new contact in the Inbox of each of the ${onIn} space${onIn === 1 ? '' : 's'} where this plugin is on.`
              : `Incoming messages are routed across all ${onIn} space${onIn === 1 ? '' : 's'} where this plugin is on: thread owner first, then exact address, then verified domain. Unmatched or ambiguous ones show in the inbox of each of those spaces.`}
          </p>
        )}
      </SettingsSection>

      <SettingsPanel title="Trust and permissions">
        <p className="py-2.5 text-ui leading-4.5 text-muted-foreground">{trustNote(plugin.tier)}</p>
        {plugin.tier === 'custom' && (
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

/** A new sign-in: the values the plugin's settings name (a custom server's secrets, a Gmail mailbox's files). */
function AddSignIn({ plugin, another, manual = false, device = false }: { plugin: PluginView; another: boolean; manual?: boolean; device?: boolean }) {
  const add = useAddConnection();
  const gmail = plugin.channel === 'gmail';
  const names = gmail ? GMAIL_FIELDS : plugin.channel === 'slack' ? SLACK_FIELDS : (plugin.mcp?.settings.filter((s) => s.secret).map((s) => s.name) ?? []);
  const [label, setLabel] = useState('');
  const [slug, setSlug] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [openForm, setOpenForm] = useState(false);
  if (!openForm) {
    if (manual) {
      return <button type="button" className="min-h-(--target-min) text-ui text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => setOpenForm(true)}>or use the files of an existing sign-in</button>;
    }
    return (
      <Button variant="outline" size="sm" onClick={() => setOpenForm(true)}>
        {device ? (another ? 'Add another number' : 'Add a number') : another ? 'Add another sign-in' : 'Add a sign-in'}
      </Button>
    );
  }
  const complete = label.trim() !== '' && names.every((name) => (values[name] ?? '') !== '');
  return (
    <form
      className="w-full space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate({ plugin: plugin.id, label: label.trim(), values, slug: slug || undefined }, { onSuccess: () => { setOpenForm(false); setLabel(''); setSlug(''); setValues({}); } });
      }}
    >
      <label className="block text-body">
        <span className="text-muted-foreground">Name it</span>
        <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={gmail ? 'Work mailbox' : device ? 'Shop phone' : 'Workspace'} className="mt-1" />
      </label>
      {plugin.mcp && !device && <SlugField plugin={plugin} value={slug} onChange={setSlug} />}
      {names.map((name) => (
        <label key={name} className="block text-body">
          <span className="font-code text-ui text-muted-foreground">{name}</span>
          <Input
            type={gmail ? 'text' : 'password'}
            autoComplete="off"
            value={values[name] ?? ''}
            onChange={(e) => setValues({ ...values, [name]: e.target.value })}
            className="mt-1 font-code text-ui"
          />
        </label>
      ))}
      {gmail && <p className="text-ui text-muted-foreground">The mailbox's address, an OAuth Desktop app client file and the token file of an existing sign-in; the bridge only reads the files.</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!complete || add.isPending}>{device ? 'Add number' : 'Save sign-in'}</Button>
        <Button variant="outline" size="sm" onClick={() => setOpenForm(false)}>Cancel</Button>
      </div>
      {add.isError && <p className="text-ui text-stopped-ink">{add.error.message}</p>}
    </form>
  );
}
