import { describe, expect, it } from 'vitest';

import type { SpaceInfo } from '@/stores/useSpaceStore';
import type { TurnInfo } from '@/stores/useTurnStateStore';
import { agentLetter, allSessionState, commandWord, isRead, isUnseen, sessionMark, waitsForCommand, workingWord, type AllSession } from './allSessions';

const main: SpaceInfo = { id: 'main-id', name: 'Main', main: true, agent: null, upgrade: null, shared: false, agentName: 'Alpha' };
const OLD = '2026-01-01T00:00:00.000Z';
const FRESH = '2026-02-01T11:00:00.000Z';

const session = (id: string, fields: Partial<AllSession> = {}): AllSession => ({
  id,
  spaceId: main.id,
  state: 'ended',
  createdAt: OLD,
  lastActivity: OLD,
  ...fields,
});
const turn = (state: TurnInfo['state']): TurnInfo => ({ state, since: FRESH });
const attention = (kind: NonNullable<AllSession['attention']>['kind'], at = FRESH) => ({ kind, reason: null, at });

describe('sessionMark', () => {
  it('keeps what a worker reported after its process stopped', () => {
    expect(sessionMark(session('a', { state: 'ended', attention: attention('question') }), undefined)).toBe('question');
    expect(sessionMark(session('a', { state: 'ended', attention: attention('review') }), undefined)).toBe('review');
  });

  it('a new turn takes it away', () => {
    expect(sessionMark(session('a', { state: 'running', attention: attention('review') }), turn('working'))).toBeNull();
  });

  it('a permission card without a report still waits', () => {
    expect(sessionMark(session('a', { state: 'running' }), turn('waiting'))).toBe('waiting');
    expect(sessionMark(session('a', { state: 'ended' }), turn('waiting'))).toBeNull();
  });
});

describe('the one model for every session', () => {
  const seen = '2026-02-01T11:30:00.000Z';

  it('a result without a request leaves once seen, whoever started the session', () => {
    expect(sessionMark(session('a', { resultAt: FRESH }), undefined)).toBe('result');
    expect(sessionMark(session('a', { resultAt: null, readAt: seen }), undefined)).toBeNull();
    expect(sessionMark(session('w', { worker: true, attention: attention('done') }), undefined)).toBe('result');
    expect(sessionMark(session('w', { worker: true, attention: attention('done'), readAt: seen }), undefined)).toBeNull();
  });

  it('a check stays after it is read, until it is dealt with', () => {
    const read = session('r', { attention: attention('review'), resultAt: null, readAt: seen });
    expect(sessionMark(read, undefined)).toBe('review');
    expect(isRead(read)).toBe(true);
  });

  it('a question or failure stays after it is read', () => {
    expect(sessionMark(session('q', { attention: attention('question'), readAt: seen }), undefined)).toBe('question');
    expect(sessionMark(session('f', { attention: attention('failed'), readAt: seen }), undefined)).toBe('failed');
  });

  it('what a session asks outranks its result', () => {
    expect(sessionMark(session('a', { state: 'running', resultAt: FRESH }), turn('waiting'))).toBe('waiting');
    expect(sessionMark(session('a', { attention: attention('question'), resultAt: FRESH }), undefined)).toBe('question');
    expect(sessionMark(session('a', { attention: attention('review'), resultAt: FRESH }), undefined)).toBe('review');
  });

  it('a new turn hides the mark', () => {
    expect(sessionMark(session('a', { state: 'running', resultAt: FRESH }), turn('working'))).toBeNull();
  });

  it('only what seeing would change counts as unseen', () => {
    expect(isUnseen(session('a', { resultAt: FRESH }))).toBe(true);
    expect(isUnseen(session('a', { attention: attention('review') }))).toBe(true);
    expect(isUnseen(session('a', { attention: attention('review'), readAt: seen }))).toBe(false);
    expect(isUnseen(session('a'))).toBe(false);
  });
});

