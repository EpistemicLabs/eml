import { describe, it, expect } from 'vitest'
import { restoreHomeOf } from '../src/skill-restore-host.js'
import type { CockpitConfig } from '../src/config.js'

// What the restore reads of a home (skill-restore-host.ts): the spaces with the subscriptions they run on, and each
// agent with its spaces and the skill list of its agent.json, read tolerantly.

const config = {
  token: 'main-token',
  agent: 'atlas',
  mainUse: { claude: 'sub-aaaaaa', codex: 'sub-bbbbbb', qwen: null },
  spaces: [
    { token: 'work-token', name: 'Work', agent: 'atlas', use: { claude: 'sub-aaaaaa', codex: null, qwen: null } },
    { token: 'life-token', name: 'Life', agent: 'sachi', use: { claude: 'sub-cccccc', codex: null, qwen: null } },
    { token: 'gone-token', name: 'Gone', agent: 'sachi' },
  ],
} as unknown as CockpitConfig

const ids: Record<string, string> = { 'main-token': 'main', 'work-token': 'work', 'life-token': 'life' }

describe('the home as the restore reads it', () => {
  it('names the spaces on each subscription and each agent\'s spaces and skills', () => {
    const raw: Record<string, unknown> = { atlas: { skills: 'all' }, sachi: { skills: ['invoice', 7] }, ebisu: { skills: 'some' }, hercules: null }
    const home = restoreHomeOf(config, ['atlas', 'ebisu', 'hercules', 'sachi'], (token) => ids[token] ?? null, (agent) => raw[agent])
    expect(home.spaces).toEqual({ all: ['main', 'work', 'life'], bySubscription: { 'sub-aaaaaa': ['main', 'work'], 'sub-bbbbbb': ['main'], 'sub-cccccc': ['life'] } })
    expect(home.agents).toEqual([
      { id: 'atlas', skills: 'all', spaces: ['main', 'work'] },
      { id: 'ebisu', skills: 'all', spaces: [] },
      { id: 'hercules', skills: 'all', spaces: [] },
      { id: 'sachi', skills: ['invoice'], spaces: ['life'] },
    ])
  })
})
