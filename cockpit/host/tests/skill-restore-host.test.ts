import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { restoreHomeOf } from '../src/skill-restore-host.js'
import type { CockpitConfig } from '../src/config.js'

// What the restore reads of a home (skill-restore-host.ts): the spaces with the subscriptions they run on, and each
// agent with its spaces and the skill list of its agent.json, read tolerantly; and that it runs at boot only once the
// runtime migration is done or not needed, without problems.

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

describe('the restore at boot', () => {
  it('runs only after a runtime migration that was applied or not needed, without problems', async () => {
    const home = process.env.EML_COCKPIT_HOME as string
    const { restoreSkillsAtBoot } = await import('../src/skill-restore-host.js')
    const { SkillStore } = await import('../src/infrastructure/plugins/skill-store.js')
    writeFileSync(join(home, 'config'), JSON.stringify({ token: 'main-token' }))
    mkdirSync(join(home, 'agents', 'atlas', 'claude-config', 'skills', 'deploy'), { recursive: true })
    writeFileSync(join(home, 'agents', 'atlas', 'claude-config', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\n---\n')
    const store = new SkillStore(join(home, 'plugins', 'skills.json'))
    const log: string[] = []
    for (const migration of [null, { state: 'failed' as const, problems: [] }, { state: 'held' as const, problems: [] }, { state: 'applied' as const, problems: ['a step failed'] }]) {
      await restoreSkillsAtBoot((line) => log.push(line), migration, store)
    }
    expect(existsSync(store.file)).toBe(false)
    expect(existsSync(join(home, 'library', 'skills', 'deploy'))).toBe(false)
    expect(log).toEqual([])
    await restoreSkillsAtBoot((line) => log.push(line), { state: 'applied', problems: [] }, store)
    expect((await store.read()).done).toContain('restore:0.28')
    expect(existsSync(join(home, 'library', 'skills', 'deploy', 'SKILL.md'))).toBe(true)
  })
})