describe('agentLetter', () => {
  it('is the first letter of the agent, upper case', () => {
    expect(agentLetter({ id: 'a', name: 'Main', main: true, agent: null, upgrade: null, shared: false, agentName: 'motti' })).toBe('M');
  });

  it('falls back to the space name', () => {
    expect(agentLetter({ id: 'b', name: 'Life', main: false, agent: null, upgrade: null, shared: false })).toBe('L');
  });
});

describe('allSessionState', () => {
  it('counts an ended session as idle whatever the tracker kept', () => {
    expect(allSessionState(session('a', { state: 'ended' }), turn('waiting'))).toBe('idle');
    expect(allSessionState(session('a', { state: 'running' }), turn('waiting'))).toBe('waiting');
  });
});

describe('workingWord', () => {
  const since = '2026-02-01T11:00:00.000Z';

  it('says working while its own turn runs', () => {
    expect(workingWord({ state: 'working', since })).toBe('Working');
    expect(workingWord({ state: 'working', since, helpers: 0 })).toBe('Working');
    expect(workingWord(undefined)).toBe('Working');
  });

  it('says what it waits for once its own turn is over', () => {
    expect(workingWord({ state: 'working', since, helpers: 1 })).toBe('Waiting for 1 subagent');
    expect(workingWord({ state: 'working', since, helpers: 3 })).toBe('Waiting for 3 subagents');
  });

  it('names a workflow run it waits for alone, with how far its agents are', () => {
    const run = (running: number, done: number) => ({ state: 'working' as const, since, workflows: [{ name: 'review-changes', running, done }] });
    expect(workingWord(run(3, 4))).toBe('Waiting for review-changes · 3 agents running, 4 done');
    expect(workingWord(run(1, 0))).toBe('Waiting for review-changes · 1 agent running');
    expect(workingWord(run(0, 2))).toBe('Waiting for review-changes · 2 done');
    expect(workingWord(run(0, 0))).toBe('Waiting for review-changes');
  });

  it('counts workflow runs, alone or beside subagents', () => {
    const run = { name: 'review-changes', running: 1, done: 0 };
    expect(workingWord({ state: 'working', since, workflows: [run, { ...run, name: 'spec' }] })).toBe('Waiting for 2 workflows');
    expect(workingWord({ state: 'working', since, helpers: 2, workflows: [run] })).toBe('Waiting for 2 subagents and 1 workflow');
    expect(workingWord({ state: 'working', since, helpers: 1, workflows: [run, run] })).toBe('Waiting for 1 subagent and 2 workflows');
    expect(workingWord({ state: 'working', since, workflows: [] })).toBe('Working');
    expect(workingWord({ state: 'done', since, workflows: [run] })).toBe('Working');
  });
});

describe('waitsForCommand', () => {
  const tests = { description: 'Run the tests', since: FRESH };
  const done: TurnInfo = { state: 'done', since: FRESH, commands: [tests] };

  it('is a running session whose turn is over while a command it started runs', () => {
    expect(waitsForCommand(session('a', { state: 'running' }), done)).toBe(true);
    expect(waitsForCommand(session('a', { state: 'running', attention: attention('review') }), done)).toBe(true);
    expect(waitsForCommand(session('a', { state: 'running' }), { state: 'done', since: FRESH })).toBe(false);
  });

  it('is not one at work, one that asks the user, or one whose process ended', () => {
    expect(waitsForCommand(session('a', { state: 'running' }), { ...done, state: 'working' })).toBe(false);
    expect(waitsForCommand(session('a', { state: 'running' }), { ...done, state: 'waiting' })).toBe(false);
    expect(waitsForCommand(session('a', { state: 'running', attention: attention('question') }), done)).toBe(false);
    expect(waitsForCommand(session('a', { state: 'running', attention: attention('failed') }), done)).toBe(false);
    expect(waitsForCommand(session('a', { state: 'ended' }), done)).toBe(false);
  });

  it('says how many commands it waits for', () => {
    expect(commandWord(done)).toBe('Waiting for a command');
    expect(commandWord({ ...done, commands: [tests, tests] })).toBe('Waiting for 2 commands');
  });
});

