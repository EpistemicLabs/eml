// @vitest-environment jsdom
// On a Mac ⌘↑ leaves the message box for the agent's open questions, and the empty box names ⌘; Ctrl+↑ stays the box's.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/components/command-palette/paletteSearch', async (importOriginal) => ({ ...(await importOriginal<object>()), detectMac: () => true }));

import { Composer } from './Composer';
import { EMPTY_CHAT } from './chat-state';

afterEach(() => { cleanup(); localStorage.clear(); });

const waiting = { messageId: 'a1', questions: [{ n: 1, text: 'Should I tag the release today?' }] };

describe('the way to the questions on a Mac', () => {
  it('⌘↑ takes it, Ctrl+↑ does not, and the empty box names ⌘', () => {
    const toQuestions = vi.fn(() => true);
    render(
      <Composer
        sessionId="s-mac" running={false} status={null} chat={EMPTY_CHAT} session={null}
        onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true}
        waiting={waiting} onToQuestions={toQuestions}
      />,
    );
    const box = screen.getByLabelText('Message');
    fireEvent.change(box, { target: { value: 'Half a thought' } });
    expect(fireEvent.keyDown(box, { key: 'ArrowUp', ctrlKey: true })).toBe(true);
    expect(toQuestions).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(box, { key: 'ArrowUp', metaKey: true })).toBe(false);
    expect(toQuestions).toHaveBeenCalledTimes(1);
    expect((box as HTMLTextAreaElement).placeholder).toBe('Esc or ⌘↑ to answer the questions · Y N C D I');
  });

  it('shows no hint while no question is open', () => {
    render(
      <Composer
        sessionId="s-mac-none" running={false} status={null} chat={EMPTY_CHAT} session={null}
        onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true}
        waiting={null} onToQuestions={() => true}
      />,
    );
    expect(screen.queryByText(/to answer the questions/)).toBeNull();
  });
});
