// @vitest-environment jsdom
// One Esc, one layer, innermost first: the chat inside a task's slide-over
// takes the press before the slide-over does. A running agent stops, the panel stays; the next
// Esc closes the panel. The search in the chat closes before the panel too. Where the session
// rewinds, the empty message box is a layer of its own: one Esc leaves it, a second one soon after
// opens the rewind menu, and only a later one closes the panel.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, useRef, useState } from 'react';

import { Dialog, DialogContent } from '@/shared/view/ui/Dialog';
import { Sheet } from '@/shared/view/ui/Sheet';

import { ChatSearch } from './ChatSearch';
import { Composer, ModelPicker } from './Composer';
import { EMPTY_CHAT, type ChatState } from './chat-state';
import { ExplainSelection } from './ExplainSelection';
import { CommentEditor } from './ReplyBlocks';
import { dispatchReply, useReplyDraft } from './reply-draft';
import { RewindMenu } from './RewindMenu';
import { REWIND_ESCAPE_MS, useChatShortcuts, useRewindEscape } from './useChatShortcuts';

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
        {searching && <ChatSearch items={[]} opened={new Set()} firstShown={0} root={root} onReveal={() => {}} onUnpin={() => {}} onClose={() => setSearching(false)} />}
        <Composer
          sessionId="s-esc" running={running} status={null} chat={EMPTY_CHAT} session={null}
          onUse={() => {}} onSend={() => true} onStop={stop} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true}
        />
      </section>
    </Sheet>
  );
}

const input = () => screen.getByRole('textbox', { name: /message/i });
const REWINDS: ChatState = { ...EMPTY_CHAT, features: [...EMPTY_CHAT.features, 'rewind'] };

/** As in ChatPane for a session that rewinds: Esc in the empty box leaves it for the conversation, Esc Esc opens the menu. */
function RewindPanel({ onClose, onRewind, waiting = false }: { onClose: () => void; onRewind: () => void; waiting?: boolean }) {
  const [open, setOpen] = useState(true);
  const root = useRef<HTMLElement | null>(null);
  const escape = useRewindEscape(true, false, onRewind);
  const leave = () => {
    escape.left();
    const log = root.current?.querySelector<HTMLElement>('[role="log"]');
    if (!log?.contains(document.activeElement)) log?.focus();
  };
  return (
    <Sheet open={open} onClose={() => { onClose(); setOpen(false); }} labelledBy="rewind-title">
      <h2 id="rewind-title">Task</h2>
      <section ref={root} onKeyDown={escape.onKeyDown}>
        <div role="log" tabIndex={-1}><p data-open-question tabIndex={-1}>Should I tag the release today?</p></div>
        <Composer
          sessionId="s-rewind-esc" running={false} status={null} chat={REWINDS} session={null}
          onUse={() => {}} onSend={() => true} onStop={() => {}} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true}
          onLeave={leave}
          {...(waiting ? {
            waiting: { messageId: 'a1', questions: [{ n: 1, text: 'Should I tag the release today?' }] },
            onToQuestions: () => { root.current?.querySelector<HTMLElement>('[data-open-question]')?.focus(); return true; },
          } : {})}
        />
      </section>
    </Sheet>
  );
}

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

  it('without rewind (Codex, Qwen Code), closes the panel at once when nothing runs', () => {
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

  describe('in a session that rewinds', () => {
    afterEach(() => { vi.restoreAllMocks(); });
    const at = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(ms);

    it('one Esc leaves the empty box for the conversation, a second one soon after opens the rewind menu; the panel stays', () => {
      const onClose = vi.fn(); const onRewind = vi.fn();
      render(<RewindPanel onClose={onClose} onRewind={onRewind} />);
      at(10_000);
      fireEvent.keyDown(input(), { key: 'Escape' });
      expect(document.activeElement).toBe(screen.getByRole('log'));
      expect([onRewind.mock.calls.length, onClose.mock.calls.length]).toEqual([0, 0]);
      at(10_000 + REWIND_ESCAPE_MS - 100);
      fireEvent.keyDown(screen.getByRole('log'), { key: 'Escape' });
      expect([onRewind.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 0]);
      expect(screen.getByRole('dialog')).toBeTruthy();
    });

    it('a later Esc closes the panel, after the box was left', () => {
      const onClose = vi.fn(); const onRewind = vi.fn();
      render(<RewindPanel onClose={onClose} onRewind={onRewind} />);
      at(10_000);
      fireEvent.keyDown(input(), { key: 'Escape' });
      at(10_000 + REWIND_ESCAPE_MS + 100);
      fireEvent.keyDown(screen.getByRole('log'), { key: 'Escape' });
      expect([onRewind.mock.calls.length, onClose.mock.calls.length]).toEqual([0, 1]);
    });

    it('while the agent waits on open questions, the first Esc goes to them and a second one soon after opens the menu', () => {
      const onClose = vi.fn(); const onRewind = vi.fn();
      render(<RewindPanel onClose={onClose} onRewind={onRewind} waiting />);
      at(10_000);
      fireEvent.keyDown(input(), { key: 'Escape' });
      expect(document.activeElement?.textContent).toBe('Should I tag the release today?');
      at(10_200);
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect([onRewind.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 0]);
    });

    it('a box that holds a draft is no layer: Esc does what it did, never opens the menu, and the draft stays', () => {
      const onClose = vi.fn(); const onRewind = vi.fn();
      localStorage.setItem('cockpit-chat-draft:s-rewind-esc', 'half a thought');
      render(<RewindPanel onClose={onClose} onRewind={onRewind} />);
      expect((input() as HTMLTextAreaElement).value).toBe('half a thought');
      at(10_000);
      fireEvent.keyDown(input(), { key: 'Escape' });
      expect([onRewind.mock.calls.length, onClose.mock.calls.length]).toEqual([0, 1]);
      expect(localStorage.getItem('cockpit-chat-draft:s-rewind-esc')).toBe('half a thought');
      localStorage.clear();
    });
  });
});

