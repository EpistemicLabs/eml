// @vitest-environment jsdom
// The files attached to a message show beside it as chips: one that is there opens from the host, one that is gone
// shows its name only.
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/stores/usePaneStore', () => ({
  paneHoldingSession: () => undefined, activatePane: vi.fn(), openInPane: vi.fn(), removePane: vi.fn(), getDeskOfPane: () => undefined,
}));
vi.mock('@/stores/useSpaceStore', () => ({ useSpaces: () => [] }));
vi.mock('@/lib/task-board', () => ({ useTaskBoard: () => ({ data: undefined }), closeTask: vi.fn() }));
vi.mock('@/hooks/useCompactLayout', () => ({ useCompactLayout: () => false }));
vi.mock('@/components/main-content/view/subcomponents/SessionStatusBar', () => ({ default: () => null }));
vi.mock('./useChatSocket', () => {
  const noop = () => {};
  return { useChatSocket: () => ({ start: noop, send: () => true, interrupt: noop, answer: noop, setMode: () => true, setModel: () => true, setEffort: noop, stopAgent: noop, reconnect: noop, takeOver: noop, restart: noop, askToolServers: noop, changeToolServer: noop, finishToolServerSignIn: noop, presence: noop }) };
});
vi.mock('./Composer', () => ({ Composer: () => null, ModelPicker: () => null, EffortPicker: () => null }));

import { ChatPane } from './ChatPane';
import { receiveEvent } from './chat-store';

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(() => { cleanup(); });

describe('files attached to a message', () => {
  it('show as chips that open the file from the host, and one that is gone shows without a link', async () => {
    const sessionId = 's-files-pane';
    render(<QueryClientProvider client={new QueryClient()}><ChatPane paneId="p1" projectId="proj" sessionId={sessionId} session={null} isActive /></QueryClientProvider>);
    const path = '/home/u/.eml-cockpit/chat-files/s1/0f8fad5b-d9cb-469f-a165-70867728950e/Budget 2026.xlsx';
    act(() => {
      receiveEvent(sessionId, 1, {
        kind: 'user_message', id: 'u1', text: 'Sum this up', queued: false,
        files: [{ name: 'Budget 2026.xlsx', size: 2516582, path }, { name: 'old.pdf', size: null, path: '/x/old.pdf' }],
      });
    });
    // The store hands events on with the next frame.
    const files = await screen.findByRole('list', { name: 'Attached files' });
    const link = within(files).getByRole('link', { name: /Budget 2026\.xlsx/ });
    expect(link.getAttribute('href')).toBe(`/api/file?path=${encodeURIComponent(path)}`);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.textContent).toContain('2.4 MB');
    const gone = within(files).getByText('old.pdf');
    expect(gone.closest('a')).toBeNull();
    expect(within(files).getByText('gone')).toBeTruthy();
    expect(screen.getByText('Sum this up')).toBeTruthy();
  });
});
