// @vitest-environment jsdom
// A split onto a task that already has its session (lib/split.ts): the brief went to that session, so its pane comes
// forward or opens, and Undo of that split leaves the pane open. A split that started a session closes that session's
// pane on Undo.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const panes = vi.hoisted(() => ({
  paneHoldingSession: vi.fn<(id: string) => { id: string } | undefined>(),
  activatePane: vi.fn(),
  openInPane: vi.fn(),
  removePane: vi.fn(),
  getDeskOfPane: vi.fn(() => undefined),
}));
const live = vi.hoisted(() => ({ board: undefined as unknown }));
const presence = vi.hoisted(() => vi.fn());
const sent = vi.hoisted(() => vi.fn((_text: string, _images: string[], _files: unknown[]) => true));
const split = vi.hoisted(() => ({ result: null as Record<string, unknown> | null, undoSplit: vi.fn(async () => ({ ok: true })) }));

vi.mock('@/stores/usePaneStore', () => panes);
vi.mock('@/stores/useSpaceStore', () => ({ useSpaces: () => [] }));
vi.mock('@/lib/task-board', () => ({ useTaskBoard: () => ({ data: live.board }), closeTask: vi.fn() }));
vi.mock('@/lib/split', async (importActual) => ({ ...(await importActual<typeof import('@/lib/split')>()), undoSplit: split.undoSplit }));
vi.mock('@/hooks/useCompactLayout', () => ({ useCompactLayout: () => false }));
vi.mock('@/components/main-content/view/subcomponents/SessionStatusBar', () => ({ default: () => null }));
vi.mock('./useChatSocket', () => {
  const noop = () => {};
  return { useChatSocket: () => ({ start: noop, send: sent, interrupt: noop, answer: noop, setMode: () => true, setModel: () => true, setEffort: noop, stopAgent: noop, reconnect: noop, takeOver: noop, restart: noop, askToolServers: noop, changeToolServer: noop, finishToolServerSignIn: noop, presence: presence }) };
});
vi.mock('./Composer', () => ({
  Composer: ({ onSend, note }: { onSend: (text: string, images: string[], files: Array<{ id: string; name: string; size: number }>) => boolean; note: string | null }) => <><button type="button" onClick={() => onSend('/split', [], [])}>Split command</button><button type="button" onClick={() => onSend('/split', [], [{ id: 'u1', name: 'a.pdf', size: 3 }])}>Split command with a file</button><span data-testid="note">{note}</span></>,
  ModelPicker: () => null,
  EffortPicker: () => null,
}));
// /split opens the New task window with the split's prefill (lib/new-task.ts); the test finishes it through its onDone.
const opened = vi.hoisted(() => ({ list: [] as Array<{ split?: { sessionId: string; projectId: string; onDone: (result: unknown) => void } }> }));

import { NEW_TASK_EVENT } from '@/lib/new-task';
import { ChatPane, readsNote } from './ChatPane';
import { receiveEvent } from './chat-store';

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
const listen = (e: Event) => { opened.list.push((e as CustomEvent<(typeof opened.list)[number]>).detail); };
beforeEach(() => { opened.list = []; window.addEventListener(NEW_TASK_EVENT, listen); });
afterEach(() => { cleanup(); vi.clearAllMocks(); window.removeEventListener(NEW_TASK_EVENT, listen); });

const UNDO_UNTIL = new Date(Date.now() + 60_000).toISOString();

function splitOff(result: Record<string, unknown>) {
  split.result = { opId: `op-${Math.random()}`, undoUntil: UNDO_UNTIL, title: 'Invoices', parked: false, ...result };
  render(<QueryClientProvider client={new QueryClient()}><ChatPane paneId="p1" projectId="proj" sessionId="s-from" session={null} isActive /></QueryClientProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Split command' }));
  // The window opens on this chat's session and project.
  expect(opened.list.at(-1)?.split).toMatchObject({ sessionId: 's-from', projectId: 'proj' });
  act(() => { opened.list.at(-1)!.split!.onDone(split.result); });
}

async function undo() {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })); });
}