/** The search window: a dialog that takes Esc before anything in it, so what is open in its chat has to come first. */
function SearchWindow({ onStop, onClose, onLayerClosed, chat = EMPTY_CHAT, search = false, children }: {
  onStop: () => void;
  onClose: () => void;
  onLayerClosed?: () => void;
  chat?: ChatState;
  search?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const [searching, setSearching] = useState(search);
  const root = useRef<HTMLElement | null>(null);
  useChatShortcuts(root, true, true, onStop, () => {}, () => setSearching(true));
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); setOpen(next); }}>
      <DialogContent aria-label="Search">
        <section ref={root}>
          <div role="log"><p>The runner starts a step once its dependencies close.</p></div>
          <ExplainSelection root={root} onSend={() => true} hidden={searching} />
          {searching && <ChatSearch items={[]} opened={new Set()} firstShown={0} root={root} onReveal={() => {}} onUnpin={() => {}} onClose={() => { onLayerClosed?.(); setSearching(false); }} />}
          {children}
          <Composer
            sessionId="s-window" running status={null} chat={chat} session={null}
            onUse={() => {}} onSend={() => true} onStop={onStop} onSetMode={() => true} onStopAgent={() => {}} onSetModel={() => true}
          />
        </section>
      </DialogContent>
    </Dialog>
  );
}

