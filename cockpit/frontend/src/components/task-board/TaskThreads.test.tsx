// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { TaskThreads } from './TaskThreads';

const thread = { accountId: 'slack-1', channelId: 'C1', threadTs: '1764480000.000100', url: 'https://team.slack.com/archives/C1/p1', linkedAt: '2026-11-30T10:00:00.000Z', endedAt: null, waiting: 0 };
const answer = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('TaskThreads', () => {
  it('lists the threads, with their address', async () => {
    vi.stubGlobal('fetch', vi.fn(() => answer(200, { threads: [thread] })));
    render(<TaskThreads taskId="t-1" />);
    expect((await screen.findByRole('link')).getAttribute('href')).toBe(thread.url);
  });

  it('says how many answers wait for the person', async () => {
    vi.stubGlobal('fetch', vi.fn(() => answer(200, { threads: [{ ...thread, waiting: 2 }] })));
    render(<TaskThreads taskId="t-1" />);
    expect(await screen.findByText(/2 answers for you in Slack/)).toBeTruthy();
  });

  it.each([[200, { threads: [] }], [503, {}], [404, {}], [500, {}]])('draws nothing for %s', async (status, body) => {
    const fetched = vi.fn(() => answer(status, body));
    vi.stubGlobal('fetch', fetched);
    const { container } = render(<TaskThreads taskId="t-1" />);
    await waitFor(() => expect(fetched).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('takes a thread off once it is unlinked, and keeps it with a word when that failed', async () => {
    let status = 503;
    const fetched = vi.fn((_url: string, init?: RequestInit) => (init?.method === 'POST' ? answer(status, {}) : answer(200, { threads: [thread] })));
    vi.stubGlobal('fetch', fetched);
    render(<TaskThreads taskId="t-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /Unlink/ }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    status = 200;
    fireEvent.click(screen.getByRole('button', { name: /Unlink/ }));
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
    expect(fetched).toHaveBeenLastCalledWith('/api/bridge/tasks/t-1/threads/unlink', expect.objectContaining({ body: JSON.stringify({ accountId: 'slack-1', channelId: 'C1', threadTs: '1764480000.000100' }) }));
  });
});
