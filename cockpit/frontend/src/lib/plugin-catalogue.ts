// Settings › EML Plugins: the plugin catalogue (host: domain/plugin-catalogue.ts, plugins-api.ts). Every plugin,
// claude.ai connector, Claude Code plugin, `claude mcp add` server and project server is one entry with its state in each space.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { pluginCatalogueKey, skillCatalogueKey } from './catalogue-keys';
import { adminKey, request, send, type PluginPart, type RepairNotice } from './plugins-admin';

/** Where an entry comes from: a cockpit plugin's tier, Claude Code's own config, or the project that defines it. */
export type Origin = 'official' | 'custom' | 'community' | 'dev' | 'connector' | 'claude-plugin' | 'claude-server' | 'project';

/**
 * Why an entry is on, off or cannot load in a space: `needs-sign-in` and `missing-in-account` are switched on but cannot
 * work; `claude-signed-out` and `not-on-token`: the space's Claude Code cannot load connectors and Claude Code plugins at
 * all; `plugin-off`: a Claude Code plugin's server whose plugin is switched off in the space (in Settings › Skills);
 * `off-in-claude-code`: one whose plugin the space's Claude folder enables nowhere (only Claude Code's /plugin can).
 */
export type EntryState = 'on' | 'off' | 'needs-sign-in' | 'missing-in-account' | 'claude-signed-out' | 'not-on-token' | 'plugin-off' | 'off-in-claude-code';

/** The states of a Claude Code plugin's server that its plugin, not its own switch, keeps off. */
export type PluginOffState = 'plugin-off' | 'off-in-claude-code';

/** How a space's Claude Code signs in. */
export type ClaudeSide =
  | { kind: 'account'; signedIn: boolean; label: string | null }
  | { kind: 'token' }
  | { kind: 'api' }
  | { kind: 'none' };

export type EntryScope = { kind: 'space' } | { kind: 'project'; projectId: string; projectName: string; file: string; sameNameIn: Record<string, string[]> };

/**
 * A space's reading of an entry; null where the entry is not in scope (another project's server). A server its plugin
 * keeps off names that Claude Code plugin in that space (name@marketplace, as Settings › Skills names it).
 */
export type SpaceEntryState =
  | { on: boolean; state: Exclude<EntryState, PluginOffState> }
  | { on: boolean; state: PluginOffState; claudePlugin: string }
  | null;

export interface CatalogueEntry {
  /** `plugin:<id>`, `outside:<name>` or `project:<projectId>:<name>`. */
  id: string;
  name: string;
  origin: Origin;
  parts: PluginPart[];
  scope: EntryScope;
  /** Cannot be switched off (the brain). */
  locked: boolean;
  /** Made by the one-time import of the servers configured outside the plugins. */
  imported: boolean;
  addedBy: { agent: string; sessionId: string; at: string } | null;
  /** The cockpit can remove it (a custom plugin). */
  removable: boolean;
  version: string | null;
  installedAt: string | null;
  /** A URL's origin or a command without its arguments. */
  target: string;
  spaces: Record<string, SpaceEntryState>;
}

export interface CatalogueSpace {
  id: string;
  claude: ClaudeSide;
  /** When Claude Code was last asked; null while it is being asked for the first time, or could not be asked. */
  checkedAt: string | null;
  checking: boolean;
}

export interface Catalogue {
  spaces: CatalogueSpace[];
  entries: CatalogueEntry[];
  importNotice: { count: number } | null;
  repairNotice: RepairNotice | null;
}


/** The catalogue; while a space's Claude folder is being read the answer is asked for again every two seconds. */
export function useCatalogue() {
  return useQuery({
    queryKey: pluginCatalogueKey,
    queryFn: () => request<Catalogue>('/api/v1/plugins/catalogue'),
    refetchInterval: (query) => (query.state.data?.spaces.some((space) => space.checking) ? 2_000 : false),
  });
}

/** Every change invalidates the admin lists and the panes' own answer (pane-views.ts). */
function refreshAll(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: adminKey });
  void qc.invalidateQueries({ queryKey: ['cockpit-plugins'] });
}

/**
 * "Check again": the space's Claude folder and its projects' files are read again in the background, and the Claude Code
 * plugins the Claude folders enable, so Settings › Skills reads its catalogue again too.
 */
export function useCheckAgain() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (space: string) => request('/api/v1/plugins/catalogue/check', send('POST', { space })),
    onSettled: () => {
      refreshAll(qc);
      void qc.invalidateQueries({ queryKey: skillCatalogueKey });
    },
  });
}

