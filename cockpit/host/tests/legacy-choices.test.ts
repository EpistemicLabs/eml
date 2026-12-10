import { describe, it, expect, beforeEach } from 'vitest'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENTS_DIR, AGENTS_FILE, CLAUDE_LOGIN_FILE, QWEN_API_KEY_FILE, SUBSCRIPTIONS_FILE, loginById } from '../src/paths.js'
import { carryOverChoices, cockpitWideChoices, settleAgentChoices, settleAtBoot } from '../src/infrastructure/legacy-choices.js'
import { fileSubscriptionStore } from '../src/infrastructure/subscription-store.js'
import { readAgentRuntime } from '../src/infrastructure/agent-records.js'

// The move from the cockpit-wide settings and the logins to per-agent choices and subscriptions: the start and the
// permission mode of before become each agent's, the home login's setup-token a Claude Code subscription, a login's
// Qwen Code endpoint an API; each is carried over once.

const TOKEN = `sk-ant-oat01-${'d'.repeat(40)}`
const store = () => fileSubscriptionStore(SUBSCRIPTIONS_FILE)
const record = (id: string, extra: Record<string, unknown> = {}) => ({
  version: 2, agentId: id, login: 'home', skills: 'all', chrome: true, tempDir: join(AGENTS_DIR, id, 'tmp'),
  harnesses: { claude: { configDir: join(AGENTS_DIR, id, 'claude-config') } }, ...extra,
})
const writeRecord = (id: string, raw: unknown) => {
  mkdirSync(join(AGENTS_DIR, id), { recursive: true })
  writeFileSync(join(AGENTS_DIR, id, 'agent.json'), JSON.stringify(raw))
}

beforeEach(() => {
  for (const file of [AGENTS_FILE, CLAUDE_LOGIN_FILE, QWEN_API_KEY_FILE, SUBSCRIPTIONS_FILE]) rmSync(file, { force: true })
  rmSync(AGENTS_DIR, { recursive: true, force: true })
})

