// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NewTaskPrefill } from '@/lib/new-task';

import type { Engram } from '@/lib/types';
import type { Project } from '@/types/app';

// Advance task opens the New task window on the task (lib/new-task.ts), with the task-run prompt: Agent alone
// in the Tasks view (it runs on the host), With me elsewhere. The window sends it (NewTaskWindow.test.tsx).

vi.mock('@/stores/usePaneStore', () => ({ openInPane: vi.fn() }));
vi.mock('@/stores/useTeamStore', () => ({ useWritable: () => ({ writable: true, reason: null }) }));
vi.mock('@/stores/useSpaceStore', () => ({ useActiveSpace: () => ({ id: 'main', name: 'Main', main: true }) }));

const { TaskRunCard } = await import('./task-run');
const { NEW_TASK_EVENT } = await import('@/lib/new-task');

const engram = { id: 't1', type: 'task', title: 'homepage-v4b', content: 'Build it', status: 'active', scope: 'project.website' } as unknown as Engram;
const projects = [{ projectId: 'bp-website', brainProjectId: 'website', displayName: 'Website', sessions: [] }] as unknown as Project[];

const opened: NewTaskPrefill[] = [];
const listen = (e: Event) => { opened.push((e as CustomEvent<NewTaskPrefill>).detail); };

describe('the task run card', () => {
  beforeEach(() => { opened.length = 0; window.addEventListener(NEW_TASK_EVENT, listen); });
  afterEach(() => { cleanup(); window.removeEventListener(NEW_TASK_EVENT, listen); });

  it('in the Tasks view opens the window on Agent alone, with the task-run prompt and the task\'s project', () => {
    render(<TaskRunCard engram={engram} projects={projects} background />);
    fireEvent.click(screen.getByText('Advance task'));
    expect(opened).toHaveLength(1);
    expect(opened[0].existing).toMatchObject({
      taskId: 't1', spaceId: 'main', mode: 'alone',
      advance: { projectId: 'bp-website', title: 'homepage-v4b', promptByUser: false, prompt: expect.stringContaining('Use the task-run skill for task homepage-v4b (id t1).') },
    });
  });

  it('elsewhere opens it on With me, and every Advance names a new operation', () => {
    const started = vi.fn();
    render(<TaskRunCard engram={engram} projects={projects} onStarted={started} />);
    fireEvent.click(screen.getByText('Advance task'));
    fireEvent.click(screen.getByText('Advance task'));
    expect(opened[0].existing?.mode).toBe('with_me');
    expect(opened[0].existing?.advance?.opId).not.toBe(opened[1].existing?.advance?.opId);
    expect(started).toHaveBeenCalledTimes(2);
  });

  it('shows the run instead when the task already has one', () => {
    const withRun = [{ ...projects[0], sessions: [{ id: 'r1', taskId: 't1', summary: 'run' }] }] as unknown as Project[];
    render(<TaskRunCard engram={engram} projects={withRun} />);
    expect(screen.getByText('Open run')).toBeTruthy();
    expect(screen.queryByText('Advance task')).toBeNull();
  });
});
