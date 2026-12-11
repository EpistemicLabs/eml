// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { getInboxSeen, keepInboxSeen, markInboxSeen, resetInboxSeen } from './useInboxSeenStore';

beforeEach(() => { localStorage.clear(); resetInboxSeen(); });

describe('the Inbox items seen', () => {
  it('remembers what was open in this browser, and forgets what left the Inbox', () => {
    markInboxSeen(['main/w1@a', 'main/w2@b']);
    expect([...getInboxSeen()]).toEqual(['main/w1@a', 'main/w2@b']);
    expect(JSON.parse(localStorage.getItem('cockpit-inbox-seen')!)).toEqual(['main/w1@a', 'main/w2@b']);
    keepInboxSeen(new Set(['main/w2@b', 'main/w3@c']));
    expect([...getInboxSeen()]).toEqual(['main/w2@b']);
  });
});
