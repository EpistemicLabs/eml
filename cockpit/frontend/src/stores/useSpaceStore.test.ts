// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadSpaces, setSpaceRun } from './useSpaceStore';

// The space list keeps what the host says about each space.
describe('loadSpaces', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps whether a space is shared, and only the fields it knows', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ spaces: [
      { id: 'main', name: 'Main', main: true, agent: 'atlas', shared: false, taskSystem: true },
      { id: 'eml', name: 'EML', main: false, agent: 'atlas', shared: true },
    ] }))));
    const spaces = await loadSpaces();
    expect(spaces.map((s) => s.shared)).toEqual([false, true]);
    expect(spaces[0]).not.toHaveProperty('taskSystem');
  });

  it('keeps per agent CLI whether Chrome and the claude.ai connectors work on what the space runs on', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ spaces: [
      { id: 'main', name: 'Main', main: true, agent: 'atlas', shared: false, chrome: { claude: true, codex: false, qwen: false } },
      { id: 'tok', name: 'Tokens', main: false, agent: 'atlas', shared: false, chrome: { claude: false, codex: false, qwen: false } },
      { id: 'old', name: 'Old host', main: false, agent: 'atlas', shared: false },
    ] }))));
    const spaces = await loadSpaces();
    expect(spaces.map((s) => s.chrome?.claude)).toEqual([true, false, undefined]);
  });

  it('keeps what a space\'s sessions start with and may do, the defaults where the host says none', async () => {
    const run = { start: 'codex', ask: false, chrome: false, codex: { sandboxNetwork: true, reasoningEffort: 'high' } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ spaces: [
      { id: 'main', name: 'Main', main: true, agent: 'atlas', shared: false, run },
      { id: 'old', name: 'Old host', main: false, agent: 'atlas', shared: false, run: null },
    ] }))));
    const spaces = await loadSpaces();
    expect(spaces[0].run).toEqual(run);
    expect(spaces[1].run).toEqual({ start: 'claude', ask: true, chrome: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' } });
  });
});

describe('setSpaceRun', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('changes a part of what a space\'s sessions may do, and says the host\'s refusal', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { run: { start?: string } };
        return body.run.start === 'gpt'
          ? new Response(JSON.stringify({ error: { code: 'INVALID_INPUT', message: 'start must be one of claude, codex, qwen' } }), { status: 400 })
          : new Response(JSON.stringify({ space: { id: 'main', name: 'Main' } }));
      }
      return new Response(JSON.stringify({ spaces: [] }));
    }));
    const space = { id: 'main', name: 'Main', main: true, agent: 'atlas', upgrade: null, shared: false };
    expect(await setSpaceRun(space, { ask: false })).toEqual({ ok: true });
    expect(calls[0]).toEqual(['/api/spaces/main', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ run: { ask: false } }) })]);
    expect(await setSpaceRun(space, { start: 'gpt' as 'claude' })).toEqual({ error: 'start must be one of claude, codex, qwen' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await setSpaceRun(space, { ask: false })).toEqual({ error: 'Could not change the space: the cockpit is not reachable.' });
  });
});
