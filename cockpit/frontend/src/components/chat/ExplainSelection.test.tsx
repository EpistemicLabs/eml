// @vitest-environment jsdom
// Text selected in the conversation gets a popover: "Explain this" sends the question, "Comment" starts a comment.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';

import { POPOVER } from '@/shared/view/ui';

import { ExplainSelection, TOUCH_SETTLE_MS } from './ExplainSelection';
import { explainMessage } from './explain-selection';

function Pane({ onSend, hidden = false, onComment, onCollect }: {
  onSend: (text: string) => boolean;
  hidden?: boolean;
  onComment?: () => void;
  onCollect?: () => boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div ref={root}>
      <div role="log"><p>The runner starts a step once its dependencies close.</p></div>
      <textarea aria-label="Message" defaultValue="a draft" />
      <ExplainSelection root={root} onSend={onSend} hidden={hidden} onComment={onComment} onCollect={onCollect} />
    </div>
  );
}

const button = () => screen.queryByRole('button', { name: 'Explain this' });
const commentButton = () => screen.queryByRole('button', { name: /comment on the selected text/i });
const popover = () => screen.queryByRole('group', { name: 'Selected text' });

function select(node: Node, start: number, end: number) {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

async function releaseMouse() {
  await act(async () => {
    fireEvent.mouseUp(document);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// jsdom lays nothing out: a selection gets one line box, the pane and the button sit at 0 with no size.
function lineAt(top: number) {
  const box = { left: 10, top, right: 60, bottom: top + 20, width: 50, height: 20, x: 10, y: top, toJSON: () => ({}) };
  Range.prototype.getClientRects = () => [box] as unknown as DOMRectList;
}

function pointer(coarse: boolean) {
  window.matchMedia = ((query: string) => ({ matches: coarse && query === '(pointer: coarse)' })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  lineAt(100);
  pointer(false);
});

afterEach(() => {
  vi.useRealTimers();
  window.getSelection()?.removeAllRanges();
  cleanup();
});

describe('Explain this on a selection', () => {
  it('shows the button for text selected in the conversation and sends the question on click', async () => {
    const onSend = vi.fn(() => true);
    render(<Pane onSend={onSend} />);
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    await releaseMouse();

    fireEvent.click(button()!);
    expect(onSend).toHaveBeenCalledWith('Explain this: "runner"');
    expect(button()).toBeNull();
    expect(window.getSelection()!.isCollapsed).toBe(true);
  });

  it('keeps the selection when the button is pressed', async () => {
    render(<Pane onSend={() => true} />);
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    await releaseMouse();
    expect(fireEvent.pointerDown(button()!)).toBe(false);
  });

  it('shows nothing for a selection outside the conversation', async () => {
    render(<Pane onSend={() => true} />);
    select(screen.getByRole('textbox', { name: 'Message' }).parentNode!, 1, 2);
    await releaseMouse();
    expect(button()).toBeNull();
  });

  it('sits above the selection, inside the pane', async () => {
    render(<Pane onSend={() => true} />);
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    await releaseMouse();
    expect([popover()!.style.left, popover()!.style.top]).toEqual(['8px', '92px']);
  });

  it('hides on Esc, which then reaches nothing else', async () => {
    render(<Pane onSend={() => true} />);
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    await releaseMouse();
    // Marked handled, so the same Esc does not also stop a running turn.
    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false);
    expect(button()).toBeNull();
    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(true);
  });

  it('follows its selection when the conversation scrolls', async () => {
    render(<Pane onSend={() => true} />);
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    await releaseMouse();
    lineAt(200);
    fireEvent.scroll(screen.getByRole('log'));
    expect(popover()!.style.top).toBe('192px');
  });

  it('shows after a selection made with Shift and the arrow keys', () => {
    render(<Pane onSend={() => true} />);
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    act(() => { fireEvent.keyUp(document, { key: 'ArrowRight', shiftKey: true }); });
    expect(button()).not.toBeNull();
  });

  it('shows below the selection on touch once it settles, and goes when it collapses', () => {
    vi.useFakeTimers();
    pointer(true);
    render(<Pane onSend={() => true} />);
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    act(() => { document.dispatchEvent(new Event('selectionchange')); });
    expect(button()).toBeNull();
    act(() => { vi.advanceTimersByTime(TOUCH_SETTLE_MS); });
    expect(popover()!.style.top).toBe('128px');

    window.getSelection()!.removeAllRanges();
    act(() => { document.dispatchEvent(new Event('selectionchange')); vi.advanceTimersByTime(TOUCH_SETTLE_MS); });
    expect(button()).toBeNull();
  });

  it('stays hidden while a dialog of the pane is open, and is placed once it closes', async () => {
    const { rerender } = render(<Pane onSend={() => true} hidden />);
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    await releaseMouse();
    expect(button()).toBeNull();
    rerender(<Pane onSend={() => true} hidden={false} />);
    expect(popover()!.style.top).toBe('92px');
  });

  it('keeps the button when the send is refused, so it can be tried again', async () => {
    render(<Pane onSend={() => false} />);
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    await releaseMouse();
    fireEvent.click(button()!);
    expect(button()).not.toBeNull();
  });
});

describe('Comment on a selection', () => {
  const selectRunner = async () => {
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    await releaseMouse();
  };

  it('shows Comment before Explain this when comments can be collected', async () => {
    render(<Pane onSend={() => true} onComment={() => {}} />);
    await selectRunner();
    const names = Array.from(popover()!.querySelectorAll('button')).map((element) => element.textContent);
    expect(names).toEqual(['Comment', 'Explain this']);
  });

  it('hands over the selected text while it is still selected, then hides', async () => {
    let selectedDuringCall = '';
    const onComment = vi.fn(() => { selectedDuringCall = window.getSelection()!.toString(); });
    const onSend = vi.fn(() => true);
    render(<Pane onSend={onSend} onComment={onComment} />);
    await selectRunner();

    fireEvent.click(commentButton()!);
    expect(onComment).toHaveBeenCalledTimes(1);
    expect(selectedDuringCall).toBe('runner');
    expect(onSend).not.toHaveBeenCalled();
    expect(popover()).toBeNull();
    expect(window.getSelection()!.isCollapsed).toBe(true);
  });

  it('keeps the selection when Comment is pressed', async () => {
    render(<Pane onSend={() => true} onComment={() => {}} />);
    await selectRunner();
    expect(fireEvent.pointerDown(commentButton()!)).toBe(false);
    expect(fireEvent.mouseDown(commentButton()!)).toBe(false);
  });

  it('is the cockpit\'s popover, like the message box\'s menus', async () => {
    render(<Pane onSend={() => true} onComment={() => {}} />);
    await selectRunner();
    expect(popover()!.className.split(' ')).toEqual(expect.arrayContaining(POPOVER.split(' ')));
  });

  it('names each button by the words it shows', async () => {
    render(<Pane onSend={() => true} onComment={() => {}} />);
    await selectRunner();
    for (const element of Array.from(popover()!.querySelectorAll('button'))) {
      expect(element.getAttribute('aria-label') ?? element.textContent).toContain(element.textContent);
    }
  });

  it('shows only Explain this when comments cannot be collected', async () => {
    render(<Pane onSend={() => true} />);
    await selectRunner();
    expect(commentButton()).toBeNull();
    expect(button()).not.toBeNull();
  });

  it('hides both buttons on Esc', async () => {
    render(<Pane onSend={() => true} onComment={() => {}} />);
    await selectRunner();
    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false);
    expect(commentButton()).toBeNull();
    expect(button()).toBeNull();
  });

  it('places the popover below the selection on touch', () => {
    vi.useFakeTimers();
    pointer(true);
    render(<Pane onSend={() => true} onComment={() => {}} />);
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    act(() => { document.dispatchEvent(new Event('selectionchange')); vi.advanceTimersByTime(TOUCH_SETTLE_MS); });
    expect(commentButton()).not.toBeNull();
    expect(popover()!.style.top).toBe('128px');
  });
});

describe('Explain this in a chat that collects a reply', () => {
  const selectRunner = async () => {
    select(screen.getByText(/runner starts/).firstChild!, 4, 10);
    await releaseMouse();
  };

  it('adds it to the reply while the text is still selected, sends nothing and hides', async () => {
    let selectedDuringCall = '';
    const onCollect = vi.fn(() => { selectedDuringCall = window.getSelection()!.toString(); return true; });
    const onSend = vi.fn(() => true);
    render(<Pane onSend={onSend} onComment={() => {}} onCollect={onCollect} />);
    await selectRunner();
    fireEvent.click(button()!);
    expect(onCollect).toHaveBeenCalledTimes(1);
    expect(selectedDuringCall).toBe('runner');
    expect(onSend).not.toHaveBeenCalled();
    expect(popover()).toBeNull();
    expect(window.getSelection()!.isCollapsed).toBe(true);
  });

  it('sends the question at once when the selection has no passage to add', async () => {
    const onSend = vi.fn(() => true);
    render(<Pane onSend={onSend} onComment={() => {}} onCollect={() => false} />);
    await selectRunner();
    fireEvent.click(button()!);
    expect(onSend).toHaveBeenCalledWith(explainMessage('runner'));
    expect(popover()).toBeNull();
  });

  it('sends at once, as before, where nothing is collected', async () => {
    const onSend = vi.fn(() => true);
    render(<Pane onSend={onSend} />);
    await selectRunner();
    fireEvent.click(button()!);
    expect(onSend).toHaveBeenCalledWith(explainMessage('runner'));
  });
});
