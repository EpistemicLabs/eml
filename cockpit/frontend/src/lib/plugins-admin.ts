// Settings › Plugins: the plugins, their switches per space, the user's
// connections and the claude.ai connectors (host: plugins-api.ts). The pane
// views read their own, smaller answer (pane-views.ts usePluginStates).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

export type PluginPart = 'pane' | 'mcp' | 'channel';
export type PluginTier = 'official' | 'custom' | 'community' | 'dev';

export interface PluginView {
  id: string;
  name: string;
  description: string;
  tier: PluginTier;
  parts: PluginPart[];
  pane: string | null;
  channel: string | null;
  mcp: { transport: 'stdio' | 'http' | 'sse'; target: string; settings: Array<{ name: string; secret: boolean }> } | null;
  auth: { kind: 'google-oauth' | 'token' | 'mcp-oauth' | 'device-link'; scopes: string[] } | null;
  /** On in any space. */
  enabled: boolean;
  /** Space id → the sign-ins it uses there, for every space it is on in. */
  spaces: Record<string, string[]>;
  partsOff: PluginPart[];
  /** Made by the one-time import of the servers configured outside the plugins. */
  imported: boolean;
}

export interface ConnectionView {
  id: string;
  plugin: string;
  label: string;
  /** The names of the values it holds; the values never reach the page. */
  secrets: string[];
  /** Names its MCP server next to the plugin's own (gmail-invoice); null: the plugin's name. */
  slug: string | null;
  /** The mailbox a Google sign-in is for. */
  address: string | null;
  /** An OAuth sign-in to a remote MCP server, kept and renewed by the cockpit. */
  oauth?: boolean;
  /** The server refused to renew it: the user signs in again. */
  signInNeeded?: boolean;
  /** Sessions reach its server through the cockpit's relay, with a key of their own; the secret stays here. */
  relayed?: boolean;
  /**
   * What it can do now (host: domain/space-plugins.ts connectionHealth): ok · renewing (its token ran
   * out, the cockpit renews it at the next use or sweep) · refused (sign in again) · old (a key due for a new one).
   */
  health?: 'ok' | 'renewing' | 'refused' | 'old';
  /** When its access token runs out (ISO); null for a static secret. */
  expiresAt?: string | null;
  /** When the user last set it (ISO); null when the cockpit doesn't know. */
  savedAt?: string | null;
  renewedAt?: string | null;
  usedAt?: string | null;
  keyRotatedAt?: string | null;
  /** The spaces that use it. */
  spaces?: string[];
  /** A device-link sign-in's link (WhatsApp) as the bridge last told it; null before it did, or for another sign-in. */
  link?: { state: LinkState; phone?: string } | null;
}

/** How far linking a number as a device of the phone is (host: application/device-links.ts). */
export type LinkState = 'unlinked' | 'linking' | 'connecting' | 'connected' | 'logged_out' | 'replaced';

/** A link attempt as the bridge tells it: a QR code or a pairing code while linking, the number once linked. */
export interface LinkStatus {
  state: LinkState;
  qr?: string;
  pairingCode?: string;
  phone?: string;
}

export interface OutsideServerView {
  name: string;
  /** A claude.ai connector, a Claude Code plugin's server, or a server added to Claude Code by hand (`claude mcp add`). */
  kind: 'connector' | 'claude-plugin' | 'claude-server';
  /** The spaces it is switched on in; a new server is on in none. Missing from an older host. */
  on?: string[];
  /** The spaces it is switched off in. */
  off: string[];
  /** Whether Claude Code holds a sign-in for it (host: outside-servers.ts readOutsideSignIns). */
  signIn?: 'signed-in' | 'needs-sign-in' | 'unknown';
}

export const adminKey = ['plugins-admin'] as const;

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init && { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
  return body as T;
}

export const send = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

/** Per space, the claude.ai connectors and Claude Code servers the one-time repair switched on again there. */
export interface RepairNotice {
  spaces: Array<{ id: string; servers: string[] }>;
}

/** The plugins, and the notices about the imported servers and the repaired connectors until the user has seen them. */
export function usePluginList() {
  return useQuery({
    queryKey: [...adminKey, 'list'],
    queryFn: () => request<{ plugins: PluginView[]; importNotice?: { count: number } | null; repairNotice?: RepairNotice | null }>('/api/plugins')
      .then((b) => ({ plugins: b.plugins, importNotice: b.importNotice ?? null, repairNotice: b.repairNotice ?? null })),
  });
}