describe('carrying the settings of before over', () => {
  it('on a home that set nothing: Claude Code, asking, no subscription', () => {
    expect(carryOverChoices(store(), [loginById('home')])).toEqual({ start: 'claude', ask: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' }, claudeByLogin: {}, qwenByLogin: {} })
    expect(store().list()).toEqual([])
  })

  it('makes the setup-token in token mode a subscription and a login\'s endpoint an API, once', () => {
    writeFileSync(AGENTS_FILE, JSON.stringify({ defaultProvider: 'qwen', permissionMode: 'bypassPermissions', loginMode: 'token', qwenBaseUrl: 'https://maas.example.com/v1', qwenModel: 'qwen3' }))
    writeFileSync(CLAUDE_LOGIN_FILE, TOKEN)
    writeFileSync(QWEN_API_KEY_FILE, 'sk-q')
    const first = carryOverChoices(store(), [loginById('home')])
    // Claude Code alone acted without asking; Codex and Qwen Code asked: the agent asks.
    expect(first).toMatchObject({ start: 'qwen', ask: true })
    const claude = store().get(first.claudeByLogin.home)
    const api = store().get(first.qwenByLogin.home)
    expect(claude).toMatchObject({ cli: 'claude', kind: 'token', fromLogin: 'home' })
    expect(api).toMatchObject({ cli: 'qwen', kind: 'api', label: 'qwen3', who: 'maas.example.com', endpoint: { baseUrl: 'https://maas.example.com/v1', model: 'qwen3' }, fromLogin: 'home' })
    expect(store().secretOf(first.claudeByLogin.home)).toEqual({ token: TOKEN })
    expect(store().secretOf(first.qwenByLogin.home)).toEqual({ apiKey: 'sk-q' })
    expect(carryOverChoices(store(), [loginById('home')])).toEqual(first)
    expect(store().list()).toHaveLength(2)
  })
})

describe('carrying a subscription over once', () => {
  it('writes nothing for a look, and never makes one again that the user removed', () => {
    writeFileSync(AGENTS_FILE, JSON.stringify({ loginMode: 'token', qwenBaseUrl: 'https://h/v1', qwenModel: 'm' }))
    writeFileSync(CLAUDE_LOGIN_FILE, TOKEN)
    const look = carryOverChoices(store(), [loginById('home')], { write: false })
    // A look plans the same carry-over, in memory: the agents on the home are on a subscription it would make.
    expect(look.claudeByLogin.home).toMatch(/^sub-[a-z0-9]{6,32}$/)
    expect(look.qwenByLogin.home).toMatch(/^sub-[a-z0-9]{6,32}$/)
    expect(store().list()).toEqual([])
    const done = carryOverChoices(store(), [loginById('home')])
    expect(store().list()).toHaveLength(2)
    store().remove(done.claudeByLogin.home)
    const again = carryOverChoices(store(), [loginById('home')])
    expect(again.claudeByLogin).toEqual({})
    expect(again.qwenByLogin).toEqual(done.qwenByLogin)
    expect(store().list()).toHaveLength(1)
  })
})

describe('carrying "ask" over', () => {
  it('stops asking only when every agent CLI acted without asking before', () => {
    const ask = (settings: Record<string, unknown>) => {
      writeFileSync(AGENTS_FILE, JSON.stringify(settings))
      return carryOverChoices(store(), [loginById('home')]).ask
    }
    expect(ask({ permissionMode: 'bypassPermissions' })).toBe(true)
    expect(ask({ permissionMode: 'bypassPermissions', codexPermissionMode: 'off' })).toBe(true)
    expect(ask({ permissionMode: 'bypassPermissions', codexPermissionMode: 'ask', qwenPermissionMode: 'off' })).toBe(true)
    expect(ask({ permissionMode: 'bypassPermissions', codexPermissionMode: 'off', qwenPermissionMode: 'off' })).toBe(false)
    expect(ask({ permissionMode: 'auto', codexPermissionMode: 'off', qwenPermissionMode: 'off' })).toBe(true)
  })
})

describe('the cockpit-wide choices an agent without a runtime of its own runs on', () => {
  it('reads and writes the start and "ask" for every agent CLI at once', () => {
    writeFileSync(AGENTS_FILE, JSON.stringify({ codexPermissionMode: 'ask' }))
    expect(cockpitWideChoices.read()).toEqual({ start: 'claude', ask: true })
    cockpitWideChoices.write({ start: 'codex', ask: false })
    expect(cockpitWideChoices.read()).toEqual({ start: 'codex', ask: false })
    expect(JSON.parse(readFileSync(AGENTS_FILE, 'utf8'))).toMatchObject({ defaultProvider: 'codex', permissionMode: 'bypassPermissions', codexPermissionMode: 'off', qwenPermissionMode: 'off' })
    cockpitWideChoices.write({ ask: true })
    expect(JSON.parse(readFileSync(AGENTS_FILE, 'utf8'))).toMatchObject({ permissionMode: 'auto', codexPermissionMode: 'auto', qwenPermissionMode: 'auto' })
  })

  it('says it asks only when every agent CLI asks, as its sessions do', () => {
    writeFileSync(AGENTS_FILE, JSON.stringify({ permissionMode: 'bypassPermissions', codexPermissionMode: 'auto', qwenPermissionMode: 'auto' }))
    expect(cockpitWideChoices.read().ask).toBe(false)
    writeFileSync(AGENTS_FILE, JSON.stringify({ permissionMode: 'auto', codexPermissionMode: 'off' }))
    expect(cockpitWideChoices.read().ask).toBe(false)
    writeFileSync(AGENTS_FILE, JSON.stringify({ permissionMode: 'auto', codexPermissionMode: 'ask' }))
    expect(cockpitWideChoices.read().ask).toBe(true)
  })
})

describe('settling the records made before their choices', () => {
  it('writes what each runs on into a v2 record without it, and leaves the others', () => {
    writeFileSync(AGENTS_FILE, JSON.stringify({ permissionMode: 'bypassPermissions', codexPermissionMode: 'off', qwenPermissionMode: 'off', qwenBaseUrl: 'https://h/v1', qwenModel: 'm', codexSandboxNetwork: true, codexReasoningEffort: 'high' }))
    writeRecord('ada', record('ada'))
    writeRecord('bo', record('bo', { use: { claude: null, codex: 'own', qwen: null }, start: 'codex', ask: true }))
    writeRecord('cy', { agentId: 'cy', mcpServers: [], skills: [], tempDir: '/t', harnesses: {} })
    let carried = 0
    const settled = settleAgentChoices(['ada', 'bo', 'cy', 'ghost'], () => { carried += 1; return carryOverChoices(store(), [loginById('home')]) })
    expect(settled).toEqual(['ada', 'bo'])
    expect(carried).toBe(1)
    const api = store().list()[0]
    expect(readAgentRuntime('ada')).toMatchObject({ use: { claude: 'own', codex: 'own', qwen: api.id }, start: 'claude', ask: false, codex: { sandboxNetwork: true, reasoningEffort: 'high' } })
    expect(JSON.parse(readFileSync(join(AGENTS_DIR, 'ada', 'agent.json'), 'utf8'))).toHaveProperty('use')
    // One that names its choices but not its Codex settings gets the cockpit-wide ones of before, nothing else.
    expect(readAgentRuntime('bo')).toMatchObject({ use: { claude: null }, start: 'codex', codex: { sandboxNetwork: true, reasoningEffort: 'high' } })
    // Nothing left to settle: nothing is carried over again, so a subscription removed later stays removed.
    expect(settleAgentChoices(['ada', 'bo'], () => { carried += 1; return carryOverChoices(store(), []) })).toEqual([])
    expect(carried).toBe(1)
  })

  it('keeps an agent that had its own folders on its own Claude Code sign-in, even when the home ran on a setup-token', () => {
    writeFileSync(AGENTS_FILE, JSON.stringify({ loginMode: 'token' }))
    writeFileSync(CLAUDE_LOGIN_FILE, TOKEN)
    writeRecord('ada', record('ada'))
    expect(settleAgentChoices(['ada'], () => carryOverChoices(store(), [loginById('home')]))).toEqual(['ada'])
    expect(readAgentRuntime('ada')).toMatchObject({ use: { claude: 'own' } })
  })

  it('lets the boot go on when the subscriptions file can\'t be read, saying so', () => {
    writeFileSync(AGENTS_FILE, JSON.stringify({ loginMode: 'token' }))
    writeFileSync(CLAUDE_LOGIN_FILE, TOKEN)
    writeFileSync(SUBSCRIPTIONS_FILE, '{')
    writeRecord('ada', record('ada'))
    const lines: string[] = []
    expect(settleAtBoot(['ada'], () => carryOverChoices(store(), [loginById('home')]), (line) => lines.push(line))).toEqual([])
    expect(lines.join('\n')).toMatch(/subscriptions\.json can't be read/)
    expect(readFileSync(SUBSCRIPTIONS_FILE, 'utf8')).toBe('{')
  })
})
