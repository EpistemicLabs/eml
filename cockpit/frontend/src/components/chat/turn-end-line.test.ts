import { afterEach, describe, expect, it } from 'vitest';

import { setTimeZoneForTest } from '@/lib/time-zone';

import { turnEndLine, turnEndOfTool, type TurnEndCall, type TurnEndContext } from './turn-end-line';

// A Wednesday, local time.
const NOW = new Date(2026, 10, 25, 9, 0).getTime();
const ctx = { owner: 'kim', agent: 'nova', now: NOW };

const call = (input: Record<string, unknown>, name = 'mcp__cockpit__end_turn'): TurnEndCall => {
  const read = turnEndOfTool({ name, input, status: 'completed' });
  if (!read) throw new Error('not a call that ends a turn');
  return read;
};
/** The line as the chat shows it: "Review · Draft is ready". */
const text = (said: TurnEndCall, context: TurnEndContext): string => {
  const { label, detail } = turnEndLine(said, context);
  return detail ? `${label} · ${detail}` : label;
};
const line = (input: Record<string, unknown>, context: TurnEndContext = ctx) => text(call(input), context);

describe('turnEndOfTool', () => {
  it('reads end_turn, with or without the server prefix; session_status is gone', () => {
    expect(turnEndOfTool({ name: 'end_turn', input: { result: 'Shipped' } })).toMatchObject({ kind: 'end_turn', result: 'Shipped', ask: null, check: null, questions: [], failed: null });
    expect(turnEndOfTool({ name: 'mcp__cockpit__session_status', input: { status: 'review', reason: 'Look' } })).toBeNull();
  });

  it('leaves other tools and a refused call alone', () => {
    expect(turnEndOfTool({ name: 'Read', input: { result: 'x' } })).toBeNull();
    expect(turnEndOfTool({ name: 'mcp__cockpit__end_turn', input: { result: 'x' }, status: 'failed' })).toBeNull();
  });

  it('a call the host refused (the tool answered as an error) is no end of the turn: it stays a failed tool row', () => {
    const refused = { name: 'mcp__cockpit__end_turn', input: { result: 'Sent', check: { when: '2020-01-01T10:00', why: 'look' } } };
    expect(turnEndOfTool({ ...refused, status: 'failed' })).toBeNull();
    expect(turnEndOfTool({ ...refused, status: 'completed' })).not.toBeNull();
  });

  it('drops what is not as the tool takes it: an ask without who, empty questions', () => {
    expect(call({ result: 'x', ask: { what: 'look' }, questions: ['', 3, ' One? '], failed: ' ' })).toEqual({ kind: 'end_turn', result: 'x', ask: null, check: null, questions: [{ text: 'One?', options: [] }], failed: null, savedAt: null });
  });

  it('reads a question as its text or as its text with answer options', () => {
    expect(call({ result: 'x', questions: ['Go?', { text: ' Which layout? ', options: [' Cards ', '', 'Table', 4] }, { text: ' ' }, { options: ['A', 'B'] }] })?.questions).toEqual([
      { text: 'Go?', options: [] },
      { text: 'Which layout?', options: ['Cards', 'Table'] },
    ]);
  });

  it('reads ask and check: a kind it does not know is no kind, a check without a when is none given, "none" removes', () => {
    expect(call({ result: 'x', ask: { who: ' kim ', what: 'Sign', kind: 'DO', due: '2026-11-27' }, check: { when: '2026-11-26T10:00', why: 'See' } })).toMatchObject({
      ask: { who: 'kim', what: 'Sign', kind: 'do', due: '2026-11-27' }, check: { when: '2026-11-26T10:00', why: 'See' },
    });
    expect(call({ result: 'x', ask: { who: 'kim', kind: 'later' }, check: { why: 'See' } })).toMatchObject({ ask: { who: 'kim', what: '', kind: null, due: null }, check: null });
    expect(call({ result: 'x', ask: { what: 'Sign' }, check: 'none' })).toMatchObject({ ask: null, check: 'none' });
  });
});

