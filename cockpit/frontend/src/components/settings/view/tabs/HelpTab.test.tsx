// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import HelpTab from './HelpTab';

// Settings › Help: a question goes to the makers of EML as feedback, with the versions unless the user unticks them.

vi.mock('@/hooks/useAboutInfo', () => ({ useAboutInfo: () => ({ info: { version: '0.28.0', runMode: 'app', claudeVersion: '2.1.0', node: 'v23.6.0' }, failed: false }) }));
vi.mock('@/lib/providers', () => ({ useProviders: () => ({ data: [] }) }));
const sendHelp = vi.fn();
vi.mock('@/lib/referral', () => ({ sendHelp: (...args: unknown[]) => sendHelp(...args) }));

afterEach(() => { cleanup(); sendHelp.mockReset(); });

describe('Settings › Help', () => {
  it('sends the question with the versions, says it was sent and empties the field', async () => {
    sendHelp.mockResolvedValue({ ok: true });
    render(<HelpTab />);
    const send = screen.getByRole('button', { name: 'Send' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value: '  The runner never starts my task.  ' } });
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^Sent\./));
    const [text, diagnostics, opId] = sendHelp.mock.calls[0];
    expect(text).toBe('The runner never starts my task.');
    expect(diagnostics).toContain('EML Cockpit: 0.28.0');
    expect(typeof opId).toBe('string');
    expect((screen.getByRole('textbox', { name: 'Your question' }) as HTMLTextAreaElement).value).toBe('');
  });

  it('leaves the versions out when unticked, and keeps the text and the same request when sending fails', async () => {
    sendHelp.mockResolvedValue({ ok: false, message: 'Sign in to your EML account first.' });
    render(<HelpTab />);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value: 'Help' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Sign in to your EML account first.'));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendHelp).toHaveBeenCalledTimes(2));
    expect(sendHelp.mock.calls[0][1]).toBeNull();
    expect(sendHelp.mock.calls[1][2]).toBe(sendHelp.mock.calls[0][2]);
    expect((screen.getByRole('textbox', { name: 'Your question' }) as HTMLTextAreaElement).value).toBe('Help');
  });
});