describe('a split in the chat pane', () => {
  it.each([
    ['onto the session its task has', { sessionId: 's-holder', routed: true }, 1],
    ['into a session of its own, with you', { sessionId: 's-new' }, 1],
    ['parked', { parked: true }, 0],
  ])('closes the search window when it shows a session: %s', (_what, result, times) => {
    const closed = vi.fn();
    window.addEventListener('cockpit:search-close', closed);
    splitOff(result);
    expect(closed).toHaveBeenCalledTimes(times);
    window.removeEventListener('cockpit:search-close', closed);
  });

  it('routed to the session the task had: brings that session\'s pane forward', async () => {
    panes.paneHoldingSession.mockReturnValue({ id: 'pane-holder' });
    splitOff({ sessionId: 's-holder', routed: true });
    expect(panes.activatePane).toHaveBeenCalledWith('pane-holder');
    expect(panes.openInPane).not.toHaveBeenCalled();
  });

  it('routed to a session no pane shows: opens it in a new pane', async () => {
    panes.paneHoldingSession.mockReturnValue(undefined);
    splitOff({ sessionId: 's-holder', routed: true });
    expect(panes.openInPane).toHaveBeenCalledWith({ surface: 'session', projectId: 'proj', sessionId: 's-holder' });
  });

  it('a split that started a session opens nothing itself (the queue opens it)', async () => {
    splitOff({ sessionId: 's-new' });
    expect(panes.activatePane).not.toHaveBeenCalled();
    expect(panes.openInPane).not.toHaveBeenCalled();
  });

  it('Undo of a routed split leaves the holder\'s pane open', async () => {
    panes.paneHoldingSession.mockReturnValue({ id: 'pane-holder' });
    splitOff({ sessionId: 's-holder', routed: true });
    await undo();
    expect(split.undoSplit).toHaveBeenCalledTimes(1);
    expect(panes.removePane).not.toHaveBeenCalled();
    expect(screen.getByText('Split of Invoices undone')).toBeTruthy();
  });

  it('Undo of a split that started a session closes that session\'s pane', async () => {
    panes.paneHoldingSession.mockReturnValue({ id: 'pane-new' });
    splitOff({ sessionId: 's-new' });
    await undo();
    expect(panes.paneHoldingSession).toHaveBeenCalledWith('s-new');
    expect(panes.removePane).toHaveBeenCalledWith('pane-new');
  });
});

it('says under the message box how many steps the agent reads, in one, several and none', () => {
  expect([undefined, 0, 1, 4].map(readsNote)).toEqual([null, null, 'The agent reads 1 sub-task before it answers', 'The agent reads 4 sub-tasks before it answers']);
  live.board = { viewer: 'me', tasks: [{ id: 'other', sessionIds: ['s-x'], reads: 9 }, { id: 'main', sessionIds: ['s-note'], reads: 4 }] };
  const pane = (sessionId: string) => <QueryClientProvider client={new QueryClient()}><ChatPane paneId="p1" projectId="proj" sessionId={sessionId} session={null} isActive /></QueryClientProvider>;
  const { rerender } = render(pane('s-note'));
  expect(screen.getByTestId('note').textContent).toBe('The agent reads 4 sub-tasks before it answers');
  rerender(pane('s-without-task'));
  expect(screen.getByTestId('note').textContent).toBe('');
  live.board = undefined;
});

it('draws a read of the steps and one of the whole tree', async () => {
  receiveEvent('s-reads', 1, { kind: 'user_message', id: 'm', text: 'where do we stand?', queued: false });
  receiveEvent('s-reads', 2, { kind: 'steps_read', id: 'm', at: 0, count: 4, same: false, lines: ['- a'] });
  receiveEvent('s-reads', 3, { kind: 'tool_call', toolId: 't', name: 'mcp__cockpit__read_tree', toolKind: 'other', title: '', input: { before: 'loading it' } });
  render(<QueryClientProvider client={new QueryClient()}><ChatPane paneId="p1" projectId="proj" sessionId="s-reads" session={null} isActive /></QueryClientProvider>);
  expect(await screen.findByRole('button', { name: /^Read 4 sub-tasks/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Checking the whole tree before loading it/ })).toBeTruthy();
});

it('tells the host of input in the pane, at most every five seconds', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  const { container } = render(<QueryClientProvider client={new QueryClient()}><ChatPane paneId="p1" projectId="proj" sessionId="s-input" session={null} isActive /></QueryClientProvider>);
  const pane = container.querySelector('.chat-pane')!;
  fireEvent.keyDown(pane);
  now.mockReturnValue(1_004_000);
  fireEvent.wheel(pane);
  expect(presence.mock.calls).toEqual([[false, true]]);
  for (const [at, input] of [[1_006_000, fireEvent.wheel], [1_012_000, fireEvent.pointerDown], [1_018_000, fireEvent.touchMove]] as const) {
    now.mockReturnValue(at);
    input(pane);
  }
  expect(presence).toHaveBeenCalledTimes(4);
  now.mockRestore();
});

describe('/split with a file attached', () => {
  it('goes to the agent as a message, and the split does not open', () => {
    render(<QueryClientProvider client={new QueryClient()}><ChatPane paneId="p1" projectId="proj" sessionId="s-split-file" session={null} isActive /></QueryClientProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Split command with a file' }));
    expect(sent).toHaveBeenCalledWith('/split', [], [{ id: 'u1', name: 'a.pdf', size: 3 }]);
    expect(opened.list).toHaveLength(0);
  });
});