export function useDismissImportNotice() {
  return useChange(() => request('/api/plugins/import-notice', { method: 'DELETE' }));
}

export function useDismissRepairNotice() {
  return useChange(() => request('/api/plugins/repair-notice', { method: 'DELETE' }));
}

/** The user's sign-ins: names and labels only, never the values. */
export function useConnections() {
  return useQuery({
    queryKey: [...adminKey, 'connections'],
    queryFn: () => request<{ connections: ConnectionView[] }>('/api/plugins/connections').then((b) => b.connections),
    retry: false,
  });
}

export function useOutsideServers() {
  // `claude mcp list` checks every connector: slow the first time, kept by the host for ten minutes.
  return useQuery({ queryKey: [...adminKey, 'outside'], queryFn: () => request<{ servers: OutsideServerView[] }>('/api/plugins/outside').then((b) => b.servers), staleTime: 5 * 60_000 });
}

/** Every change invalidates the admin lists and the panes' own answer (pane-views.ts). */
function useChange<A, R = unknown>(run: (args: A) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: adminKey });
      void qc.invalidateQueries({ queryKey: ['cockpit-plugins'] });
    },
  });
}

/** On or off in a space; `connections` names the sign-ins it uses there (left out: keep them). */
export function useSetPlugin() {
  return useChange(({ id, space, enabled, connections }: { id: string; space: string; enabled: boolean; connections?: string[] }) =>
    request('/api/plugins', send('PATCH', { id, space, enabled, ...(connections !== undefined ? { connections } : {}) })));
}

// ── A Google sign-in with the user's own OAuth client (host: google-sign-in.ts) ──

/** Whether the user's own Google OAuth client is stored, and the earlier sign-ins whose client could be used. */
export function useGoogleClient() {
  return useQuery({
    queryKey: [...adminKey, 'google-client'],
    queryFn: () => request<{ configured: boolean; fromSignIns?: Array<{ id: string; label: string }> }>('/api/plugins/google/client')
      .then((b) => ({ configured: b.configured, fromSignIns: b.fromSignIns ?? [] })),
    retry: false,
  });
}

/** Stores the client: pasted JSON, or the one an earlier sign-in was made with. */
export function useSaveGoogleClient() {
  return useChange((input: { client: string } | { fromConnection: string }) => request('/api/plugins/google/client', send('PUT', input)));
}

/** Google's consent page for a new sign-in, or to sign an existing one in again. */
export function useStartGoogleSignIn() {
  return useMutation({
    mutationFn: ({ plugin }: { plugin: string }) =>
      request<{ url: string }>('/api/plugins/google/sign-in', send('POST', { plugin })).then((b) => b.url),
  });
}

/** Ends a sign-in with the address the browser was sent to after Google's consent page. */
export function useFinishGoogleSignIn() {
  return useChange(({ plugin, redirect, slug }: { plugin: string; redirect: string; slug?: string }) =>
    request<{ connection: ConnectionView & { again: boolean } }>('/api/plugins/google/sign-in/finish', send('POST', { plugin, redirect, ...(slug ? { slug } : {}) })).then((b) => b.connection));
}

// ── An OAuth sign-in to a remote MCP server (host: mcp-oauth.ts) ──

/**
 * The server's consent page for a new sign-in, or to sign `connection` in again. It comes back to
 * the cockpit's loopback callback; `paste`: the browser can't reach it from here (remote access),
 * so the user pastes the address it ended on (useFinishMcpOAuth).
 */
export function useStartMcpOAuth() {
  return useMutation({
    mutationFn: ({ plugin, label, slug, connection }: { plugin: string; label?: string; slug?: string; connection?: string }) =>
      request<{ url: string; paste: boolean }>('/api/plugins/oauth/sign-in', send('POST', { plugin, ...(label ? { label } : {}), ...(slug ? { slug } : {}), ...(connection ? { connection } : {}) })),
  });
}

/** Ends a sign-in with the address the browser ended on after the consent page. */
export function useFinishMcpOAuth() {
  return useChange((redirect: string) => request<{ connection: { id: string; label: string } }>('/api/plugins/oauth/finish', send('POST', { redirect })).then((b) => b.connection));
}

/** A part on or off for every space; `note`: a linked number its channel could not unlink as it went off. */
export function useSetPart() {
  return useChange(({ id, part, enabled }: { id: string; part: PluginPart; enabled: boolean }) =>
    request<{ note?: string }>('/api/plugins/parts', send('PATCH', { id, part, enabled })));
}

