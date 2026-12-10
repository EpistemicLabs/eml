// Settings › Skills: the skill catalogue (host: domain/skill-catalogue.ts, skills-api.ts). Every skill a space's
// sessions may load is one entry, in its group, with a state in each space; a Claude Code plugin's skills follow it.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { catalogueKey as pluginCatalogueKey } from './plugin-catalogue';
import { request, send } from './plugins-admin';
import { ageOf } from './time';

/** Where a skill comes from: the cockpit's own, the library, claude.ai's sync, a Claude Code plugin, a project. */
export type SkillGroup = 'eml' | 'library' | 'synced' | 'ccplugin' | 'project';

/**
 * A skill's state in a space: `on` / `off` its switch; the others say why it has none there: an EML skill, a plugin's
 * skill by its plugin (`plugin-off` also a plugin the space's Claude folder leaves off, and its skills), a skill only
 * Claude Code loads in a space without it, one the space's account lacks, a plugin not installed there.
 */
export type CellState = 'on' | 'off' | 'always-on' | 'with-plugin' | 'plugin-off' | 'claude-only' | 'not-in-account' | 'not-installed';

/** Why a skill cannot be switched: an EML skill, a plugin's skill (it follows its plugin). */
export type SkillLock = 'always-on' | 'follows-plugin';

export interface SkillEntry {
  /** `eml:<folder>`, `lib:<folder>`, `synced:<name>`, `ccplugin:<plugin>`, `ccplugin:<plugin>:<skill>`, `project:<projectId>:<folder>`. */
  id: string;
  name: string;
  description: string | null;
  group: SkillGroup;
  /** A plugin's skill: its plugin's id. */
  parent: string | null;
  locked: SkillLock | null;
  /** A space made later gets it on. */
  newSpaces: boolean;
  project: { id: string; name: string } | null;
  /** A project skill named like a library skill: that skill's id. Claude Code switches both together. */
  sameNameAs: string | null;
  /** A Claude Code plugin no space's Claude folder enables in every session: the projects that enable it; else empty. */
  onlyInProjects: string[];
  /** Its state in each space it can be in; a project's skill is only in the spaces of its project. */
  spaces: Record<string, CellState>;
}

export interface SkillCatalogue {
  spaces: Array<{ id: string; name: string }>;
  entries: SkillEntry[];
  /** When the Claude folders and the projects were last read. */
  checkedAt: string;
  /** Check again is reading them now. */
  checking: boolean;
}

const skillsKey = ['skills-catalogue'] as const;

/**
 * What a settled change has read again: the catalogue; where it may change a Claude Code plugin (its switch, or Check
 * again reading the Claude folders), Settings › EML Plugins' catalogue too, whose servers follow their plugin.
 */
async function refreshAfter(qc: ReturnType<typeof useQueryClient>, skill: string | null): Promise<void> {
  const plugins = skill === null || skill.startsWith('ccplugin:') ? [qc.invalidateQueries({ queryKey: pluginCatalogueKey })] : [];
  await Promise.all([qc.invalidateQueries({ queryKey: skillsKey }), ...plugins]);
}

/** The catalogue; while Check again reads, the answer is asked for again every two seconds. */
export function useSkillCatalogue() {
  return useQuery({
    queryKey: skillsKey,
    queryFn: () => request<SkillCatalogue>('/api/v1/skills/catalogue'),
    refetchInterval: (query) => (query.state.data?.checking ? 2_000 : false),
  });
}

/**
 * A skill on or off in a space; the answer is the catalogue again. The catalogue is read once more when it settles, so
 * an answer that arrives after a later switch's cannot leave a switch as the host does not have it.
 */
export function useSetSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ space, skill, enabled }: { space: string; skill: string; enabled: boolean }) =>
      request<SkillCatalogue>('/api/v1/skills/catalogue', send('PATCH', { space, skill, enabled })),
    onSuccess: (answer) => { qc.setQueryData(skillsKey, answer); },
    onSettled: (_answer, _error, { skill }) => refreshAfter(qc, skill),
  });
}

/** Whether a space made later gets the skill on; the answer is the catalogue again, read once more when it settles. */
export function useSetNewSpaces() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ skill, enabled }: { skill: string; enabled: boolean }) =>
      request<SkillCatalogue>('/api/v1/skills/new-spaces', send('PATCH', { skill, enabled })),
    onSuccess: (answer) => { qc.setQueryData(skillsKey, answer); },
    onSettled: (_answer, _error, { skill }) => refreshAfter(qc, skill),
  });
}

/** "Check again": the library, the Claude folders and the projects are read anew, then the catalogue. */
export function useCheckSkills() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => request('/api/v1/skills/check', send('POST', {})),
    onSettled: () => refreshAfter(qc, null),
  });
}

/** The host's words as a sentence of their own. */
export const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/**
 * Whether the folders were read lately, as the line under the space picker says it: reading while Check again runs
 * (`starting`: it was asked for), why it did not start (`failed`), else how long ago.
 */
