// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { readSettings } from '@/components/settings/utils/settingsStorage';

const fx = vi.hoisted(() => ({
  signedIn: true,
  answered: false,
  resolved: 3,
  posts: [] as Array<{ url: string; body: Record<string, unknown> }>,
  started: [] as Array<[string, string]>,
}));

vi.mock('@/stores/useSpaceStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSpaces: () => [{ id: 'own', name: 'Main', main: true }, { id: 'team', name: 'Team', main: false }],
}));
vi.mock('@/lib/referral', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startFeedbackTask: async (space: string, viewer: string) => { fx.started.push([space, viewer]); return { kind: 'started', sessionId: 's1' }; },
}));

import { InviteRow, NavRail } from './SidebarNav';

const board = () => ({
  at: '', viewer: 'lara', spaces: [], projects: [], inbox: [], snoozed: [], events: [], counts: { needsYou: 0, inbox: 0 }, lineage: [],
  tasks: [{ id: 'open', spaceId: 'own', status: 'active' }],
  closed: Array.from({ length: fx.resolved }, (_, i) => ({ id: `t${i}`, spaceId: 'own', status: 'resolved', closedAt: '2026-12-01T00:00:00Z' })),
});

beforeEach(() => {
  Object.assign(fx, { signedIn: true, answered: false, resolved: 3, posts: [], started: [] });
  try { localStorage.clear(); } catch { /* no storage */ }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/account/referral') {
      return fx.signedIn
        ? new Response(JSON.stringify({ code: 'K7M2Q9XA', link: 'https://x.test/i/K7M2Q9XA', quota: 3, left: 2, joined: [], feedback_answered: fx.answered }))
        : new Response(JSON.stringify({ error: { code: 'NOT_SIGNED_IN' } }), { status: 401 });
    }
    if (url === '/api/v1/tasks/board') return new Response(JSON.stringify(board()));
    if (init?.method === 'POST') { fx.posts.push({ url, body: JSON.parse(String(init.body)) }); return new Response('{}', { status: 201 }); }
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const opened: number[] = [];
const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <InviteRow onOpenInvite={() => opened.push(1)} />
  </QueryClientProvider>,
);

describe('the row above Settings', () => {
  it('is not there without an account login', async () => {
    fx.signedIn = false;
    const { container } = mount();
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/account/referral', expect.anything()));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe('');
  });

  it('invites a friend, with the invites left, before the third resolved task', async () => {
    fx.resolved = 2;
    opened.length = 0;
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /Invite a friend/ }));
    expect(screen.getByText('2 left')).toBeTruthy();
    expect(opened).toEqual([1]);
  });

  it('asks "Do you like EML?" in its place from the third resolved task, until it is answered', async () => {
    mount();
    expect(await screen.findByRole('group', { name: 'Do you like EML?' })).toBeTruthy();
    cleanup();
    fx.answered = true;
    mount();
    expect(await screen.findByRole('button', { name: /Invite a friend/ })).toBeTruthy();
  });

  it('👍 sends a like, then opens the invite dialog; the row is back', async () => {
    opened.length = 0;
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, I like EML' }));
    await waitFor(() => expect(opened).toEqual([1]));
    expect(fx.posts).toEqual([{ url: '/api/account/feedback', body: { kind: 'like', opId: expect.any(String) } }]);
    expect(await screen.findByRole('button', { name: /Invite a friend/ })).toBeTruthy();
  });

  it('👎 sends a dislike, then starts the feedback task in the user\'s own space', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'No, tell EML what is missing' }));
    await waitFor(() => expect(fx.started).toEqual([['own', 'lara']]));
    expect(fx.posts.map((p) => p.body.kind)).toEqual(['dislike']);
  });

  it('👎 starts the feedback task even when the dislike was not sent, and asks again later', async () => {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      if (url === '/api/account/referral') return new Response(JSON.stringify({ code: 'K', link: 'https://x.test/i/K', quota: 3, left: 2, joined: [], feedback_answered: false }));
      if (url === '/api/v1/tasks/board') return new Response(JSON.stringify(board()));
      if (init?.method === 'POST') { fx.posts.push({ url: String(url), body: JSON.parse(String(init.body)) }); return new Response('{}', { status: 503 }); }
      return new Response('{}', { status: 404 });
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'No, tell EML what is missing' }));
    await waitFor(() => expect(fx.started).toEqual([['own', 'lara']]));
    expect(screen.getByRole('group', { name: 'Do you like EML?' })).toBeTruthy();
    // Again: the same answer, under the same op id, and no second task.
    fireEvent.click(screen.getByRole('button', { name: 'No, tell EML what is missing' }));
    await waitFor(() => expect(fx.posts).toHaveLength(2));
    expect(fx.posts[1].body.opId).toBe(fx.posts[0].body.opId);
    expect(fx.started).toHaveLength(1);
  });

  it('× puts it away in this browser\'s settings', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    expect(await screen.findByRole('button', { name: /Invite a friend/ })).toBeTruthy();
    expect(readSettings().likePrompt).toEqual({ dismissedAt: expect.any(String), dismissCount: 1 });
    expect(fx.posts).toEqual([]);
    cleanup();
    mount();
    expect(await screen.findByRole('button', { name: /Invite a friend/ })).toBeTruthy();
  });
});

describe('the collapsed rail', () => {
  const rail = (onOpenInvite: () => void) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NavRail desks={{ desks: [] } as never} onOpen={() => {}} onNewTask={() => {}} onShowSettings={() => {}} onOpenInvite={onOpenInvite} />
    </QueryClientProvider>,
  );

  it('has Invite a friend with the invites left, which opens the dialog', async () => {
    const open = vi.fn();
    rail(open);
    fireEvent.click(await screen.findByRole('button', { name: 'Invite a friend · 2 left' }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('has no Invite a friend without an account login', async () => {
    fx.signedIn = false;
    rail(() => {});
    await screen.findByRole('button', { name: 'Settings' });
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/account/referral', expect.anything()));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: /Invite a friend/ })).toBeNull();
  });
});
