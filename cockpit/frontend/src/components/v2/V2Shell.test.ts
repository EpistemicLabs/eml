/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// V2Shell lays out what AppContent computes. Guards against drift: the one branch point in
// AppContent, and every overlay, banner and dialog of AppContent's layout also in V2Shell.

const SRC = join(import.meta.dirname, '..', '..');
const APP = readFileSync(join(SRC, 'components/app/AppContent.tsx'), 'utf8');
const SHELL = readFileSync(join(SRC, 'components/v2/V2Shell.tsx'), 'utf8');

/** The components a layout renders: every <Capitalised tag in the code after `from`. */
function tags(code: string): Set<string> {
  return new Set([...code.matchAll(/<([A-Z]\w*)[\s/>]/g)].map((m) => m[1]));
}

describe('the switch\'s branch point in AppContent', () => {
  it('shows V2Shell only with the switch on and never on a phone', () => {
    const branches = [...APP.matchAll(/if \(newInterface && !compact\) \{/g)];
    expect(branches).toHaveLength(1);
    expect(APP.match(/<V2Shell\b/g)).toHaveLength(1);
  });
});

describe('V2Shell against AppContent\'s layout', () => {
  // What the new interface replaces or leaves out on purpose.
  const REPLACED: Record<string, string> = {
    Sidebar: 'V2Sidebar',
    CompactNavBar: 'a phone keeps the old UI',
    TasksCard: 'the tasks card is not in the new UI (decision tasks-card-out-of-ui)',
    BrainDashboard: 'inside V2BrainPage',
    TaskBoard: 'inside V2TasksPage',
    PaletteOpsProvider: 'wraps AppContentInner, around both shells',
    AppContentInner: 'AppContent itself',
    V2Shell: 'the branch',
  };

  it('renders every overlay, banner and dialog AppContent renders', () => {
    const shell = tags(SHELL);
    const missing = [...tags(APP)].filter((tag) => !(tag in REPLACED) && !shell.has(tag));
    expect(missing).toEqual([]);
  });

  it('keeps the banners in AppContent\'s order', () => {
    const order = (code: string) => ['UpdateBanner', 'AgentUpgradeBanner', 'TeamBanner', 'BrainHygieneBanner', 'LinkFoldersBanner']
      .map((name) => code.indexOf(`<${name}`));
    const inShell = order(SHELL);
    expect(inShell.every((at) => at >= 0)).toBe(true);
    expect([...inShell].sort((a, b) => a - b)).toEqual(inShell);
  });
});
