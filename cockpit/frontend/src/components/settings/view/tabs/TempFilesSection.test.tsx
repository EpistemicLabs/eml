// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import TempFilesSection from './TempFilesSection';

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const NOW = Date.parse('2026-12-06T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (ms: number) => new Date(ms).toISOString();

const SETTINGS = { enabled: true, graceHours: 24, trashDays: 7, dataDays: 3, budgetGb: 3, sessionWarnGb: 1, confirmDeletes: true };
const trashItem = (over: object) => ({
  id: 'x-1', sessionId: 's9', title: 'Untitled', bytes: 5 * MB, movedAt: at(NOW - DAY), purgeAt: at(NOW + 6 * DAY), looksLikeData: false, kept: false, awaiting: false, ...over,
});
const busy = () => ({
  settings: SETTINGS,
  root: '/home/u/.cache/eml-cockpit/1234abcd/s',
  usage: { sessionsBytes: 2.1 * GB, trashBytes: 0.3 * GB, budgetBytes: 3 * GB, freeBytes: 64 * GB, measuredAt: at(NOW) },
  kept: [
    { sessionId: 's1', title: 'CI flake fix', taskId: 't1', bytes: 18 * MB, reason: 'unsaved', detail: '2 changes not uploaded' },
    { sessionId: 's2', title: 'Training panel', taskId: null, bytes: 65 * MB, reason: 'in_use', detail: null },
  ],
  trash: [
    trashItem({ id: 'a-1', title: 'Mailbox import', bytes: 715 * MB, movedAt: at(NOW - 7 * DAY), purgeAt: at(NOW), awaiting: true }),
    trashItem({ id: 'b-1', title: 'Bug tickets', bytes: 26 * MB, movedAt: at(NOW - 3 * DAY), purgeAt: at(NOW), looksLikeData: true, awaiting: true }),
    trashItem({ id: 'c-1', title: 'Search card feedback', bytes: 22 * MB, purgeAt: at(NOW + 2 * DAY), looksLikeData: true }),
    trashItem({ id: 'd-1', title: 'Provider parity', bytes: 16 * MB, kept: true }),
  ],
  cleanup: { moves: true, why: null },
});

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
const serve = (answers: (call: Call) => unknown) => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const answer = answers(call);
    return answer instanceof Response ? answer : new Response(JSON.stringify(answer));
  }));
};
const posts = () => calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url, c.body]);

