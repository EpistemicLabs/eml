// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { BoardTask, TaskRun } from '@/lib/task-board';

import { NextLook } from './NextLook';

const NOW = Date.parse('2026-11-19T03:35:00Z');
const task: BoardTask = {
  id: 'daily', spaceId: 'main', spaceName: 'Main', project: 'acme', title: 'daily-brief', status: 'active', parentId: null, updatedAt: null,
  turn: 'agent_scheduled', group: 'routine', agent: 'atlas', mode: 'autonomous', coverage: { ok: true, how: 'at_time' }, urgency: 0, important: false, sessionIds: [], working: false,
  nextRunAt: '2026-11-19T03:00:00.000Z', hasSchedule: true, owner: 'member', schedule: { crons: ['0 8 * * 1-5'], time_zone: 'Asia/Bangkok' },
};
const waiting = (note: string): TaskRun => ({ id: 'r', number: 1, trigger: 'schedule', dueAt: '2026-11-19T03:00:00.000Z', status: 'waiting', sessionId: null, startedAt: null, finishedAt: null, outcome: null, note, session: null });

const show = (run: TaskRun) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ record: null, runs: [run], held: false, running: true }), { status: 200 })));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextLook task={task} viewer="member" now={NOW} onAct={async () => true} onEndSchedule={() => {}} canSet mine cannotClose={false} />
    </QueryClientProvider>,
  );
};

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the next look of a routine', () => {
  it('says that its due run waits until the current session is done', async () => {
    show(waiting('waits until the current session of the task is done'));
    expect(await screen.findByText('waits until the current session is done')).toBeTruthy();
  });

  it('names the time a run that waits for anything else was due', async () => {
    show(waiting('no room'));
    expect(await screen.findByText(/^due since/)).toBeTruthy();
  });
});
