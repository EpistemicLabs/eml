import { describe, expect, it } from 'vitest';

import type { AllSession } from '@/components/sidebar/allSessions';

import { recentSessions } from './launcher';

const session = (id: string, projectId: string, lastActivity: string, extra: Partial<AllSession> = {}): AllSession => ({ id, __projectId: projectId, spaceId: 'main', lastActivity, ...extra } as AllSession);

describe('the launcher', () => {
  it('lists the newest sessions of the space, put-away ones left out', () => {
    const sessions = [session('a', 'bp-qualimero', '2026-11-19T10:00:00Z'), session('b', 'bp-northwind', '2026-11-20T09:00:00Z'), session('c', 'bp-northwind', '2026-11-18T09:00:00Z', { spaceId: 'eml' }), session('d', 'bp-acme', '2026-11-20T10:00:00Z', { archivedAt: 'x' })];
    expect(recentSessions(sessions, 'main', 5).map((s) => s.id)).toEqual(['b', 'a']);
  });

});
