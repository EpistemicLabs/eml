// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConnectionView, LinkStatus } from '@/lib/plugins-admin';

import { DeviceLink, linkWords } from './DeviceLink';

// Settings › Plugins › WhatsApp: linking a number as a device of the phone, QR code first, pairing code beside it.

const connection = (link: ConnectionView['link'] = { state: 'unlinked' }): ConnectionView => ({ id: 'whatsapp-1', plugin: 'whatsapp', label: 'Shop phone', secrets: [], slug: null, address: null, link });

let status: LinkStatus;
let started: unknown[];
let statusAnswer: number;

beforeEach(() => {
  status = { state: 'linking', qr: '2@ref,noise,identity,secret' };
  started = [];
  statusAnswer = 200;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/start')) {
      started.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ status }), { status: 200 });
    }
    if (url.endsWith('/unlink')) return new Response(JSON.stringify({ unlinked: true }), { status: 200 });
    return new Response(JSON.stringify(statusAnswer === 200 ? { status } : { error: { message: 'The channel bridge starts with this sign-in' } }), { status: statusAnswer });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function show(c = connection()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><DeviceLink connection={c} /></QueryClientProvider>);
}

describe('the words for a link', () => {
  it('say each state, with the number once linked', () => {
    expect(linkWords({ state: 'connected', phone: '+4917000000' })).toBe('Linked as +4917000000');
    expect(linkWords({ state: 'logged_out' })).toBe('Ended on the phone: link it again');
    expect(linkWords({ state: 'replaced' })).toBe('Another program took the link over');
    expect(linkWords({ state: 'linking' })).toBe('Waiting for your phone');
    expect(linkWords({ state: 'connecting' })).toBe('Connecting');
    expect(linkWords(null)).toBe('Not linked');
  });
});

describe('linking a number', () => {
  it('warns about WhatsApp\'s terms and the 14 days before anything starts, QR code as the filled action', () => {
    show();
    expect(screen.getByText(/WhatsApp's terms do not allow/)).toBeTruthy();
    expect(screen.getByText(/14 days/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Link with a QR code' }).className).toContain('bg-primary');
    expect(screen.getByRole('button', { name: 'Use a pairing code instead' })).toBeTruthy();
  });

  it('shows the QR code to scan, and where to scan it', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Link with a QR code' }));
    const image = await screen.findByRole('img', { name: /QR code/ });
    expect((image as HTMLImageElement).src.startsWith('data:image/svg+xml')).toBe(true);
    expect(screen.getByText(/Linked devices/)).toBeTruthy();
    expect(started).toEqual([{ method: 'qr' }]);
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url)).every((url) => url.startsWith('/api/v1/plugins/device-link/whatsapp-1/'))).toBe(true);
  });

  it('gives a pairing code for a phone number', async () => {
    status = { state: 'linking', pairingCode: 'ABCD1234' };
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Use a pairing code instead' }));
    fireEvent.change(screen.getByRole('textbox', { name: /phone number/i }), { target: { value: '+49 170 0000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Get a pairing code' }));
    expect(await screen.findByText('ABCD-1234')).toBeTruthy();
    expect(started).toEqual([{ method: 'code', phoneNumber: '+49 170 0000000' }]);
  });

  it('says when it is linked, and unlinks', async () => {
    status = { state: 'connected', phone: '+4917000000' };
    show(connection({ state: 'connected', phone: '+4917000000' }));
    expect(screen.getByText('Linked as +4917000000')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/unlink'))).toBe(true));
  });

  it('offers to link again after the phone ended the link', () => {
    show(connection({ state: 'logged_out' }));
    expect(screen.getByRole('button', { name: 'Link again with a QR code' })).toBeTruthy();
  });

  it('says a code ran out, and starts afresh', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Link with a QR code' }));
    await screen.findByRole('img', { name: /QR code/ });
    status = { state: 'unlinked' };
    expect(await screen.findByText(/The code ran out/, {}, { timeout: 4_000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Link with a QR code' })).toBeTruthy();
  });

  it('says when the bridge is not ready yet, without losing the step', async () => {
    statusAnswer = 503;
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Link with a QR code' }));
    expect(await screen.findByText(/starts with this sign-in/, {}, { timeout: 4_000 })).toBeTruthy();
  });
});
