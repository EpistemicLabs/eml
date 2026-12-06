import { describe, expect, it } from 'vitest';

import type { ChatItem } from './chat-state';
import { fallbackQuestions, matchQuestions, questionKey, waitingMessage } from './reply-questions';

const user = (id: string, origin?: { kind: string; at: number }): ChatItem => ({ type: 'user', id, text: 'Please go ahead.', queued: false, images: [], ...(origin ? { origin } : {}) });
const assistant = (id: string, streaming = false): ChatItem => ({ type: 'assistant', id, text: 'Done. Should I deploy?', streaming });
const endTurn = (id: string, input: Record<string, unknown>, status: 'completed' | 'failed' = 'completed'): ChatItem => ({
  type: 'tool', id, name: 'mcp__cockpit__end_turn', toolKind: 'other', title: 'end_turn', input, status, output: '',
});
/** A question as waitingMessage names it. */
const question = (text: string, options: string[] = []) => ({ text, options });
const read = (id: string): ChatItem => ({ type: 'tool', id, name: 'Read', toolKind: 'read', title: 'Read', input: {}, status: 'completed', output: '' });

describe('waitingMessage', () => {
  it('names the latest message and the questions of its end_turn call', () => {
    const items = [user('u1'), read('t1'), assistant('a1'), endTurn('t2', { result: 'Waits.', questions: ['Should I deploy?', 'Keep the flag?'] })];
    expect(waitingMessage(items, 'idle')).toEqual({ messageId: 'a1', questions: [question('Should I deploy?'), question('Keep the flag?')] });
  });

  it('names each question\'s answer options with its text', () => {
    const items = [user('u1'), assistant('a1'), endTurn('t1', { result: 'Waits.', questions: ['Should I deploy?', { text: 'Which layout?', options: ['Cards', 'Table'] }] })];
    expect(waitingMessage(items, 'idle')).toEqual({ messageId: 'a1', questions: [question('Should I deploy?'), question('Which layout?', ['Cards', 'Table'])] });
  });

  it('marks nothing when the end_turn call asks no questions', () => {
    const items = [user('u1'), assistant('a1'), endTurn('t1', { result: 'Done.' })];
    expect(waitingMessage(items, 'idle')).toBeNull();
  });

  it('falls back to the message itself when the turn ended without an end_turn call', () => {
    expect(waitingMessage([user('u1'), assistant('a1')], 'idle')).toEqual({ messageId: 'a1', questions: null });
  });

  it('waits for the turn to end before falling back', () => {
    expect(waitingMessage([user('u1'), assistant('a1')], 'working')).toBeNull();
    expect(waitingMessage([user('u1'), assistant('a1')], 'waiting')).toBeNull();
  });

  it('a call made in an earlier turn does not count', () => {
    const items = [user('u1'), assistant('a0'), endTurn('t1', { result: 'x', questions: ['Old?'] }), user('u2'), assistant('a1')];
    expect(waitingMessage(items, 'idle')).toEqual({ messageId: 'a1', questions: null });
  });

  it('a refused end_turn call does not count', () => {
    const items = [user('u1'), assistant('a1'), endTurn('t1', { result: 'x', questions: ['Deploy?'] }, 'failed')];
    expect(waitingMessage(items, 'idle')).toEqual({ messageId: 'a1', questions: null });
  });

  it('nothing waits once the user has written after the message', () => {
    const items = [user('u1'), assistant('a1'), endTurn('t1', { result: 'x', questions: ['Deploy?'] }), user('u2')];
    expect(waitingMessage(items, 'working')).toBeNull();
  });

  it('nothing waits while the latest message is still streaming', () => {
    const items = [user('u1'), assistant('a0'), assistant('a1', true)];
    expect(waitingMessage(items, 'working')).toBeNull();
  });

  it('lines the cockpit wrote are not the user answering', () => {
    const cockpit = { kind: 'wake', at: 1 };
    const items = [user('u1'), assistant('a1'), endTurn('t1', { result: 'x', questions: ['Deploy?'] }), user('c1', cockpit)];
    expect(waitingMessage(items, 'idle')).toEqual({ messageId: 'a1', questions: [question('Deploy?')] });
  });

  it('a cockpit line does not end the turn the questions belong to', () => {
    const cockpit = { kind: 'wake', at: 1 };
    const items = [user('u1'), endTurn('t1', { result: 'x', questions: ['Deploy?'] }), user('c1', cockpit), assistant('a1')];
    expect(waitingMessage(items, 'idle')).toEqual({ messageId: 'a1', questions: [question('Deploy?')] });
  });

  it('nothing waits in a chat without an agent message', () => {
    expect(waitingMessage([], 'idle')).toBeNull();
    expect(waitingMessage([user('u1')], 'idle')).toBeNull();
  });
});

