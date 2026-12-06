// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { MOD, SHORTCUTS } from './shortcuts';

describe('the shortcut list', () => {
  it("lists the chat's keys, among them the jump to an agent's open questions", () => {
    const chat = SHORTCUTS.filter((s) => s.group === 'Chat');
    expect(chat.map((s) => s.keys.join(' '))).toEqual(expect.arrayContaining([`${MOD} ↑`, 'Esc', 'Y N C D', '↑', 'Shift Tab']));
  });

  it('names each shortcut once, since the sheet tells them apart by their label', () => {
    const labels = SHORTCUTS.map((s) => s.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