export function useSetOutside() {
  return useChange(({ space, server, enabled }: { space: string; server: string; enabled: boolean }) =>
    request('/api/plugins/outside', send('PATCH', { space, server, enabled })));
}

export function useAddConnection() {
  return useChange(({ plugin, label, values, slug }: { plugin: string; label: string; values: Record<string, string>; slug?: string }) =>
    request<{ connection: ConnectionView }>('/api/plugins/connections', send('POST', { plugin, label, values, ...(slug ? { slug } : {}) })).then((b) => b.connection));
}

export function useRemoveConnection() {
  return useChange((id: string) => request(`/api/plugins/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}

/** A new relay key for a sign-in: the spaces' files change, running sessions need a restart. */
export function useRotateRelayKey() {
  return useChange((id: string) => request(`/api/plugins/connections/${encodeURIComponent(id)}/rotate-key`, { method: 'POST' }));
}

export function useRemoveCustom() {
  return useChange((id: string) => request(`/api/plugins/custom/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}

export interface CustomMcpInput {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  /** The command (stdio) or the URL (http). */
  target: string;
  args: string[];
  /** Env variables (stdio) or headers (http); a secret one is stored once in a connection. */
  values: Array<{ name: string; value: string; secret: boolean }>;
  spaces: string[];
}

/**
 * Adds a custom MCP server: its manifest with the secret values as references,
 * a connection holding them, and the switch in each chosen space.
 */
export function useAddCustomMcp() {
  return useChange(async (input: CustomMcpInput) => {
    const settings = Object.fromEntries(input.values.map((v) => [v.name, v.secret ? { secret: v.name } : v.value]));
    const mcp = input.transport === 'stdio'
      ? { transport: 'stdio', command: input.target, args: input.args, env: settings }
      : { transport: 'http', url: input.target, headers: settings };
    await request('/api/plugins/custom', send('POST', { id: input.id, name: input.name, parts: { mcp } }));
    const secrets = Object.fromEntries(input.values.filter((v) => v.secret).map((v) => [v.name, v.value]));
    const connection = Object.keys(secrets).length > 0
      ? (await request<{ connection: ConnectionView }>('/api/plugins/connections', send('POST', { plugin: input.id, label: 'Settings', values: secrets }))).connection.id
      : null;
    for (const space of input.spaces) await request('/api/plugins', send('PATCH', { id: input.id, space, enabled: true, connections: connection ? [connection] : [] }));
  });
}

/** A plugin id from a name: lower case, digits and dashes, starting with a letter. */
export function idFromName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 40);
}

// ── Linking a number as a device of the phone (host: plugins-api.ts device-link routes) ──

/** Thrown when the bridge does not answer yet (it starts with a new sign-in): asking again in a moment helps. */
export class BridgeNotReady extends Error {}

async function linkRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init && { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
  const body = await res.json().catch(() => null);
  if (res.status === 503) throw new BridgeNotReady(body?.error?.message ?? 'The channel bridge does not answer yet');
  if (!res.ok) throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
  return body as T;
}

/** How far the link of a sign-in is, read again every two seconds while `watching`. */
export function useDeviceLinkStatus(connectionId: string, watching: boolean) {
  return useQuery({
    queryKey: [...adminKey, 'device-link', connectionId],
    queryFn: () => linkRequest<{ status: LinkStatus }>(`/api/v1/plugins/device-link/${encodeURIComponent(connectionId)}/status`).then((b) => b.status),
    enabled: watching,
    refetchInterval: watching ? 2_000 : false,
    retry: false,
  });
}

/** Starts linking: a QR code to scan, or a pairing code for the phone number. */
export function useStartDeviceLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ connectionId, method, phoneNumber }: { connectionId: string; method: 'qr' | 'code'; phoneNumber?: string }) =>
      linkRequest<{ status: LinkStatus }>(`/api/v1/plugins/device-link/${encodeURIComponent(connectionId)}/start`, send('POST', { method, ...(phoneNumber ? { phoneNumber } : {}) })).then((b) => b.status),
    onSuccess: (status, { connectionId }) => { qc.setQueryData([...adminKey, 'device-link', connectionId], status); },
  });
}

/** Ends the link on WhatsApp; the bridge deletes the device's keys. */
export function useUnlinkDevice() {
  return useChange((connectionId: string) => linkRequest(`/api/v1/plugins/device-link/${encodeURIComponent(connectionId)}/unlink`, send('POST', {})));
}
