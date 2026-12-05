import { afterEach, describe, expect, it, vi } from 'vitest';

import { dismissed, FEEDBACK_PROMPT, likePromptDue, resolvedTasks, startFeedbackTask } from './referral';
import type { Board } from './task-board';

const NOW = Date.parse('2026-12-05T10:00:00Z');
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
const due = (over: Partial<Parameters<typeof likePromptDue>[0]> = {}) => likePromptDue({ resolved: 3, answered: false, dismissal: null, now: NOW, ...over });

describe('"Do you like EML?"', () => {
  it('shows from the third resolved task on, until it is answered', () => {
    expect([due({ resolved: 2 }), due({ resolved: 3 }), due({ resolved: 12 })]).toEqual([false, true, true]);
    expect(due({ answered: true })).toBe(false);
  });

  it('after a first ×, comes back once more than 30 days later; after a second, never', () => {
    const once = dismissed(null, NOW - 31 * DAY);
    expect(once).toEqual({ dismissedAt: at(31), dismissCount: 1 });
    expect(due({ dismissal: { dismissedAt: at(30), dismissCount: 1 } })).toBe(false);
    expect(due({ dismissal: { dismissedAt: at(29), dismissCount: 1 } })).toBe(false);
    expect(due({ dismissal: once })).toBe(true);
    const twice = dismissed(once, NOW - 400 * DAY + 400 * DAY);
    expect(twice.dismissCount).toBe(2);
    expect(due({ dismissal: { ...twice, dismissedAt: at(400) } })).toBe(false);
    // Answered wins over a dismissal that would let it show.
    expect(due({ dismissal: once, answered: true })).toBe(false);
  });

  it('counts the resolved tasks the page has, each once, whether open on the board or kept as closed', () => {
    const board = {
      tasks: [{ id: 'a', spaceId: 's', status: 'resolved' }, { id: 'b', spaceId: 's', status: 'active' }],
      closed: [{ id: 'a', spaceId: 's', status: 'resolved' }, { id: 'a', spaceId: 't', status: 'resolved' }, { id: 'c', spaceId: 's', status: 'invalidated' }, { id: 'd', spaceId: 's', status: 'resolved' }],
    } as unknown as Pick<Board, 'tasks' | 'closed'>;
    expect(resolvedTasks(board)).toBe(3);
    expect(resolvedTasks({ tasks: [] })).toBe(0);
  });
});

describe('👎: the "Feedback to EML" task', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('is made in the user\'s own space, in its feedback project (made the first time), and started with the report-issue skill', async () => {
    const calls: Array<{ method: string; url: string; space: string | null; body?: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ method: init?.method ?? 'GET', url, space: headers.get('x-cockpit-space'), ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (url === '/api/brain/object/project/eml-feedback') return new Response(JSON.stringify({ error: 'project "eml-feedback" not found' }), { status: 404 });
      if (url === '/api/brain/object/project') return new Response(JSON.stringify({ object: {}, created: true }), { status: 201 });
      if (url === '/api/brain/engram/task') return new Response(JSON.stringify({ id: 'task-1' }), { status: 201 });
      if (url === '/api/v1/tasks/task-1/start') return new Response(JSON.stringify({ sessionId: 's1' }), { status: 202 });
      return new Response('{}', { status: 404 });
    }));
    expect(await startFeedbackTask('own', 'lara')).toEqual({ kind: 'started', sessionId: 's1' });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/brain/object/project/eml-feedback', 'POST /api/brain/object/project', 'POST /api/brain/engram/task', 'POST /api/v1/tasks/task-1/start',
    ]);
    expect(calls.slice(0, 3).map((c) => c.space)).toEqual(['own', 'own', 'own']);
    expect(calls[2].body).toMatchObject({ display_title: 'Feedback to EML', scope: 'project.eml-feedback', assignee_ids: ['lara'] });
    expect(calls[3].body).toEqual({ spaceId: 'own', prompt: FEEDBACK_PROMPT, promptByUser: true, title: 'Feedback to EML' });
    expect(FEEDBACK_PROMPT).toMatch(/^Use the report-issue skill\./);
  });

  it('says why when the brain refuses it, and starts nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/eml-feedback')
      ? new Response(JSON.stringify({ object: {} }))
      : new Response(JSON.stringify({ error: 'Invalid engram' }), { status: 400 }))));
    expect(await startFeedbackTask('own', 'lara')).toEqual({ kind: 'refused', message: 'The feedback task could not be made: Invalid engram' });
  });
});
