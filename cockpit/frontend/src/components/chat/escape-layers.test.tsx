// @vitest-environment jsdom
// One Esc, one layer, innermost first: the chat inside a task's slide-over
// takes the press before the slide-over does. A running agent stops, the panel stays; the next
// Esc closes the panel. The search in the chat closes before the panel too.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';

import { Sheet } from '@/shared/view/ui/Sheet';

import { ChatSearch } from './ChatSearch';
import { Composer } from './Composer';
import { EMPTY_CHAT } from './chat-state';
import { ExplainSelection } from './ExplainSelection';
import { useChatShortcuts } from './useChatShortcuts';

afterEach(cleanup);

function Panel({ onStop, onClose, search = false }: { onStop: () => void; onClose: () => void; search?: boolean }) {
  const [open, setOpen] = useState(true);
  const [running, setRunning] = useState(true);
  const [searching, setSearching] = useState(search);
  const root = useRef<HTMLElement | null>(null);
  const stop = () => { onStop(); setRunning(false); };
  // As in ChatPane: the window handler stops a turn when the key lands outside the input.
  useChatShortcuts(root, running, true, stop, () => {}, () => setSearching(true));
  return (
    <Sheet open={open} onClose={() => { onClose(); setOpen(false); }} labelledBy="panel-title">
      <h2 id="panel-title">Task</h2>
      <section ref={root}>
        <div role="log"><p>The runner starts a step once its dependencies close.</p></div>
        <ExplainSelection root={root} onSend={() => true} hidden={searching} />
        {searching && <ChatSearch items={[]} opened={new Set()} root={root} onReveal={() => {}} onUnpin={() => {}} onClose={() => setSearching(false)} />}
        <Composer
          sessionId="s-esc" running={running} status={null} chat={EMPTY_CHAT} session={null}
          onUse={() => {}} onSend={() => true} onStop={stop} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true}
        />
      </section>
    </Sheet>
  );
}

const input = () => screen.getByRole('textbox', { name: /message/i });

describe('Esc in a task panel chat', () => {
  it('stops a running agent and leaves the panel open; the next Esc closes the panel', () => {
    const onStop = vi.fn(); const onClose = vi.fn();
    render(<Panel onStop={onStop} onClose={onClose} />);

    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes the search first, then stops, then closes the panel', () => {
    const onStop = vi.fn(); const onClose = vi.fn();
    render(<Panel onStop={onStop} onClose={onClose} search />);

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search the conversation' }), { key: 'Escape' });
    expect(screen.queryByRole('search')).toBeNull();
    expect(onStop).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(input(), { key: 'Escape' });
    expect([onStop.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 0]);

    fireEvent.keyDown(input(), { key: 'Escape' });
    expect([onStop.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1]);
  });

  it('takes the Explain button away first, then stops, then closes the panel', async () => {
    const onStop = vi.fn(); const onClose = vi.fn();
    const box = { left: 10, top: 100, right: 60, bottom: 120, width: 50, height: 20, x: 10, y: 100, toJSON: () => ({}) };
    Range.prototype.getClientRects = () => [box] as unknown as DOMRectList;
    render(<Panel onStop={onStop} onClose={onClose} />);
    const range = document.createRange();
    range.selectNodeContents(screen.getByText(/runner starts/));
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await act(async () => { fireEvent.mouseUp(document); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(screen.getByRole('button', { name: 'Explain this' })).toBeTruthy();

    // A selection in the conversation took the focus out of the input: the press lands on the page.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Explain this' })).toBeNull();
    expect([onStop.mock.calls.length, onClose.mock.calls.length]).toEqual([0, 0]);

    fireEvent.keyDown(input(), { key: 'Escape' });
    expect([onStop.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 0]);

    fireEvent.keyDown(input(), { key: 'Escape' });
    expect([onStop.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1]);
    window.getSelection()!.removeAllRanges();
  });

  it('while the agent waits on open questions, Esc in the empty box goes to them and leaves the panel open', () => {
    const onClose = vi.fn();
    const toQuestions = vi.fn(() => true);
    function Waiting() {
      const [open, setOpen] = useState(true);
      return (
        <Sheet open={open} onClose={() => { onClose(); setOpen(false); }} labelledBy="waiting-title">
          <h2 id="waiting-title">Task</h2>
          <Composer
            sessionId="s-waiting" running={false} status={null} chat={EMPTY_CHAT} session={null}
            onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true}
            waiting={{ messageId: 'a1', questions: [{ n: 1, text: 'Should I tag the release today?' }] }} onToQuestions={toQuestions}
          />
        </Sheet>
      );
    }
    render(<Waiting />);
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect([toQuestions.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 0]);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('closes the panel at once when nothing runs', () => {
    const onClose = vi.fn();
    function Idle() {
      const [open, setOpen] = useState(true);
      return (
        <Sheet open={open} onClose={() => { onClose(); setOpen(false); }} labelledBy="idle-title">
          <h2 id="idle-title">Task</h2>
          <Composer
            sessionId="s-idle" running={false} status={null} chat={EMPTY_CHAT} session={null}
            onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true}
          />
        </Sheet>
      );
    }
    render(<Idle />);
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
