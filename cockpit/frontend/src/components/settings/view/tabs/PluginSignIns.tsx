// A plugin's sign-ins: add one, sign in again, remove one, a new relay key, link a number (Settings › EML Plugins › a plugin's page).
import { useState } from 'react';

import { useAddConnection, useRemoveConnection, useRotateRelayKey, type ConnectionView, type PluginView } from '@/lib/plugins-admin';
import { cn } from '@/lib/utils';
import { Button, HUE, Input } from '@/shared/view/ui';

import SettingsPanel, { SettingsPanelLine } from '../SettingsPanel';
import SettingsSign from '../SettingsSign';
import { DeviceLink } from './DeviceLink';
import { GoogleSignIn, GoogleSignInAgain } from './GoogleSignIn';
import { McpOAuthSignIn, McpOAuthSignInAgain, PasteAddress, useRefreshOnReturn } from './McpOAuthSignIn';
import { SlugField, needsSignIn, signInNote, signsInWithOAuth } from './PluginShared';

/** The values a gmail sign-in holds for the channel bridge (plugins/gmail/channel). */
const GMAIL_FIELDS = ['address', 'credentialsFile', 'tokenFile'];
/** The tokens a slack sign-in holds (plugins/slack/channel): one reads messages, the other opens the connection. */
const SLACK_FIELDS = ['userToken', 'appToken'];

export default function SignInsPanel({ plugin, connections, spaceName }: { plugin: PluginView; connections: ConnectionView[]; spaceName: (id: string) => string }) {
  const removeConnection = useRemoveConnection();
  const rotateKey = useRotateRelayKey();
  /** The sign-in whose relay key is about to change, waiting for the user's yes. */
  const [rotateFor, setRotateFor] = useState<string | null>(null);
  /** The sign-in whose "Sign in again" steps are open, under its line. */
  const [againFor, setAgainFor] = useState<string | null>(null);
  const own = connections.filter((c) => c.plugin === plugin.id);
  const google = plugin.auth?.kind === 'google-oauth';
  /** A number linked as a device of the phone (WhatsApp): each sign-in is linked here, not signed in. */
  const device = plugin.auth?.kind === 'device-link';
  const oauth = signsInWithOAuth(plugin);
  useRefreshOnReturn();
  return (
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