describe('Settings › Preferences › Temporary files', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('shows the space used, what waits for the OK, the kept folders with their reason, and the trash', async () => {
    serve(() => busy());
    render(<TempFilesSection />);
    expect(await screen.findByText('2.4 GB of 3 GB')).toBeTruthy();
    expect(screen.getByRole('img', { name: '2.1 GB in session folders, 307 MB in the trash, of 3 GB' })).toBeTruthy();
    expect(screen.getByText('Free on disk 64 GB')).toBeTruthy();

    expect(screen.getByText('2 folders waiting for your OK to delete')).toBeTruthy();
    const waiting = screen.getByRole('list', { name: 'Waiting for your OK' });
    expect(within(waiting).getAllByRole('listitem').map((li) => li.querySelector('[data-why]')?.textContent)).toEqual([
      '715 MB · in the trash 7 days', '26 MB · holds data files · in the trash 3 days',
    ]);

    const kept = screen.getByRole('list', { name: 'Kept folders' });
    const keptRows = within(kept).getAllByRole('listitem');
    expect(keptRows.map((li) => li.querySelector('[data-why]')?.textContent)).toEqual(['18 MB · 2 changes not uploaded', '65 MB · a program still uses it']);
    expect(within(keptRows[0]).getByRole('button', { name: 'Move to trash anyway' })).toBeTruthy();
    expect(within(keptRows[1]).queryByRole('button', { name: 'Move to trash anyway' })).toBeNull();

    const trash = screen.getByRole('list', { name: 'Trash' });
    expect(within(trash).getAllByRole('listitem').map((li) => li.querySelector('[data-why]')?.textContent)).toEqual([
      '22 MB · holds data files · deleted in 2 days', '16 MB · kept by you',
    ]);
    expect(within(trash).getAllByRole('button').map((b) => b.textContent)).toEqual(['Keep', 'Restore', 'Stop keeping', 'Restore']);
    expect(screen.getAllByRole('button', { name: /^Delete/ }).filter((b) => b.className.includes('bg-primary'))).toHaveLength(1);
  });

  it('deletes exactly the folders that wait, on the one filled button, and reads again', async () => {
    serve((call) => (call.url.endsWith('/purge') ? { results: { 'a-1': 'deleted', 'b-1': 'deleted' } } : busy()));
    render(<TempFilesSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete 2 folders' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2));
    expect(posts()).toEqual([['POST', '/api/agent-temp/purge', { ids: ['a-1', 'b-1'] }]]);
  });

  it('restores, keeps, deletes one, and moves a folder kept for unsaved work, each by its id', async () => {
    serve((call) => (call.method === 'GET' ? busy() : {}));
    render(<TempFilesSection />);
    const waiting = await screen.findByRole('list', { name: 'Waiting for your OK' });
    fireEvent.click(within(waiting).getAllByRole('button', { name: 'Delete' })[1]);
    await waitFor(() => expect(posts()).toHaveLength(1));
    fireEvent.click(within(screen.getByRole('list', { name: 'Trash' })).getAllByRole('button', { name: 'Keep' })[0]);
    await waitFor(() => expect(posts()).toHaveLength(2));
    fireEvent.click(within(screen.getByRole('list', { name: 'Trash' })).getAllByRole('button', { name: 'Restore' })[1]);
    await waitFor(() => expect(posts()).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash anyway' }));
    await waitFor(() => expect(posts()).toHaveLength(4));
    expect(posts()).toEqual([
      ['POST', '/api/agent-temp/purge', { ids: ['b-1'] }],
      ['POST', '/api/agent-temp/trash/c-1/keep', { kept: true }],
      ['POST', '/api/agent-temp/trash/d-1/restore', {}],
      ['POST', '/api/agent-temp/sessions/s1/trash', {}],
    ]);
  });

  it('offers a folder no session owns that holds unsaved work the move to the trash, by its folder name', async () => {
    const orphans = [
      { sessionId: null, folder: '0123456789ab', title: null, taskId: null, bytes: 9 * MB, reason: 'unsaved', detail: '1 stash' },
      { sessionId: null, folder: '0123456789ac', title: null, taskId: null, bytes: 8 * MB, reason: 'in_use', detail: null },
    ];
    serve((call) => (call.method === 'GET' ? { ...busy(), kept: orphans } : {}));
    render(<TempFilesSection />);
    const rows = within(await screen.findByRole('list', { name: 'Kept folders' })).getAllByRole('listitem');
    expect(rows.map((row) => within(row).queryAllByRole('button').map((b) => b.textContent))).toEqual([['Move to trash anyway'], []]);
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Move to trash anyway' }));
    await waitFor(() => expect(posts()).toEqual([['POST', '/api/agent-temp/folders/0123456789ab/trash', {}]]));
  });

  it('says what went wrong when a restore finds the folder back', async () => {
    serve((call) => (call.url.endsWith('/restore')
      ? new Response(JSON.stringify({ error: { code: 'TARGET_EXISTS', message: 'the session has a folder again: restoring would overwrite it' } }), { status: 409 })
      : busy()));
    render(<TempFilesSection />);
    fireEvent.click(within(await screen.findByRole('list', { name: 'Trash' })).getAllByRole('button', { name: 'Restore' })[0]);
    expect((await screen.findByRole('alert')).textContent).toBe('Not restored: the session has a folder again. Move that one to the trash first, or keep both.');
  });

  it('says when a folder could not be deleted, and when this system deletes nothing', async () => {
    serve((call) => (call.url.endsWith('/purge') ? { results: { 'a-1': 'deleted', 'b-1': 'failed' } } : busy()));
    render(<TempFilesSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete 2 folders' }));
    expect((await screen.findByRole('alert')).textContent).toBe('1 folder could not be deleted and stays in the trash. Try again later.');
    cleanup();
    serve((call) => (call.url.endsWith('/purge')
      ? new Response(JSON.stringify({ error: { code: 'CLEANUP_UNSUPPORTED', message: 'x' } }), { status: 409 })
      : busy()));
    render(<TempFilesSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete 2 folders' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Not deleted: this system cleans its temp space itself, and the cockpit deletes nothing here.');
  });

  it('shows no waiting block when deletes need no OK', async () => {
    serve(() => ({ ...busy(), settings: { ...SETTINGS, confirmDeletes: false } }));
    render(<TempFilesSection />);
    await screen.findByText('2.4 GB of 3 GB');
    expect(screen.queryByText(/waiting for your OK/)).toBeNull();
  });

  it('says when nothing is in the trash and nothing waits', async () => {
    serve(() => ({ ...busy(), kept: [], trash: [] }));
    render(<TempFilesSection />);
    expect(await screen.findByText('Nothing in the trash and nothing waiting. A session\'s folder lands here 1 day after its work is done.')).toBeTruthy();
  });

  it('says the cleanup is not active where the system cleans the folders, or while it is off', async () => {
    serve(() => ({ ...busy(), kept: [], trash: [], cleanup: { moves: false, why: 'os_unsupported' } }));
    render(<TempFilesSection />);
    expect(await screen.findByText(/^Not active on this system:/)).toBeTruthy();
    expect(screen.queryByText(/^Nothing in the trash/)).toBeNull();
    cleanup();
    serve(() => ({ ...busy(), kept: [], trash: [], settings: { ...SETTINGS, enabled: false }, cleanup: { moves: false, why: 'disabled' } }));
    render(<TempFilesSection />);
    expect(await screen.findByText(/^Cleanup is off while/)).toBeTruthy();
  });

  it('saves a setting at once, and keeps data files no longer than the rest', async () => {
    let stored = SETTINGS;
    serve((call) => {
      if (call.method !== 'PATCH') return busy();
      stored = { ...stored, ...(call.body as object) };
      return { settings: stored, root: '' };
    });
    render(<TempFilesSection />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Own folder per session' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    fireEvent.change(screen.getByLabelText('Keep in trash'), { target: { value: '1' } });
    await waitFor(() => expect(posts()).toHaveLength(2));
    fireEvent.change(screen.getByLabelText('Notice when one session passes'), { target: { value: '0' } });
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts()).toEqual([
      ['PATCH', '/api/agent-temp', { enabled: false }],
      ['PATCH', '/api/agent-temp', { trashDays: 1, dataDays: 1 }],
      ['PATCH', '/api/agent-temp', { sessionWarnGb: 0 }],
    ]);
    expect([...(screen.getByLabelText('Keep data files in trash') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['Data: 1 day']);
  });

  it('shows the host\'s refusal of a setting next to it', async () => {
    serve((call) => (call.method === 'PATCH'
      ? new Response(JSON.stringify({ error: { code: 'INVALID_INPUT', message: 'budgetGb must be a number from 0.5 to 1024' } }), { status: 400 })
      : busy()));
    render(<TempFilesSection />);
    fireEvent.change(await screen.findByLabelText('Space for all folders'), { target: { value: '5' } });
    expect((await screen.findByRole('alert')).textContent).toBe('Not saved: budgetGb must be a number from 0.5 to 1024');
  });

  it('says so when the host does not answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    render(<TempFilesSection />);
    expect((await screen.findByRole('alert')).textContent).toBe('The cockpit host did not answer. Reopen Settings to try again.');
  });
});