describe('the line of an end_turn call', () => {
  it('failed comes first', () => {
    expect(line({ result: 'Stuck', failed: 'The build does not pass', questions: ['Go on?'], ask: { who: 'kim', what: 'look' } })).toBe('Failed · The build does not pass');
  });

  it('questions go to the Inbox, counted', () => {
    expect(line({ result: 'Half done', questions: ['Which plan?'], ask: { who: 'sam', what: 'answer' } })).toBe('Inbox · 1 question');
    expect(line({ result: 'Half done', questions: ['A?', 'B?', 'C?'] })).toBe('Inbox · 3 questions');
  });

  it('the owner asked is a review of the result; with a when it is their own step and the agent checks back (as the host reads it)', () => {
    expect(line({ result: 'Draft is ready', ask: { who: 'kim', what: 'Read the draft' } })).toBe('Review · Draft is ready');
    expect(line({ result: 'Draft is ready', ask: { who: '@Kim', what: 'Read the draft', kind: 'do' }, check: { when: '2026-11-26T10:00', why: '' } })).toBe('Your move · Read the draft · checks 26 Nov 10:00');
    expect(line({ result: '', ask: { who: 'kim', what: 'Read the draft' } })).toBe('Review · Read the draft');
  });

  it('another member or agent asked is a wait on them, with the check if one is set', () => {
    expect(line({ result: 'Sent over', ask: { who: 'sam', what: 'Approve the budget' } })).toBe('Waiting on Sam · Approve the budget');
    expect(line({ result: 'Sent over', ask: { who: 'echo', what: 'Run the import' }, check: { when: '2026-11-26T10:00', why: '' } })).toBe('Waiting on Echo · Run the import · checks 26 Nov 10:00');
  });

  it('someone outside is named without the prefix', () => {
    expect(line({ result: 'Mail sent', ask: { who: 'outside:Acme GmbH', what: 'Sign the offer' } })).toBe('Waiting on Acme GmbH · Sign the offer');
    expect(line({ result: 'Mail sent', ask: { who: 'outside: Jane', what: 'Reply' }, check: { when: '2026-11-27T10:00', why: '' } })).toBe('Waiting on Jane · Reply · checks 27 Nov 10:00');
    expect(line({ result: 'Mail sent', ask: { who: 'outside:', what: 'Reply' } })).toBe('Waiting on someone outside · Reply');
    // Outside wins over a handle of the same name.
    expect(line({ result: 'Mail sent', ask: { who: 'outside:kim', what: 'Reply' } })).toBe('Waiting on kim · Reply');
  });

  it('the agent itself with a check is a scheduled check, at a time written like the others in the app', () => {
    expect(line({ result: 'Deploy runs', ask: { who: 'nova', what: 'See if it is up' }, check: { when: '2026-11-26T10:00', why: '' } })).toBe('Check scheduled · 26 Nov 10:00');
    expect(line({ result: 'Deploy runs', ask: { who: 'me', what: 'See if it is up' }, check: { when: '2026-11-25T15:30', why: '' } })).toBe('Check scheduled · 15:30');
    expect(line({ result: 'Deploy runs', ask: { who: 'self', what: 'See if it is up' }, check: { when: '2026-11-27T10:00', why: '' } })).toBe('Check scheduled · 27 Nov 10:00');
    expect(line({ result: 'Deploy runs', ask: { who: 'agent', what: 'See if it is up' }, check: { when: '2026-12-14T10:00', why: '' } })).toBe('Check scheduled · 14 Dec 10:00');
    expect(line({ result: 'Deploy runs', ask: { who: 'me', what: 'See if it is up' }, check: { when: 'next week', why: '' } })).toBe('Check scheduled · next week');
  });

  it('everything else is done: no ask, or the agent itself with no time', () => {
    expect(line({ result: 'Merged and deployed' })).toBe('Done · Merged and deployed');
    expect(line({ result: 'Merged', ask: { who: 'nova', what: 'Nothing' } })).toBe('Done · Merged');
    expect(line({})).toBe('Done');
  });

  it('reads who by the words the host takes for the user and for the agent itself', () => {
    // user / owner are the owner, also on a page that does not know the owner's handle yet.
    for (const who of ['user', 'owner', 'User', '@owner']) {
      expect(line({ result: 'Draft is ready', ask: { who, what: 'Read the draft' } }), who).toBe('Review · Draft is ready');
      expect(line({ result: 'Draft is ready', ask: { who, what: 'Read the draft' } }, { now: NOW }), who).toBe('Review · Draft is ready');
    }
    for (const who of ['me', 'self', 'agent', 'myself', 'Myself']) {
      expect(line({ result: 'Runs', ask: { who, what: 'Check' }, check: { when: '2026-11-26T10:00', why: '' } }, { now: NOW }), who).toBe('Check scheduled · 26 Nov 10:00');
    }
    // The owner comes before the agent, as on the host: an owner called "agent" is still the owner.
    expect(line({ result: 'Draft is ready', ask: { who: 'agent', what: 'Read' } }, { now: NOW, owner: 'agent' })).toBe('Review · Draft is ready');
    // Someone outside by the prefix, whatever the name.
    expect(line({ result: 'Mail sent', ask: { who: 'outside:user', what: 'Reply' } })).toBe('Waiting on user · Reply');
    expect(line({ result: 'Mail sent', ask: { who: 'outside:me', what: 'Reply' } })).toBe('Waiting on me · Reply');
  });

  it('without the owner\'s handle a named who is a wait on them, never a review', () => {
    const unknown = { now: NOW, agent: 'nova' };
    expect(line({ result: 'Draft is ready', ask: { who: 'kim', what: 'Read the draft' } }, unknown)).toBe('Waiting on Kim · Read the draft');
    expect(line({ result: 'Draft is ready', ask: { who: 'kim', what: 'Read the draft' } }, { ...unknown, owner: '' })).toBe('Waiting on Kim · Read the draft');
    expect(line({ result: 'Draft is ready', questions: ['Go?'] }, unknown)).toBe('Inbox · 1 question');
  });

  it('without the agent\'s handle only me, self and agent are the agent itself', () => {
    const unknown = { now: NOW, owner: 'kim' };
    expect(line({ result: 'Runs', ask: { who: 'self', what: 'Check' }, check: { when: '2026-11-26T10:00', why: '' } }, unknown)).toBe('Check scheduled · 26 Nov 10:00');
    expect(line({ result: 'Runs', ask: { who: 'nova', what: 'Check' }, check: { when: '2026-11-26T10:00', why: '' } }, unknown)).toBe('Waiting on Nova · Check · checks 26 Nov 10:00');
  });
});

