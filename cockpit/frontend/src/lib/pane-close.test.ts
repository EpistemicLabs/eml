import { describe, expect, it, vi } from 'vitest';

const protectedIds = vi.hoisted(() => new Set<string>());
vi.mock('@/stores/usePaneStore', () => ({ isPaneProtected: (id: string) => protectedIds.has(id), getPane: () => undefined, removePane: () => {} }));
vi.mock('@/utils/api', () => ({ api: {} }));

import { canClosePane, hasPhoneHeader } from './pane-close';

describe('closing a pane', () => {
  it('closes a pane among others, and the last one only while it holds a project', () => {
    expect(canClosePane({ id: 'a', projectId: null }, 2)).toBe(true);
    expect(canClosePane({ id: 'a', projectId: 'p' }, 1)).toBe(true);
    expect(canClosePane({ id: 'a', projectId: null }, 1)).toBe(false);
    expect(canClosePane(undefined, 2)).toBe(false);
  });

  it('never closes a pinned or main pane', () => {
    protectedIds.add('main');
    expect(canClosePane({ id: 'main', projectId: 'p' }, 3)).toBe(false);
    protectedIds.clear();
  });
});

describe('a phone pane with its own header', () => {
  it('is a session\'s chat, not its terminal fallback and not an empty chat pane', () => {
    expect(hasPhoneHeader({ paneView: 'chat', sessionId: 's', terminalFallback: false })).toBe(true);
    expect(hasPhoneHeader({ paneView: 'chat', sessionId: 's', terminalFallback: true })).toBe(false);
    expect(hasPhoneHeader({ paneView: 'chat', sessionId: null })).toBe(false);
    expect(hasPhoneHeader({ paneView: 'brain', sessionId: 's' })).toBe(false);
    expect(hasPhoneHeader(undefined)).toBe(false);
  });
});
