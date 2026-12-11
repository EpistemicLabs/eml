// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { TaskThreads } from './TaskThreads';

const thread = { accountId: 'slack-1', channelId: 'C1', threadTs: '1764480000.000100', url: 'https://team.slack.com/archives/C1/p1', linkedAt: '2026-11-30T10:00:00.000Z', endedAt: null, waiting: 0, channel: 'slack', address: null };
const chat = { accountId: 'whatsapp-1', channelId: '491758230178@s.whatsapp.net', threadTs: '', url: null, linkedAt: '2026-11-30T10:00:00.000Z', endedAt: null, waiting: 0, channel: 'whatsapp', address: '+491758230178' };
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

  it('names a WhatsApp chat by its number and its channel, and a Slack thread as one', async () => {
    vi.stubGlobal('fetch', vi.fn(() => answer(200, { threads: [{ ...chat, waiting: 1 }, thread] })));
    render(<TaskThreads taskId="t-1" />);
    expect(await screen.findByText(/^WhatsApp chat with \+491758230178, since/)).toBeTruthy();
    expect(screen.getByText(/1 answer for you in WhatsApp/)).toBeTruthy();
    expect(screen.getByRole('link').textContent).toMatch(/^Slack thread, since/);
    expect(screen.getByRole('heading').textContent).toBe('Linked chats');
  });

  it('numbers threads only when a task has more than one of a channel, and names a chat whose number is not shown', async () => {
    vi.stubGlobal('fetch', vi.fn(() => answer(200, { threads: [thread, { ...thread, channelId: 'C2' }, { ...chat, address: null }] })));
    render(<TaskThreads taskId="t-1" />);
    expect((await screen.findAllByRole('link')).map((link) => link.textContent?.split(',')[0])).toEqual(['Slack thread 1', 'Slack thread 2']);
    expect(screen.getByText(/^WhatsApp chat with a number WhatsApp does not show/)).toBeTruthy();
  });

  it('titles its frame by the one channel it holds, or as linked chats', async () => {
    vi.stubGlobal('fetch', vi.fn(() => answer(200, { threads: [chat] })));
    const titles: string[] = [];
    render(<TaskThreads taskId="t-1" frame={(list, _count, title) => { titles.push(title); return list; }} />);
    await screen.findByText(/^WhatsApp chat/);
    expect(titles.at(-1)).toBe('WhatsApp');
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
