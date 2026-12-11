// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { MOD, SHORTCUTS } from './shortcuts';

describe('the shortcut list', () => {
  it("lists the chat's keys, among them the jump to an agent's open questions", () => {
    const chat = SHORTCUTS.filter((s) => s.group === 'Chat');
    expect(chat.map((s) => s.keys.join(' '))).toEqual(expect.arrayContaining([`${MOD} ↑`, 'Esc', 'Y N C D I', '↑', 'Shift Tab']));
  });

  it("lists the keys inside an agent's message: moving between its paragraphs, Comment and Explain", () => {
    const chat = SHORTCUTS.filter((s) => s.group === 'Chat').map((s) => s.keys.join(' '));
    expect(chat).toEqual(expect.arrayContaining(['↑ ↓', 'C', 'E']));
  });

  it("names the number keys that pick one of an agent's answer options", () => {
    expect(SHORTCUTS.find((s) => s.keys.join(' ') === '1–4')).toMatchObject({ group: 'Chat', label: "Pick one of the agent's answer options on the question in focus" });
  });

  it('names each shortcut once, since the sheet tells them apart by their label', () => {
    const labels = SHORTCUTS.map((s) => s.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
