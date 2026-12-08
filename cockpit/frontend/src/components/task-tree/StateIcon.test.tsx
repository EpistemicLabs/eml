// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import type { TaskLike } from '@/components/tasks-card/taskTree';

import { StateIcon, stateIconOf, type StateIconKind } from './StateIcon';

afterEach(cleanup);

const task = (over: Partial<TaskLike>): TaskLike => ({ id: 't', spaceId: 's', project: 'p', title: 'T', status: 'active', parentId: null, ...over } as TaskLike);

describe('stateIconOf', () => {
  it('reads the task\'s state', () => {
    expect(stateIconOf(task({ status: 'resolved' }))).toBe('done');
    expect(stateIconOf(task({ status: 'invalidated' }))).toBe('dropped');
    expect(stateIconOf(task({ turn: 'needs_you' }))).toBe('you');
    expect(stateIconOf(task({ turn: 'review' }))).toBe('you');
    expect(stateIconOf(task({ turn: 'agent_working' }))).toBe('working');
    expect(stateIconOf(task({ status: 'planned' }))).toBe('planned');
    // A planned main task with a step under way is in progress.
    expect(stateIconOf(task({ status: 'planned', turn: 'waiting_on_others', group: 'steps', stepStarted: true }))).toBe('quiet');
    expect(stateIconOf(task({ turn: 'waiting_on_others' }))).toBe('quiet');
  });

  it('tells a stopped or stuck task from one that waits for you', () => {
    expect(stateIconOf(task({ turn: 'agent_working', group: 'stale' }))).toBe('stopped');
    expect(stateIconOf(task({ turn: 'needs_you', group: 'nobody' }))).toBe('stopped');
    // A run that failed: the board's needs_you, but stopped.
    expect(stateIconOf(task({ turn: 'needs_you', group: 'failed' }))).toBe('stopped');
    expect(stateIconOf(task({ turn: 'needs_you', waitingOn: { who: 'lara', kind: 'stopped' } }))).toBe('stopped');
    expect(stateIconOf(task({ status: 'resolved', group: 'failed' }))).toBe('done');
  });
});

describe('StateIcon', () => {
  const draw = (kind: StateIconKind) => render(<StateIcon kind={kind} />).container.querySelector('svg')!;

  it('draws you and stopped as a ring with a dot inside, each in its hue', () => {
    for (const [kind, hue] of [['you', 'text-status-you'], ['stopped', 'text-status-stopped']] as const) {
      const svg = draw(kind);
      expect(svg.getAttribute('class')).toContain(hue);
      const [ring, dot] = [...svg.querySelectorAll('circle')];
      expect(ring.getAttribute('fill')).toBe('none');
      expect(dot.getAttribute('fill')).toBe('currentColor');
      cleanup();
    }
  });

  it('draws working as one smaller filled dot that pulses', () => {
    const svg = draw('working');
    const circles = svg.querySelectorAll('circle');
    expect(circles).toHaveLength(1);
    expect(Number(circles[0].getAttribute('r'))).toBeLessThan(5);
    expect(svg.getAttribute('class')).toContain('animate-(--animate-v2-pulse)');
  });

  it('draws the quiet shapes in the faint grey: ring, dotted ring, ring with a tick, struck-through ring', () => {
    expect(draw('quiet').querySelectorAll('circle, path')).toHaveLength(1);
    cleanup();
    expect(draw('planned').querySelector('circle')!.getAttribute('stroke-dasharray')).toBeTruthy();
    cleanup();
    for (const kind of ['done', 'dropped'] as const) {
      const svg = draw(kind);
      expect(svg.querySelector('path')).not.toBeNull();
      expect(svg.getAttribute('class')).toContain('text-(--color-v2-faint)');
      cleanup();
    }
  });

  it('says its state as a word when asked, and is hidden from screen readers otherwise (UI11)', () => {
    const plain = draw('you');
    expect(plain.getAttribute('aria-hidden')).toBe('true');
    expect(plain.querySelector('title')).toBeNull();
    cleanup();
    const said = render(<StateIcon kind="stopped" label />).container.querySelector('svg')!;
    expect(said.getAttribute('role')).toBe('img');
    expect(said.getAttribute('aria-label')).toBe('Stopped');
    expect(said.querySelector('title')!.textContent).toBe('Stopped');
    cleanup();
    expect(render(<StateIcon kind="done" label="Closed as done" />).container.querySelector('svg')!.getAttribute('aria-label')).toBe('Closed as done');
  });

  it('draws a column head glyph in the head grey without the pulse', () => {
    for (const kind of ['you', 'working'] as const) {
      const cls = render(<StateIcon kind={kind} glyph />).container.querySelector('svg')!.getAttribute('class')!;
      expect(cls).toContain('text-muted-foreground');
      expect(cls).not.toContain('animate-');
      expect(cls).not.toContain('text-status-you');
      cleanup();
    }
  });
});
