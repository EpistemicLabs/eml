// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { Referral } from '@/lib/referral';
import { InviteDialog } from './InviteDialog';

const fx = vi.hoisted(() => ({ referral: null as unknown, sends: [] as Array<Record<string, unknown>>, sendAnswer: { status: 202, body: {} as unknown } }));
const REFERRAL: Referral = {
  code: 'K7M2Q9XA', link: 'https://eml-cockpit.test/i/K7M2Q9XA', quota: 3, left: 2,
  joined: [{ email: 'mara@example.com', joined_at: '2026-12-01T10:00:00.000Z' }], feedback_answered: false,
};

beforeEach(() => {
  fx.referral = REFERRAL;
  fx.sends = [];
  fx.sendAnswer = { status: 202, body: {} };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/account/referral') return fx.referral ? new Response(JSON.stringify(fx.referral)) : new Response('{}', { status: 401 });
    if (url === '/api/account/referral/send') {
      fx.sends.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(fx.sendAnswer.body), { status: fx.sendAnswer.status });
    }
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <InviteDialog open onClose={() => {}} />
  </QueryClientProvider>,
);

describe('the invite dialog', () => {
  it('offers the link, sending it, how many are left, and who joined', async () => {
    mount();
    expect(((await screen.findByLabelText('Your invite link')) as HTMLInputElement).value).toBe(REFERRAL.link);
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(screen.getByLabelText('Send by email')).toBeTruthy();
    expect(screen.getByText('2 of 3 left. A slot is used when someone joins.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Joined through your link' })).toBeTruthy();
    expect(screen.getByText('mara@example.com')).toBeTruthy();
    expect(screen.getByText('1 Dec')).toBeTruthy();
  });

  it('with none left, says the link no longer works and offers neither the link nor sending', async () => {
    fx.referral = { ...REFERRAL, left: 0, joined: [] };
    mount();
    expect(await screen.findByText('All 3 invites are used. Your link no longer works.')).toBeTruthy();
    expect(screen.queryByLabelText('Your invite link')).toBeNull();
    expect(screen.queryByLabelText('Send by email')).toBeNull();
    expect(screen.getByText('Nobody yet.')).toBeTruthy();
  });

  it('copies through the clipboard, and selects the link where the clipboard is refused', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    await screen.findByRole('button', { name: 'Copied' });
    expect(writeText).toHaveBeenCalledWith(REFERRAL.link);
    cleanup();

    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('denied'); } }, configurable: true });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    await screen.findByRole('button', { name: 'Copied' });
    expect(execCommand).toHaveBeenCalledWith('copy');
    const field = screen.getByLabelText('Your invite link') as HTMLInputElement;
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, REFERRAL.link.length]);
  });

  it('sends the link by email with one op id per address, and shows what the cockpit refused', async () => {
    mount();
    const field = await screen.findByLabelText('Send by email');
    fireEvent.change(field, { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect((await screen.findByRole('alert')).textContent).toBe('That does not look like an email address.');
    expect(fx.sends).toEqual([]);

    fx.sendAnswer = { status: 429, body: { error: { code: 'RATE_LIMITED', message: 'Not sent: that is the limit for now.' } } };
    fireEvent.change(field, { target: { value: 'joe@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Not sent: that is the limit for now.'));

    fx.sendAnswer = { status: 502, body: { error: { code: 'MAIL_UNAVAILABLE', message: 'Your invitation could not be mailed right now. Send it again in a moment.' } } };
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Your invitation could not be mailed right now. Send it again in a moment.'));

    fx.sendAnswer = { status: 202, body: { ok: true } };
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect((await screen.findByRole('status')).textContent).toBe('Sent to joe@example.com.');
    expect(fx.sends.map((s) => s.email)).toEqual(['joe@example.com', 'joe@example.com', 'joe@example.com']);
    // Again for the same address is the same send.
    expect(new Set(fx.sends.map((s) => s.opId)).size).toBe(1);
    expect((field as HTMLInputElement).value).toBe('');
  });

  it('says so when the referral cannot be read', async () => {
    fx.referral = null;
    mount();
    expect(await screen.findByText(/Your invites cannot be read right now/)).toBeTruthy();
  });
});