describe('waitingMessage while a reply answers an earlier message', () => {
  const asked = [user('u1'), assistant('a1'), endTurn('t1', { result: 'Waits.', questions: ['Should I deploy?'] })];
  const explained = [...asked, user('u2'), assistant('a2'), endTurn('t2', { result: 'Explained.' })];

  it('keeps the message the reply answers, with its questions, after a later round trip', () => {
    expect(waitingMessage(explained, 'idle')).toBeNull();
    expect(waitingMessage(explained, 'idle', 'a1')).toEqual({ messageId: 'a1', questions: [question('Should I deploy?')] });
    expect(waitingMessage([...explained.slice(0, -1)], 'working', 'a1')).toEqual({ messageId: 'a1', questions: [question('Should I deploy?')] });
  });

  it('keeps a message of the "?" fallback, its turn being over', () => {
    const items = [user('u1'), assistant('a1'), user('u2'), assistant('a2', true)];
    expect(waitingMessage(items, 'working', 'a1')).toEqual({ messageId: 'a1', questions: null });
  });

  it('keeps none whose questions are not known, and none no longer shown', () => {
    const marksNothing = [user('u1'), assistant('a1'), endTurn('t1', { result: 'Done.' }), user('u2'), assistant('a2')];
    expect(waitingMessage(marksNothing, 'idle', 'a1')).toEqual({ messageId: 'a2', questions: null });
    expect(waitingMessage(asked, 'idle', 'gone')).toEqual({ messageId: 'a1', questions: [question('Should I deploy?')] });
  });
});

describe('questionKey', () => {
  it('ignores numbering, markdown, case and punctuation', () => {
    expect(questionKey('1. **Should I** deploy to `prod`?')).toBe('should i deploy to prod');
    expect(questionKey('  2)  Keep the   flag?! ')).toBe('keep the flag');
    expect(questionKey('- Rename it?')).toBe('rename it');
  });
});

describe('matchQuestions', () => {
  it('finds each question of a numbered list in its item', () => {
    const blocks = ['Two things before I go on:', 'Should I deploy to prod?', 'Keep the old flag?', 'Everything else is done.'];
    expect(matchQuestions(['Should I deploy to prod?', 'Keep the old flag?'], blocks)).toEqual([1, 2]);
  });

  it('matches when the message formats the question with bold or code', () => {
    const blocks = ['Context first.', 'Should I deploy the **release** to prod_main now?'];
    expect(matchQuestions(['Should I deploy the release to `prod_main` now?'], blocks)).toEqual([1]);
  });

  it('matches a block that holds the question with more around it', () => {
    const blocks = ['The tests pass. Should I deploy to prod? It takes a minute.'];
    expect(matchQuestions(['Should I deploy to prod?'], blocks)).toEqual([0]);
  });

  it('matches a question that says more than its block', () => {
    const blocks = ['Intro.', 'Should I deploy to prod?'];
    expect(matchQuestions(['Should I deploy to prod? It is late on a Friday.'], blocks)).toEqual([1]);
  });

  it('matches a paraphrase by its words', () => {
    const blocks = ['Shall I update the changelog for the release as well?', 'Unrelated closing words here.'];
    expect(matchQuestions(['Should I also update the changelog for this release?'], blocks)).toEqual([0]);
  });

  it('gives each block to one question only, in message order', () => {
    const blocks = ['Deploy now?', 'Deploy now?'];
    expect(matchQuestions(['Deploy now?', 'Deploy now?'], blocks)).toEqual([0, 1]);
  });

  it('an exact match wins over an earlier block that only contains the question', () => {
    const blocks = ['Summary: deploy now? I think yes.', 'Deploy now?'];
    expect(matchQuestions(['Deploy now?'], blocks)).toEqual([1]);
  });

  it('leaves a question unplaced when no block fits', () => {
    const blocks = ['The build is green.', 'Nothing else changed.'];
    expect(matchQuestions(['Should the logo be blue?', ''], blocks)).toEqual([null, null]);
  });

  it('a short block does not count as the question it appears in', () => {
    expect(matchQuestions(['Should I deploy now?'], ['Deploy'])).toEqual([null]);
  });
});

describe('fallbackQuestions', () => {
  it('takes the blocks that end in a question mark', () => {
    expect(fallbackQuestions(['Done.', 'Should I deploy?', 'Is "this" fine?"', 'Why? Because.', 'Keep it (or not?)'])).toEqual([1, 2, 4]);
  });
});