describe('the line of an end_turn call with ask and check (0.25)', () => {
  it('the owner\'s own step is Your move, with its what (else the result), and the check beside it', () => {
    expect(line({ result: 'Offer drafted', ask: { who: 'kim', what: 'Send the offer to Acme', kind: 'do' } })).toBe('Your move · Send the offer to Acme');
    expect(line({ result: 'Offer drafted', ask: { who: 'user', what: '', kind: 'do' } })).toBe('Your move · Offer drafted');
    expect(line({ result: 'Offer drafted', ask: { who: 'kim', what: 'Send the offer', kind: 'do' }, check: { when: '2026-11-26T10:00', why: 'Did Acme answer?' } }))
      .toBe('Your move · Send the offer · checks 26 Nov 10:00');
  });

  it('the owner asked for a review (or with no kind) is Review of the result', () => {
    expect(line({ result: 'Draft is ready', ask: { who: 'kim', what: 'Read the draft', kind: 'review' } })).toBe('Review · Draft is ready');
    expect(line({ result: 'Draft is ready', ask: { who: 'owner', what: 'Read the draft' } })).toBe('Review · Draft is ready');
    expect(line({ result: 'Draft is ready', ask: { who: 'kim', kind: 'review' }, check: { when: '2026-11-27T10:00', why: 'Merge it' } })).toBe('Review · Draft is ready · checks 27 Nov 10:00');
  });

  it('anyone else is a wait on them, with the check when one is set', () => {
    expect(line({ result: 'Sent', ask: { who: 'sam', what: 'Approve the budget' }, check: { when: '2026-11-26T10:00', why: 'x' } })).toBe('Waiting on Sam · Approve the budget · checks 26 Nov 10:00');
    expect(line({ result: 'Sent', ask: { who: 'outside:Acme GmbH', what: 'Sign' } })).toBe('Waiting on Acme GmbH · Sign');
  });

  it('a check alone is a scheduled check; check none or no check without an ask is done', () => {
    expect(line({ result: 'Deploy runs', check: { when: '2026-11-25T15:30', why: 'Is it up?' } })).toBe('Check scheduled · 15:30');
    expect(line({ result: 'Merged', check: 'none' })).toBe('Done · Merged');
    expect(line({ result: 'Merged', ask: { who: 'kim', what: 'Look', kind: 'do' }, check: 'none' })).toBe('Your move · Look');
  });

  it('shows the instant the host saved for the check, from the tool\'s answer with its state echo', () => {
    const answer = 'Recorded: you look again at 2026-11-25T20:15 (Asia/Bangkok, 2026-11-25T13:15Z). The task now — Lifecycle: active. Check: 2026-11-25T13:15Z.';
    const saved = turnEndOfTool({ name: 'mcp__cockpit__end_turn', input: { result: 'Sent', ask: { who: 'kim', what: 'Sign', kind: 'do' }, check: { when: '2026-11-25T20:15', why: 'x' } }, status: 'completed', output: answer });
    expect(text(saved!, { ...ctx, now: Date.parse('2026-11-25T10:00:00Z'), zone: 'UTC' })).toBe('Your move · Sign · checks 13:15');
  });
});

