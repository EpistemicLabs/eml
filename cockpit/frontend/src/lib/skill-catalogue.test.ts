import { describe, expect, it } from 'vitest';

import { cellWords, groupSkills, shortDescription, skillFolder, switchable, type CellState, type SkillEntry } from './skill-catalogue';

// How Settings › Skills reads the skill catalogue: which skills a space lists, in which group, what a cell without a
// switch says, and where a skill lives.

const skill = (id: string, group: SkillEntry['group'], spaces: Record<string, CellState>, over: Partial<SkillEntry> = {}): SkillEntry => ({
  id, name: id.split(':').at(-1) ?? id, description: null, group, parent: null, locked: null, newSpaces: true, project: null, sameNameAs: null, onlyInProjects: [], spaces, ...over,
});
const ids = (entries: SkillEntry[]) => entries.map((e) => e.id);

describe('groupSkills', () => {
  const entries = [
    skill('eml:eml-consolidate', 'eml', { a: 'always-on' }, { locked: 'always-on' }),
    skill('lib:review', 'library', { a: 'on' }, { description: 'Reviews a diff for bugs.' }),
    skill('lib:deploy', 'library', { a: 'off' }),
    skill('synced:pdf', 'synced', { a: 'not-in-account' }),
    skill('synced:docx', 'synced', { a: 'on' }),
    skill('ccplugin:tools@market', 'ccplugin', { a: 'on' }, { name: 'tools@market' }),
    skill('ccplugin:tools@market:lint', 'ccplugin', { a: 'with-plugin' }, { parent: 'ccplugin:tools@market', locked: 'follows-plugin' }),
    skill('ccplugin:other@market', 'ccplugin', { a: 'not-installed' }, { name: 'other@market' }),
    skill('project:voice:notes', 'project', { a: 'on' }, { project: { id: 'voice', name: 'Voice' } }),
    skill('project:web:build', 'project', {}, { project: { id: 'web', name: 'Web' } }),
  ];

  it('puts each skill the space can have into its group, in the order the page shows them', () => {
    const groups = groupSkills(entries, 'a', '');
    expect(groups.map((g) => g.group)).toEqual(['eml', 'library', 'synced', 'ccplugin', 'project']);
    expect(ids(groups[1].entries)).toEqual(['lib:review', 'lib:deploy']);
    expect(ids(groups[2].entries)).toEqual(['synced:docx']);
    expect(ids(groups[3].entries)).toEqual(['ccplugin:tools@market', 'ccplugin:tools@market:lint']);
    expect(ids(groups[4].entries)).toEqual(['project:voice:notes']);
  });

  it('finds a skill by its name or its description, and keeps a plugin\'s skill under its plugin', () => {
    expect(ids(groupSkills(entries, 'a', 'BUGS').flatMap((g) => g.entries))).toEqual(['lib:review']);
    expect(ids(groupSkills(entries, 'a', 'lint').flatMap((g) => g.entries))).toEqual(['ccplugin:tools@market', 'ccplugin:tools@market:lint']);
    expect(ids(groupSkills(entries, 'a', 'tools').flatMap((g) => g.entries))).toEqual(['ccplugin:tools@market', 'ccplugin:tools@market:lint']);
    expect(groupSkills(entries, 'a', 'nothing like it').every((g) => g.entries.length === 0)).toBe(true);
  });
});

describe('cellWords', () => {
  it('says why a cell has no switch, and nothing where it has one', () => {
    const plugin = skill('ccplugin:p', 'ccplugin', {});
    const pluginSkill = skill('ccplugin:p:s', 'ccplugin', {}, { parent: 'ccplugin:p', locked: 'follows-plugin' });
    const lib = skill('lib:x', 'library', {});
    expect(cellWords(lib, 'on')).toBeNull();
    expect(cellWords(lib, 'off')).toBeNull();
    expect(cellWords(lib, 'always-on')).toBe('Always on');
    expect(cellWords(lib, 'with-plugin')).toBe('Follows its plugin');
    expect(cellWords(lib, 'plugin-off')).toBe('Plugin off');
    expect(cellWords(lib, 'claude-only')).toBe('Claude Code only');
    expect(cellWords(lib, 'not-in-account')).toBe('Not in this account');
    expect(cellWords(lib, 'not-installed')).toBe('Not installed');
    expect(cellWords(plugin, 'on')).toBeNull();
    expect(cellWords(plugin, 'off')).toBeNull();
    expect(cellWords(plugin, 'plugin-off')).toBe('Off in Claude Code');
    expect(cellWords(pluginSkill, 'plugin-off')).toBe('Plugin off');
    expect(switchable(lib, 'on')).toBe(true);
    expect(switchable(plugin, 'off')).toBe(true);
    expect(switchable(plugin, 'plugin-off')).toBe(false);
    expect(switchable(pluginSkill, 'with-plugin')).toBe(false);
    expect(switchable(lib, 'claude-only')).toBe(false);
  });
});

describe('shortDescription', () => {
  it('keeps the first sentence, and cuts a long one at a word', () => {
    expect(shortDescription('Reviews a diff. Use it before a merge.')).toBe('Reviews a diff.');
    const long = shortDescription('Use this skill whenever you are about to create any chart, graph, plot, dashboard or data visualization in any medium');
    expect(long.length).toBeLessThanOrEqual(81);
    expect(long.endsWith('…')).toBe(true);
    expect(shortDescription(null)).toBe('');
  });
});

describe('skillFolder', () => {
  it('names the folder a skill lives in: the library\'s under the home, a project\'s in the project', () => {
    expect(skillFolder(skill('lib:review', 'library', {}), '/home/u/.eml-cockpit')).toBe('/home/u/.eml-cockpit/library/skills/review');
    expect(skillFolder(skill('eml:eml-consolidate', 'eml', {}), '/h')).toBe('/h/library/skills/eml-consolidate');
    expect(skillFolder(skill('project:voice:notes', 'project', {}, { project: { id: 'voice', name: 'Voice' } }), '/h')).toBe('.claude/skills/notes');
    expect(skillFolder(skill('synced:pdf', 'synced', {}), '/h')).toBeNull();
  });
});