/** An entry on or off in a space; `connections` names the sign-ins a plugin uses there. The answer is the catalogue again. */
export function useSetEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ space, entry, enabled, connections }: { space: string; entry: string; enabled: boolean; connections?: string[] }) =>
      request<Catalogue>('/api/v1/plugins/catalogue', send('PATCH', { space, entry, enabled, ...(connections !== undefined ? { connections } : {}) })),
    onSuccess: (answer) => { qc.setQueryData(pluginCatalogueKey, answer); },
    onSettled: () => refreshAll(qc),
  });
}

/** What an entry's origin is called. */
export const ORIGIN_LABEL: Record<Origin, string> = {
  official: 'Official',
  custom: 'Custom MCP',
  community: 'Community',
  dev: 'Local dev',
  connector: 'claude.ai connector',
  'claude-plugin': 'Claude Code plugin',
  'claude-server': 'Added with claude mcp add',
  project: 'Found in a project',
};

/** The order the Off group lists origins in. */
const ORIGIN_ORDER: Origin[] = ['official', 'community', 'dev', 'custom', 'connector', 'claude-plugin', 'claude-server', 'project'];

/** The entry's reading in a space: null where it is not in scope. */
export const stateIn = (entry: CatalogueEntry, spaceId: string): SpaceEntryState => entry.spaces[spaceId] ?? null;

/** Whether the space's Claude Code can load the entry at all: not on a token, not signed out, and in scope. */
export function loadsIn(entry: CatalogueEntry, spaceId: string): boolean {
  const state = stateIn(entry, spaceId);
  return state !== null && state.state !== 'not-on-token' && state.state !== 'claude-signed-out';
}

/** Whether the entry is on in the space although the space's Claude Code cannot load it: shown muted, its switch still works. */
export function onButNotLoading(entry: CatalogueEntry, spaceId: string): boolean {
  const state = stateIn(entry, spaceId);
  return state !== null && state.on && !loadsIn(entry, spaceId);
}

/** Whether the entry is a Claude Code plugin's server whose plugin is off in the space: it has no switch there. */
export const pluginOff = (entry: CatalogueEntry, spaceId: string): boolean => offWith(entry, spaceId) !== null;

/** The Claude Code plugin that keeps the entry off in the space (name@marketplace) and why; null where none does. */
export function offWith(entry: CatalogueEntry, spaceId: string): { plugin: string; state: PluginOffState } | null {
  const state = stateIn(entry, spaceId);
  return state?.state === 'plugin-off' || state?.state === 'off-in-claude-code' ? { plugin: state.claudePlugin, state: state.state } : null;
}

/** Whether the page shows the entry for the space: what it can load, and what is on there even if it cannot load it, so it can be switched off. */
export const visibleIn = (entry: CatalogueEntry, spaceId: string): boolean => loadsIn(entry, spaceId) || onButNotLoading(entry, spaceId);

/** The entries of one space in the groups the page shows. */
export interface Groups {
  /** On but unable to work: a sign-in is missing, or the Claude account lacks the connector. */
  needs: CatalogueEntry[];
  on: CatalogueEntry[];
  /** Off, and a Claude Code plugin's server whose plugin is off, whatever its own switch. */
  off: CatalogueEntry[];
  /** Project servers, on or off. */
  found: CatalogueEntry[];
  /** The space's Claude Code is signed out: its connectors and Claude Code plugins cannot be read. */
  claudeSignedOut: boolean;
  /** The space runs on a token or an API endpoint, where connectors and Claude Code plugins do not load. */
  claudeSide: 'token' | 'api' | null;
  /** What needs the user: the entries, and the signed-out Claude Code. */
  needsCount: number;
}

export function groupEntries(entries: CatalogueEntry[], space: CatalogueSpace): Groups {
  const here = entries.filter((entry) => visibleIn(entry, space.id));
  const projectEntry = (entry: CatalogueEntry) => entry.scope.kind === 'project';
  const state = (entry: CatalogueEntry) => stateIn(entry, space.id)?.state;
  const own = here.filter((entry) => !projectEntry(entry));
  const needs = own.filter((entry) => state(entry) === 'needs-sign-in' || state(entry) === 'missing-in-account');
  const claudeSignedOut = space.claude.kind === 'account' && !space.claude.signedIn;
  return {
    needs,
    on: own.filter((entry) => stateIn(entry, space.id)?.on && !needs.includes(entry) && !pluginOff(entry, space.id)),
    off: own
      .filter((entry) => !stateIn(entry, space.id)?.on || pluginOff(entry, space.id))
      .sort((a, b) => ORIGIN_ORDER.indexOf(a.origin) - ORIGIN_ORDER.indexOf(b.origin)),
    found: here.filter(projectEntry),
    claudeSignedOut,
    claudeSide: space.claude.kind === 'token' || space.claude.kind === 'api' ? space.claude.kind : null,
    needsCount: needs.length + (claudeSignedOut ? 1 : 0),
  };
}
