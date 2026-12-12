import { describe, expect, it } from 'vitest';

import { extraWords, limitWords, usageBanners, type SubscriptionUsage } from './plan-usage';
import type { SpaceUse, Subscription } from './subscriptions';

// The plan limits of the browser sign-ins (host GET /api/subscriptions/usage) as the page words them: the extra usage,
// a long window in a sentence, and which subscriptions the cockpit-wide banner speaks of.

const NOW = Date.parse('2026-12-12T08:00:00Z');

describe('a long window in a sentence', () => {
  it('is its limit by its length, with the model a per-model one counts', () => {
    expect(limitWords('Week')).toBe('weekly limit');
    expect(limitWords('Month')).toBe('monthly limit');
    expect(limitWords('Week · Opus')).toBe('weekly Opus limit');
  });
});

describe('the extra usage', () => {
  it('is what was spent of the month\'s limit, in its currency', () => {
    expect(extraWords({ used: 0, limit: 14000, currency: 'EUR', decimals: 2 })).toBe('Extra usage · €0.00 of €140.00 this month');
    expect(extraWords({ used: 1234, limit: 5000, currency: 'USD', decimals: 2 })).toBe('Extra usage · $12.34 of $50.00 this month');
    expect(extraWords({ used: 500, limit: 2000, currency: 'JPY', decimals: 0 })).toBe('Extra usage · ¥500 of ¥2,000 this month');
  });
});

const sub = (id: string, name: string, cli: 'claude' | 'codex' = 'claude'): Subscription =>
  ({ id, cli, kind: 'signin', name, label: null, who: null, removable: true, removalProblem: null });
const NONE: SpaceUse = { claude: null, codex: null, qwen: null };
const space = (name: string, use: Partial<SpaceUse>) => ({ id: `${name}-id`, name, main: false, use: { ...NONE, ...use } });
const window = (over: Partial<SubscriptionUsage['windows'][number]>) => ({ key: 'seven_day', label: 'Week', usedPercent: 82, resetsAt: Date.parse('2026-12-16T19:00:00Z'), long: true, level: 'near' as const, ...over });
const usage = (subscriptionId: string, windows: SubscriptionUsage['windows']): SubscriptionUsage => ({ subscriptionId, state: 'known', asOf: NOW, windows });

describe('the usage banners', () => {
  const SUBS = [sub('sub-a', 'Work Max'), sub('sub-b', 'Spare Pro'), sub('sub-c', 'ChatGPT Go', 'codex')];
  const SPACES = [space('Main', { claude: 'sub-a', codex: 'sub-c' }), space('Research', { claude: 'sub-a' })];

  it('speak of the fullest long window near or at its limit, for a subscription a space runs on', () => {
    const banners = usageBanners([
      usage('sub-a', [window({ key: 'five_hour', label: '5 hours', usedPercent: 100, long: false, level: 'reached' }), window({})]),
      // No space runs on it: no banner.
      usage('sub-b', [window({ usedPercent: 100, level: 'reached' })]),
      usage('sub-c', [window({ key: 'primary', label: 'Month', usedPercent: 100, level: 'reached' })]),
    ], SUBS, SPACES);
    expect(banners.map((b) => [b.subscriptionId, b.level, b.window.key, b.spaces])).toEqual([
      ['sub-a', 'near', 'seven_day', ['Main', 'Research']],
      ['sub-c', 'reached', 'primary', ['Main']],
    ]);
  });

  it('say nothing below 80 % or for the 5-hour window alone', () => {
    expect(usageBanners([usage('sub-a', [window({ usedPercent: 79, level: 'ok' }), window({ key: 'five_hour', label: '5 hours', long: false, usedPercent: 99, level: 'near' })])], SUBS, SPACES)).toEqual([]);
  });

  it('name what they say in their dismissal: a new level or a new reset shows again', () => {
    const near = usageBanners([usage('sub-a', [window({})])], SUBS, SPACES)[0];
    const reached = usageBanners([usage('sub-a', [window({ usedPercent: 100, level: 'reached' })])], SUBS, SPACES)[0];
    const nextWeek = usageBanners([usage('sub-a', [window({ resetsAt: Date.parse('2026-12-23T19:00:00Z') })])], SUBS, SPACES)[0];
    expect(near.dismissKey).toBe(`usage:sub-a:seven_day:near:${Date.parse('2026-12-16T19:00:00Z')}`);
    expect(new Set([near.dismissKey, reached.dismissKey, nextWeek.dismissKey]).size).toBe(3);
  });
});