describe('Esc in the search window\'s chat', () => {
  afterEach(() => { localStorage.clear(); window.getSelection()?.removeAllRanges(); });
  // jsdom has no scrolling; the / list keeps its picked command in view.
  Element.prototype.scrollIntoView = () => {};
  const spies = () => ({ onStop: vi.fn(), onClose: vi.fn(), onLayerClosed: vi.fn() });
  const esc = (on: Element) => fireEvent.keyDown(on, { key: 'Escape' });
  const calls = (s: ReturnType<typeof spies>) => [s.onStop.mock.calls.length, s.onClose.mock.calls.length];
  const COMMANDS: ChatState = { ...EMPTY_CHAT, commands: [{ name: 'compact', description: 'Compact the chat', argumentHint: '', aliases: [] }] };

  it('closes the window with nothing open, and does not stop the running agent', () => {
    const s = spies();
    render(<SearchWindow {...s} />);
    input().focus();
    esc(input());
    expect(calls(s)).toEqual([0, 1]);
  });

  // An agent without commands of its own answers any / with a note instead of a list.
  const NO_COMMANDS: ChatState = { ...EMPTY_CHAT, features: [] };

  it.each([['the list of / commands', COMMANDS, '/com', 'Compact the chat'], ['the note under /', NO_COMMANDS, '/nothing', /takes no \/ commands/]])('closes %s first', (_what, chat, typed, shown) => {
    const s = spies();
    render(<SearchWindow {...s} chat={chat} />);
    input().focus();
    fireEvent.change(input(), { target: { value: typed } });
    expect(screen.getByText(shown)).toBeTruthy();
    esc(input());
    expect(screen.queryByText(shown)).toBeNull();
    expect(calls(s)).toEqual([0, 0]);
    esc(input());
    expect(calls(s)).toEqual([0, 1]);
  });

  it('closes the search of the conversation first', () => {
    const s = spies();
    render(<SearchWindow {...s} search />);
    const box = screen.getByRole('textbox', { name: 'Search the conversation' });
    box.focus();
    esc(box);
    expect(screen.queryByRole('search')).toBeNull();
    expect(calls(s)).toEqual([0, 0]);
  });

  it('takes the Explain button away first', async () => {
    const s = spies();
    const box = { left: 10, top: 100, right: 60, bottom: 120, width: 50, height: 20, x: 10, y: 100, toJSON: () => ({}) };
    Range.prototype.getClientRects = () => [box] as unknown as DOMRectList;
    render(<SearchWindow {...s} />);
    const range = document.createRange();
    range.selectNodeContents(screen.getByText(/runner starts/));
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await act(async () => { fireEvent.mouseUp(document); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(screen.getByRole('button', { name: 'Explain this' })).toBeTruthy();
    esc(document.body);
    expect(screen.queryByRole('button', { name: 'Explain this' })).toBeNull();
    expect(calls(s)).toEqual([0, 0]);
    esc(document.body);
    expect(calls(s)).toEqual([0, 1]);
  });

  it.each([['its button', () => screen.getByTitle('Model')], ['the message box', () => input()]])('closes an open picker first, with the focus on %s', (_where, focused) => {
    const s = spies();
    const chat: ChatState = { ...EMPTY_CHAT, models: [{ id: 'opus', label: 'Opus', description: '', resolved: null }] };
    render(<SearchWindow {...s}><ModelPicker chat={chat} onSetModel={() => true} /></SearchWindow>);
    fireEvent.click(screen.getByTitle('Model'));
    expect(screen.getByRole('menu')).toBeTruthy();
    const target = focused();
    (target as HTMLElement).focus();
    esc(target);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(calls(s)).toEqual([0, 0]);
  });

  it('closes a reply comment being written first', () => {
    const s = spies();
    function Editor() {
      const { editing } = useReplyDraft('s-window');
      return editing ? <CommentEditor sessionId="s-window" quote={editing.quote} text={editing.text} onDone={() => {}} /> : null;
    }
    render(<SearchWindow {...s}><Editor /></SearchWindow>);
    act(() => dispatchReply('s-window', { type: 'startEdit', at: { messageId: 'm1', block: 0, offset: 0, quote: 'a step', question: null } }));
    const comment = screen.getByRole('textbox', { name: 'Your comment' });
    comment.focus();
    esc(comment);
    expect(screen.queryByRole('textbox', { name: 'Your comment' })).toBeNull();
    expect(calls(s)).toEqual([0, 0]);
  });

  it('closes the rewind menu first', async () => {
    const s = spies();
    function Rewind() {
      const [open, setOpen] = useState(true);
      return open ? (
        <RewindMenu load={async () => ({ points: [], more: false })} preview={async () => null} queued={[{ id: 'q1', text: 'a queued message' }]} initial={null} busy={false} error={null}
          onRestore={() => {}} onWithdraw={() => {}} onClose={() => { s.onLayerClosed(); setOpen(false); }} />
      ) : null;
    }
    render(<SearchWindow {...s}><Rewind /></SearchWindow>);
    const list = await screen.findByRole('listbox');
    await waitFor(() => expect(document.activeElement).toBe(list));
    esc(list);
    expect(s.onLayerClosed).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(calls(s)).toEqual([0, 0]);
  });
});
