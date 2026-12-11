// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const turns = vi.hoisted(() => ({ value: {} as Record<string, { state: string }> }));
vi.mock('@/components/ui/session-chat', () => ({ SessionChat: () => <div data-testid="session-chat" /> }));
vi.mock('@/stores/useTurnStateStore', () => ({ useTurnStore: () => ({ turns: turns.value }), markSeen: () => {} }));

import type { AllSession } from '@/components/sidebar/allSessions';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import { SessionPanel } from './SessionPanel';

const session = { id: 's1', spaceId: 'main', __projectId: 'bp-acme', summary: 'Sort the mails', createdAt: new Date().toISOString(), lastActivity: null, readAt: null, resultAt: null, attention: null } as unknown as AllSession;
const space = (patch: Partial<SpaceInfo> = {}): SpaceInfo => ({ id: 'main', name: 'Main', main: true, agent: 'atlas', agentName: 'Atlas', upgrade: null, shared: false, ...patch }) as SpaceInfo;
const desk = { nameOf: () => null, open: () => {}, back: () => {} };
const show = (spaces: SpaceInfo[]) => render(<SessionPanel session={session} board={{ projects: [] }} spaces={spaces} desk={desk} onClose={() => {}} />);
afterEach(() => { cleanup(); turns.value = {}; });

describe('a session without a task', () => {
  it('leads its header with the agent\'s tile, pulsing while the agent works', () => {
    show([space()]);
    expect(screen.getByRole('img', { name: 'Atlas' }).textContent).toBe('A');
    cleanup();
    turns.value = { s1: { state: 'working' } };
    show([space()]);
    expect(screen.getByRole('img', { name: 'Atlas, working' }).getAttribute('data-working')).toBe('true');
  });

  it('shows no tile while its space has no agent bound', () => {
    show([space({ agent: null, agentName: null })]);
    expect(screen.queryByRole('img')).toBeNull();
  });
});
