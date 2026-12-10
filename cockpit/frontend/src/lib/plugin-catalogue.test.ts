import { describe, expect, it } from 'vitest';

import { groupEntries, loadsIn, pluginOff, visibleIn, type CatalogueEntry, type CatalogueSpace, type EntryState, type Origin } from './plugin-catalogue';

// How a space's entries fall into the groups of Settings › EML Plugins (groupEntries): every entry is in one group.

const ACCOUNT: CatalogueSpace = { id: 'a', claude: { kind: 'account', signedIn: true, label: 'Max plan' }, checkedAt: '2026-12-09T10:00:00.000Z', checking: false };

const entry = (id: string, origin: Origin, states: Record<string, { on: boolean; state: EntryState } | null>, over: Partial<CatalogueEntry> = {}): CatalogueEntry => ({
  id, name: id, origin, parts: ['mcp'], scope: { kind: 'space' }, locked: false, imported: false, addedBy: null, removable: false,
  version: null, installedAt: null, claudePlugin: null, target: '', spaces: states, ...over,
});
const on = { on: true, state: 'on' } as const;
const off = { on: false, state: 'off' } as const;
const ids = (entries: CatalogueEntry[]) => entries.map((e) => e.id);

describe('groupEntries', () => {
  it('puts what needs the user first: a missing sign-in, a missing connector, and counts them', () => {
    const entries = [
      entry('plugin:gmail', 'official', { a: { on: true, state: 'needs-sign-in' } }),
      entry('outside:claude.ai Drive', 'connector', { a: { on: true, state: 'missing-in-account' } }),
      entry('plugin:time', 'official', { a: on }),
    ];
    const groups = groupEntries(entries, ACCOUNT);
    expect(ids(groups.needs)).toEqual(['plugin:gmail', 'outside:claude.ai Drive']);
    expect(ids(groups.on)).toEqual(['plugin:time']);
    expect(groups.needsCount).toBe(2);
  });

  it('keeps the off ones apart, sorted by origin: official, custom, connector, Claude Code plugin, claude mcp add', () => {
    const entries = [
      entry('outside:lookup', 'claude-server', { a: off }),
      entry('outside:plugin:x:x', 'claude-plugin', { a: off }),
      entry('outside:claude.ai Slack', 'connector', { a: off }),
      entry('plugin:qonto', 'custom', { a: off }),
      entry('plugin:notion', 'official', { a: off }),
    ];
    expect(ids(groupEntries(entries, ACCOUNT).off)).toEqual(['plugin:notion', 'plugin:qonto', 'outside:claude.ai Slack', 'outside:plugin:x:x', 'outside:lookup']);
  });

  it('puts a Claude Code plugin\'s server whose plugin is off with the off ones, whatever its own switch', () => {
    const entries = [
      entry('outside:plugin:tools:docs', 'claude-plugin', { a: { on: true, state: 'plugin-off' } }, { claudePlugin: 'tools@market' }),
      entry('outside:plugin:tools:lint', 'claude-plugin', { a: { on: false, state: 'plugin-off' } }, { claudePlugin: 'tools@market' }),
    ];
    const groups = groupEntries(entries, ACCOUNT);
    expect(ids(groups.on)).toEqual([]);
    expect(ids(groups.off)).toEqual(['outside:plugin:tools:docs', 'outside:plugin:tools:lint']);
    expect(groups.needsCount).toBe(0);
    expect(pluginOff(entries[0], 'a')).toBe(true);
    expect(pluginOff(entry('outside:plugin:tools:docs', 'claude-plugin', { a: on }), 'a')).toBe(false);
  });

  it('lists project servers apart, on or off, only where the space has them', () => {
    const project = { kind: 'project' as const, projectId: 'p', projectName: 'Voice', file: '.mcp.json' };
    const entries = [
      entry('project:p:fb', 'project', { a: on, b: null }, { scope: project }),
      entry('project:q:gsc', 'project', { a: null, b: on }, { scope: { ...project, projectId: 'q' } }),
      entry('project:p:off', 'project', { a: off, b: null }, { scope: project }),
    ];
    const groups = groupEntries(entries, ACCOUNT);
    expect(ids(groups.found)).toEqual(['project:p:fb', 'project:p:off']);
    expect(groups.on).toEqual([]);
    expect(groups.off).toEqual([]);
  });

  it('keeps the brain in the on group, and leaves out what is off and the space cannot load: a token, a signed-out Claude Code', () => {
    const entries = [
      entry('plugin:brain', 'official', { a: on }, { locked: true }),
      entry('outside:claude.ai Docs', 'connector', { a: { on: false, state: 'claude-signed-out' } }),
      entry('outside:claude.ai Mail', 'connector', { a: { on: false, state: 'not-on-token' } }),
    ];
    const groups = groupEntries(entries, ACCOUNT);
    expect(ids(groups.on)).toEqual(['plugin:brain']);
    expect(groups.off).toEqual([]);
    expect(loadsIn(entries[1], 'a')).toBe(false);
    expect(loadsIn(entries[0], 'a')).toBe(true);
    expect(visibleIn(entries[1], 'a')).toBe(false);
  });

  it('keeps what is on visible in the on group although the space cannot load it, so it can be switched off', () => {
    const entries = [
      entry('outside:claude.ai Slack', 'connector', { a: { on: true, state: 'not-on-token' } }),
      entry('outside:plugin:x:x', 'claude-plugin', { a: { on: true, state: 'claude-signed-out' } }),
      entry('plugin:time', 'official', { a: on }),
    ];
    const groups = groupEntries(entries, ACCOUNT);
    expect(ids(groups.on)).toEqual(['outside:claude.ai Slack', 'outside:plugin:x:x', 'plugin:time']);
    expect(groups.needs).toEqual([]);
    expect(loadsIn(entries[0], 'a')).toBe(false);
    expect(visibleIn(entries[0], 'a')).toBe(true);
    expect(visibleIn(entry('x', 'connector', { b: on }), 'a')).toBe(false);
  });

  it('counts a signed-out Claude Code as one more thing that needs the user', () => {
    const out: CatalogueSpace = { ...ACCOUNT, claude: { kind: 'account', signedIn: false, label: null } };
    const groups = groupEntries([entry('plugin:gmail', 'official', { a: { on: true, state: 'needs-sign-in' } })], out);
    expect(groups.claudeSignedOut).toBe(true);
    expect(groups.needsCount).toBe(2);
  });

  it('says a token space runs without connectors and Claude Code plugins', () => {
    expect(groupEntries([], { ...ACCOUNT, claude: { kind: 'token' } }).claudeSide).toBe('token');
    expect(groupEntries([], ACCOUNT).claudeSide).toBeNull();
  });
});
