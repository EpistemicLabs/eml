// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import type { Contact } from '@/lib/contacts';
import type { Board, BoardTask } from '@/lib/task-board';
import { setTimeZoneForTest } from '@/lib/time-zone';

import { ContactPanel } from './ContactPanel';

const REF = 'whatsapp-1:491701234567@s.whatsapp.net';
const NOW = Date.parse('2026-12-06T10:30:00Z');
const contact = (patch: Partial<Contact> = {}): Contact => ({
  ref: REF, address: '+491701234567', name: 'Kim', earlierTaskId: null, handled: false,
  messages: [
    { id: 'm1', from: 'contact', text: 'Is the **offer** <b>still</b> open?', receivedAt: '2026-12-06T10:00:00.000Z', files: [] },
    { id: 'm2', from: 'contact', text: 'Here is the damage', receivedAt: '2026-12-06T10:01:00.000Z', files: [{ id: 'f1', mimeType: 'image/jpeg', bytes: 3 }] },
  ],
  ...patch,
});
const task = (patch: Partial<BoardTask> = {}): BoardTask => ({
  id: 'offer', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'acme-offer', status: 'active', parentId: null, updatedAt: null,
  turn: 'needs_you', group: 'asked', coverage: { ok: false, group: 'ask' }, urgency: 0, important: false, sessionIds: [], working: false, nextRunAt: null, hasSchedule: false, ...patch,
});
const board: Board = {
  at: new Date(NOW).toISOString(), viewer: 'me', spaces: [{ id: 'main', name: 'Main', agents: ['nova'] }, { id: 'other', name: 'Other', agents: [] }],
  projects: [{ spaceId: 'main', id: 'acme', name: 'Acme', goal: null }, { spaceId: 'main', id: 'shop', name: 'Shop', goal: null }, { spaceId: 'other', id: 'x', name: 'Elsewhere', goal: null }],
  tasks: [task(), task({ id: 'far', spaceId: 'other', title: 'far-away' }), task({ id: 'repair', title: 'repair-order', displayTitle: 'Repair order' })],
  inbox: [], snoozed: [], events: [], counts: { needsYou: 0, inbox: 0 },
};

let calls: Array<{ url: string; body: unknown }>
let reads: Array<() => Response>
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  setTimeZoneForTest('UTC');
  calls = [];
  reads = [];
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (!init?.method) return (reads.shift() ?? (() => json(200, contact())))();
    if (url.endsWith('/start')) return json(200, { sessionId: 's-new' });
    if (url.endsWith('/add')) return json(200, { linked: true });
    return json(200, { ignored: 2 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function show(patch: Partial<Parameters<typeof ContactPanel>[0]> = {}) {
  const onDone = vi.fn<(text: string) => void>();
  const onClose = vi.fn();
  render(<ContactPanel contactRef={REF} spaceId="main" board={board} now={NOW} phone={false} onClose={onClose} onDone={onDone} {...patch} />);
  return { onDone, onClose };
}

describe('a new contact', () => {
  it('says it is loading, then shows the number, the name the sender gave and the messages as plain text from outside', async () => {
    show();
    expect(screen.getByText(/Loading the messages/)).toBeTruthy();
    expect(await screen.findByRole('heading', { name: '+491701234567' })).toBeTruthy();
    expect(screen.getByText(/calls themselves/)).toBeTruthy();
    expect(screen.getByText('Kim')).toBeTruthy();
    const messages = screen.getByRole('list', { name: 'Messages' });
    const first = within(messages).getAllByRole('listitem')[0]!;
    expect(first.textContent).toContain('Is the **offer** <b>still</b> open?');
    expect(first.querySelector('b, strong')).toBeNull();
    expect(within(messages).getAllByText(/From outside/)).toHaveLength(2);
    expect((screen.getByRole('img', { name: /Image from the contact/ }) as HTMLImageElement).src).toContain(`/api/v1/contacts/${encodeURIComponent(REF)}/files/f1?spaceId=main`);
    expect(calls[0]?.url).toBe(`/api/v1/contacts/${encodeURIComponent(REF)}?spaceId=main`);
  });

  it('names the task that held the chat before', async () => {
    reads.push(() => json(200, contact({ earlierTaskId: 'repair' })));
    show();
    expect(await screen.findByText(/Repair order/)).toBeTruthy();
  });

  it('creates a task in the project picked, the last used one first, as the one filled action', async () => {
    localStorage.setItem('cockpit-contact-project', JSON.stringify({ main: 'shop' }));
    const { onDone } = show();
    const create = await screen.findByRole('button', { name: 'Create task' });
    expect(create.className).toContain('bg-primary');
    const picker = screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement;
    expect(picker.value).toBe('shop');
    expect([...picker.options].map((o) => o.textContent)).toEqual(['Acme', 'Shop']);
    fireEvent.change(picker, { target: { value: 'acme' } });
    fireEvent.click(create);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls.at(-1)).toEqual({ url: `/api/v1/contacts/${encodeURIComponent(REF)}/start`, body: { spaceId: 'main', projectId: 'acme' } });
    expect(JSON.parse(localStorage.getItem('cockpit-contact-project') ?? '{}')).toEqual({ main: 'acme' });
  });

  it('adds it to an open task of its space', async () => {
    const { onDone } = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add to task…' }));
    const picker = screen.getByRole('combobox', { name: 'Task' }) as HTMLSelectElement;
    expect([...picker.options].map((o) => o.textContent)).toEqual(['Acme offer', 'Repair order']);
    fireEvent.change(picker, { target: { value: 'repair' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls.at(-1)).toEqual({ url: `/api/v1/contacts/${encodeURIComponent(REF)}/add`, body: { spaceId: 'main', taskId: 'repair' } });
  });

  it('ignores it until the next message', async () => {
    const { onDone } = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Ignore' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.stringContaining('next message')));
    expect(calls.at(-1)).toEqual({ url: `/api/v1/contacts/${encodeURIComponent(REF)}/ignore`, body: { spaceId: 'main', messageIds: ['m1', 'm2'] } });
  });

  it('says what went wrong next to the buttons, and keeps the panel', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method ? json(409, { error: { message: 'The task is closed' } }) : json(200, contact()))));
    const { onDone } = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add to task…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect((await screen.findByRole('alert')).textContent).toContain('The task is closed');
    expect(onDone).not.toHaveBeenCalled();
  });

  it('says when WhatsApp cannot be reached, and reads again on Try again', async () => {
    reads.push(() => json(503, {}))
    show();
    expect(await screen.findByText(/cannot be reached/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: '+491701234567' })).toBeTruthy();
  });

  it('says when someone handled it meanwhile, and offers no buttons for it', async () => {
    reads.push(() => json(200, contact({ handled: true })));
    show();
    expect(await screen.findByText(/took this contact on or ignored it/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create task' })).toBeNull();
  });

  it('on a phone goes back to the Inbox at the top left and keeps Create task in view', async () => {
    const { onClose } = show({ phone: true });
    expect(await screen.findByRole('button', { name: 'Create task' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Inbox/ }));
    expect(onClose).toHaveBeenCalled();
  });
});