describe('the check\'s time in the user\'s time zone (the tests run in UTC)', () => {
  afterEach(() => setTimeZoneForTest(null));
  // Wed 25 Nov 2026 13:00 UTC = 20:00 in Bangkok.
  const AT = Date.parse('2026-11-25T13:00:00Z');
  const own = { result: 'Deploy runs', check: { when: '2026-11-25T20:15', why: 'See if it is up' } };
  const ANSWER = 'Recorded: you look again at 2026-11-25T20:15 (Asia/Bangkok, 2026-11-25T13:15Z). Now write your reply as visible text.';

  it('reads check.when in the user\'s zone, as the host does, and shows it there', () => {
    setTimeZoneForTest('Asia/Bangkok');
    expect(line(own, { ...ctx, now: AT })).toBe('Check scheduled · 20:15');
    // 18:00 UTC is 01:00 on the 26th in Bangkok: a check at 09:00 on the 26th is today there, though tomorrow in UTC.
    const early = { ...own, check: { ...own.check, when: '2026-11-26T09:00' } };
    expect(line(early, { ...ctx, now: Date.parse('2026-11-25T18:00:00Z') })).toBe('Check scheduled · 09:00');
    expect(line(early, { ...ctx, now: Date.parse('2026-11-25T18:00:00Z'), zone: 'UTC' })).toBe('Check scheduled · 26 Nov 09:00');
  });

  it('shows the instant the host saved, from the tool\'s answer, in the user\'s zone: the same time the task panel shows', () => {
    const saved = turnEndOfTool({ name: 'mcp__cockpit__end_turn', input: own, status: 'completed', output: ANSWER });
    expect(saved?.kind === 'end_turn' && saved.savedAt).toBe('2026-11-25T13:15Z');
    // Even when the zone changed since: the saved instant counts, not the words.
    expect(text(saved!, { ...ctx, now: AT, zone: 'Asia/Makassar' })).toBe('Check scheduled · 21:15');
    expect(text(saved!, { ...ctx, now: AT, zone: 'UTC' })).toBe('Check scheduled · 13:15');
    // An answer without the instant (an older host) leaves the call's own time.
    const older = turnEndOfTool({ name: 'end_turn', input: own, output: 'Recorded: you look again at 2026-11-25T20:15.' });
    expect(older?.kind === 'end_turn' ? older.savedAt : 'not a call').toBeNull();
  });
});