export function checkedWords(catalogue: Pick<SkillCatalogue, 'checkedAt' | 'checking'>, starting: boolean, failed: Error | null): string {
  if (catalogue.checking || starting) return 'Reading…';
  if (failed) return `Check again did not start: ${sentence(failed.message)}`;
  return `Checked ${ageOf(catalogue.checkedAt)}.`;
}

/** What a group is called, in the order the page shows the groups. */
export const GROUP_LABEL: Record<SkillGroup, string> = {
  eml: 'EML',
  library: 'Library',
  synced: 'claude.ai',
  ccplugin: 'Claude Code plugins',
  project: 'Projects',
};

const GROUP_ORDER: SkillGroup[] = ['eml', 'library', 'synced', 'ccplugin', 'project'];

/** A cell where the space cannot have the skill at all: the list of that space leaves it out. */
const ABSENT: CellState[] = ['claude-only', 'not-in-account', 'not-installed'];

/** Whether the skill can be switched in a space with that state. */
export const switchable = (entry: SkillEntry, state: CellState | undefined): boolean => !entry.locked && (state === 'on' || state === 'off');

/** A plugin its space's Claude folder leaves off: the cockpit does not switch it on. */
export const OFF_IN_CLAUDE_CODE = 'Off in Claude Code';

/** Why a cell has no switch, in words; null where it has one. */
export function cellWords(entry: SkillEntry, state: CellState): string | null {
  switch (state) {
    case 'always-on': return 'Always on';
    case 'with-plugin': return 'Follows its plugin';
    case 'plugin-off': return entry.group === 'ccplugin' && !entry.parent ? OFF_IN_CLAUDE_CODE : 'Plugin off';
    case 'claude-only': return 'Claude Code only';
    case 'not-in-account': return 'Not in this account';
    case 'not-installed': return 'Not installed';
    case 'on':
    case 'off':
      return null;
  }
}

/**
 * A cell without a switch as the Spaces table marks it: On or Off where it is set elsewhere (an EML skill, a plugin's
 * skill, a plugin its Claude folder leaves off), – where the space cannot load it; null where it has a switch.
 */
export function cellMark(entry: SkillEntry, state: CellState | undefined): 'On' | 'Off' | '–' | null {
  if (state === undefined) return '–';
  if (switchable(entry, state)) return null;
  switch (state) {
    case 'always-on':
    case 'with-plugin':
    case 'on':
      return 'On';
    case 'plugin-off':
    case 'off':
      return 'Off';
    case 'claude-only':
    case 'not-in-account':
    case 'not-installed':
      return '–';
  }
}

/** Why a cell has no switch, in full words; a project's skill outside its project's spaces says where it is. */
export function cellReason(entry: SkillEntry, state: CellState | undefined): string {
  if (state === undefined) return entry.project ? `Only in ${entry.project.name}` : 'Not in this space';
  return cellWords(entry, state) ?? '';
}

/** The skills of one group, in the catalogue's order. */
export interface SkillGroupRows {
  group: SkillGroup;
  entries: SkillEntry[];
}

/**
 * A space's skills in their groups: what it can have (a skill its account or Claude folder lacks is left out), found
 * by `query` in the name or the description. A plugin's skill comes with its plugin, and a plugin found by its name
 * brings its skills.
 */
export function groupSkills(entries: SkillEntry[], spaceId: string, query: string): SkillGroupRows[] {
  const here = entries.filter((entry) => {
    const state = entry.spaces[spaceId];
    return state !== undefined && !ABSENT.includes(state);
  });
  const words = query.trim().toLowerCase();
  const matches = (entry: SkillEntry) => !words || `${entry.name}\n${entry.description ?? ''}`.toLowerCase().includes(words);
  const found = new Set(here.filter(matches).map((entry) => entry.id));
  const shown = here.filter((entry) => found.has(entry.id)
    || (entry.parent !== null && found.has(entry.parent))
    || here.some((child) => child.parent === entry.id && found.has(child.id)));
  return GROUP_ORDER.map((group) => ({ group, entries: shown.filter((entry) => entry.group === group) }));
}

const SHORT = 80;

/** A description's first sentence, cut at a word when it is long; the skill's page shows it whole. */
export function shortDescription(text: string | null): string {
  if (!text) return '';
  const first = text.trim().split(/(?<=[.!?])\s/)[0];
  if (first.length <= SHORT) return first;
  const cut = first.slice(0, SHORT);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : SHORT).replace(/[\s,;:]+$/, '')}…`;
}

/** The folder a skill lives in: a library skill's under the cockpit's home, a project's in its project; null otherwise. */
export function skillFolder(entry: SkillEntry, home: string): string | null {
  if (entry.group === 'eml' || entry.group === 'library') return `${home}/library/skills/${entry.id.slice(entry.id.indexOf(':') + 1)}`;
  if (entry.group === 'project' && entry.project) return `.claude/skills/${entry.id.slice(`project:${entry.project.id}:`.length)}`;
  return null;
}
