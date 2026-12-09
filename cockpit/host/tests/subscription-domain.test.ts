import { describe, it, expect } from 'vitest'
import {
  accountName, agentsUsing, endpointHost, KINDS, planLabel, isUseValue, nameOf, subscriptionRemovalProblem, usualChoices, useProblem, validApi, validClaudeApi,
  validClaudeToken, validCodexApi,
  validSubscriptionName,
} from '../src/domain/subscription.js'

// What an agent runs on per agent CLI: a shared subscription, its own folder's sign-in, or none.

const TOKEN = `sk-ant-oat01-${'a'.repeat(40)}`

describe('the subscriptions', () => {
  it('takes a setup-token and refuses an API key or anything else, in the user\'s words', () => {
    expect(validClaudeToken(` ${TOKEN}\n`)).toEqual({ token: TOKEN })
    expect(validClaudeToken('')).toEqual({ error: 'Paste the token printed by `claude setup-token`.' })
    expect(validClaudeToken(`sk-ant-api03-${'a'.repeat(40)}`)).toMatchObject({ error: expect.stringContaining('API key') })
    expect(validClaudeToken('hello-world-1234567890123')).toMatchObject({ error: expect.stringContaining('sk-ant-oat') })
  })

  it('takes a Claude Code API: Foundry by resource or URL (key optional), the Anthropic API by its key', () => {
    const key = `sk-ant-api03-${'a'.repeat(40)}`
    expect(validClaudeApi({ service: 'foundry', baseUrl: ' My-Res ', apiKey: ' k1 ', model: ' claude-sonnet ' }))
      .toEqual({ service: 'foundry', baseUrl: 'https://my-res.services.ai.azure.com/anthropic', model: 'claude-sonnet', apiKey: 'k1' })
    expect(validClaudeApi({ service: 'foundry', baseUrl: 'https://my-res.services.ai.azure.com/anthropic/' }))
      .toEqual({ service: 'foundry', baseUrl: 'https://my-res.services.ai.azure.com/anthropic', model: '', apiKey: null })
    expect(validClaudeApi({ service: 'foundry', baseUrl: 'https://my-res.services.ai.azure.com/anthropic/v1/messages' })).toMatchObject({ baseUrl: 'https://my-res.services.ai.azure.com/anthropic' })
    expect(validClaudeApi({ service: 'foundry', baseUrl: '' })).toMatchObject({ error: expect.stringContaining('resource name') })
    expect(validClaudeApi({ service: 'foundry', baseUrl: 'http://x.example.com' })).toMatchObject({ error: expect.stringContaining('https') })
    expect(validClaudeApi({ service: 'anthropic', apiKey: key })).toEqual({ service: 'anthropic', baseUrl: 'https://api.anthropic.com', model: '', apiKey: key })
    expect(validClaudeApi({ service: 'anthropic', apiKey: key, baseUrl: 'https://gw.example.com/' })).toMatchObject({ baseUrl: 'https://gw.example.com' })
    expect(validClaudeApi({ service: 'anthropic' })).toEqual({ error: 'The Anthropic API needs its API key.' })
    expect(validClaudeApi({ service: 'anthropic', apiKey: 'gateway-key-1' })).toMatchObject({ apiKey: 'gateway-key-1' })
    expect(validClaudeApi({ service: 'anthropic', apiKey: TOKEN })).toMatchObject({ error: expect.stringContaining('setup-token') })
    expect(validClaudeApi({ service: 'bedrock', apiKey: key })).toMatchObject({ error: expect.stringContaining('Microsoft Foundry') })
    expect(validClaudeApi({ service: 'foundry', baseUrl: 'res', apiKey: 3 })).toEqual({ error: 'The API key must be text.' })
  })

  it('takes a Codex API: Azure OpenAI by resource, key and deployment, the OpenAI API by its key', () => {
    expect(validCodexApi({ service: 'azure', baseUrl: ' My-Res ', apiKey: ' k1 ', model: ' gpt-5-codex ' }))
      .toEqual({ service: 'azure', baseUrl: 'https://my-res.openai.azure.com/openai/v1', model: 'gpt-5-codex', apiKey: 'k1' })
    expect(validCodexApi({ service: 'azure', baseUrl: 'https://my-res.openai.azure.com/openai/v1/', apiKey: 'k', model: 'd' })).toMatchObject({ baseUrl: 'https://my-res.openai.azure.com/openai/v1' })
    // The portal's Target URI of a deployment: its resource, on the v1 API, and its deployment.
    expect(validCodexApi({ service: 'azure', baseUrl: 'https://ai-x.cognitiveservices.azure.com/openai/deployments/gpt-6.2-astra/chat/completions?api-version=2025-01-01-preview', apiKey: 'k' }))
      .toEqual({ service: 'azure', baseUrl: 'https://ai-x.cognitiveservices.azure.com/openai/v1', model: 'gpt-6.2-astra', apiKey: 'k' })
    expect(validCodexApi({ service: 'azure', baseUrl: 'https://ai-x.openai.azure.com/', apiKey: 'k', model: 'd' })).toMatchObject({ baseUrl: 'https://ai-x.openai.azure.com/openai/v1' })
    expect(validCodexApi({ service: 'azure', baseUrl: 'https://gw.example.com/azure/v1?x=1', apiKey: 'k', model: 'd' })).toMatchObject({ baseUrl: 'https://gw.example.com/azure/v1' })
    expect(validCodexApi({ service: 'azure', baseUrl: 'res', model: 'd' })).toMatchObject({ error: expect.stringContaining('API key') })
    expect(validCodexApi({ service: 'azure', baseUrl: 'res', apiKey: 'k' })).toMatchObject({ error: expect.stringContaining('deployment') })
    expect(validCodexApi({ service: 'azure', apiKey: 'k', model: 'd' })).toMatchObject({ error: expect.stringContaining('resource name') })
    expect(validCodexApi({ service: 'azure', baseUrl: 'res', apiKey: 'k', model: 'a"b' })).toMatchObject({ error: expect.stringContaining('letters') })
    expect(validCodexApi({ service: 'openai', apiKey: 'sk-1' })).toEqual({ service: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', apiKey: 'sk-1' })
    expect(validCodexApi({ service: 'openai' })).toEqual({ error: 'The OpenAI API needs its API key.' })
    expect(validCodexApi({ service: 'foundry', apiKey: 'k' })).toMatchObject({ error: expect.stringContaining('Azure OpenAI') })
  })

  it('takes an API with base URL and model, the key optional', () => {
    expect(validApi({ baseUrl: ' https://api.example.com/v1 ', model: ' qwen3 ', apiKey: ' sk-1 ' })).toEqual({ baseUrl: 'https://api.example.com/v1', model: 'qwen3', apiKey: 'sk-1' })
    expect(validApi({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'm' })).toEqual({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'm', apiKey: null })
    expect(validApi({ baseUrl: '', model: 'm' })).toEqual({ error: 'An API needs its base URL.' })
    expect(validApi({ baseUrl: 'ftp://x', model: 'm' })).toEqual({ error: 'The base URL must be an http(s) URL.' })
    expect(validApi({ baseUrl: 'https://x', model: '' })).toEqual({ error: 'An API needs the model its sessions use.' })
    expect(validApi({ baseUrl: 'https://x', model: 'm', apiKey: 'a b' })).toEqual({ error: 'The API key has no spaces.' })
  })

  it('names a plan and a host as the user knows them', () => {
    expect(planLabel('claude', 'max')).toBe('Claude Max')
    expect(planLabel('claude', 'claude_pro')).toBe('Claude Pro')
    expect(planLabel('claude', null)).toBeNull()
    expect(planLabel('codex', 'go')).toBe('ChatGPT Go')
    expect(planLabel('codex', 'chatgpt_plus')).toBe('ChatGPT Plus')
    expect(planLabel('codex', 'chatgpt')).toBe('ChatGPT')
    expect(endpointHost('https://maas.example.com/compatible-mode/v1')).toBe('maas.example.com')
  })

  it('names a browser sign-in from the account its CLI reports, else by its CLI', () => {
    expect(accountName('claude', { email: 'you@example.com', plan: 'max' })).toEqual({ name: 'Claude Max · you@example.com', label: 'Claude Max', who: 'you@example.com' })
    expect(accountName('claude', { email: 'you@example.com', plan: null })).toEqual({ name: 'you@example.com', label: null, who: 'you@example.com' })
    expect(accountName('claude', { email: null, plan: null })).toEqual({ name: 'Claude Code subscription', label: null, who: null })
    expect(accountName('claude', null)).toEqual({ name: 'Claude Code subscription', label: null, who: null })
    expect(accountName('codex', null).name).toBe('Codex subscription')
  })

  it('takes a name the user gives, trimmed, and refuses an empty, overlong or broken one', () => {
    expect(validSubscriptionName('  Claude Max · a@example.com ')).toEqual({ name: 'Claude Max · a@example.com' })
    expect(validSubscriptionName('')).toEqual({ error: 'Give it a name, such as its plan and email.' })
    expect(validSubscriptionName('   ')).toEqual({ error: 'Give it a name, such as its plan and email.' })
    expect(validSubscriptionName(undefined)).toEqual({ error: 'Give it a name, such as its plan and email.' })
    expect(validSubscriptionName('x'.repeat(81))).toEqual({ error: 'A name has at most 80 characters.' })
    expect(validSubscriptionName('a\u0000b')).toEqual({ error: 'A name is one line of text.' })
  })

  it('suggests a name from the plan and who, and none when neither is known', () => {
    expect(nameOf('Claude Max', 'a@example.com')).toBe('Claude Max · a@example.com')
    expect(nameOf(null, 'a@example.com')).toBe('a@example.com')
    expect(nameOf('qwen3', 'maas.example.com')).toBe('qwen3 · maas.example.com')
    expect(nameOf(null, null)).toBeNull()
  })

  it('lets a record name a subscription for Claude Code and Qwen Code, its own sign-in only where the CLI has one', () => {
    expect(isUseValue('claude', 'sub-abc123')).toBe(true)
    expect(isUseValue('claude', 'own')).toBe(true)
    expect(isUseValue('qwen', 'own')).toBe(false)
    expect(isUseValue('qwen', 'sub-abc123')).toBe(true)
    // Codex is signed in per agent only.
    expect(isUseValue('codex', 'own')).toBe(true)
    expect(isUseValue('codex', 'sub-abc123')).toBe(true)
    expect(isUseValue('claude', null)).toBe(true)
    expect(isUseValue('claude', '../x')).toBe(false)
  })

  it('removes a subscription only when no agent runs on it', () => {
    const agents = [{ use: { claude: 'sub-aaaaaa', codex: 'own', qwen: null } }, { use: null }]
    expect(agentsUsing('sub-aaaaaa', agents)).toHaveLength(1)
    expect(subscriptionRemovalProblem([])).toBeNull()
    expect(subscriptionRemovalProblem(['atlas'])).toBe('atlas runs on it; pick another subscription for that agent in Settings › Agents first.')
    expect(subscriptionRemovalProblem(['atlas', 'Sachi'])).toContain('atlas, Sachi run on it')
  })

  it('gives a new agent the subscriptions most agents use, else its own sign-in, and the usual start', () => {
    const subs = [{ id: 'sub-aaaaaa', cli: 'claude' as const, since: '1' }, { id: 'sub-bbbbbb', cli: 'claude' as const, since: '2' }]
    const agents = [
      { use: { claude: 'sub-bbbbbb', codex: 'own', qwen: null }, start: 'codex' as const },
      { use: { claude: 'sub-bbbbbb', codex: 'own', qwen: null }, start: 'codex' as const },
      { use: { claude: 'sub-aaaaaa', codex: 'own', qwen: null }, start: 'claude' as const },
    ]
    expect(usualChoices(subs, agents)).toEqual({ use: { claude: 'sub-bbbbbb', codex: 'own', qwen: null }, start: 'codex' })
    expect(usualChoices([], [])).toEqual({ use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude' })
  })

  it('names per agent CLI the kinds it runs on: one table for the shared kinds and the own sign-in', () => {
    expect(KINDS).toEqual({ claude: ['token', 'api', 'own'], codex: ['api', 'own'], qwen: ['api'] })
    expect(isUseValue('codex', 'sub-aaaaaa')).toBe(true)
    expect(isUseValue('codex', 'own')).toBe(true)
    expect(isUseValue('qwen', 'own')).toBe(false)
    expect(isUseValue('qwen', 'sub-aaaaaa')).toBe(true)
  })

  it('counts what any users run on, with or without a start of their own', () => {
    const subs = [{ id: 'sub-aaaaaa', cli: 'claude' as const, since: '1' }]
    const users = [{ use: { claude: 'sub-aaaaaa', codex: null, qwen: null } }, { use: null }]
    expect(usualChoices(subs, users)).toEqual({ use: { claude: 'sub-aaaaaa', codex: 'own', qwen: null }, start: 'claude' })
  })

  it('counts the agents on their own sign-in too: an unused subscription does not beat what most agents use', () => {
    const subs = [{ id: 'sub-aaaaaa', cli: 'claude' as const, since: '1' }]
    const own = { use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude' as const }
    expect(usualChoices(subs, [own, own]).use.claude).toBe('own')
    // On a tie the subscription: it runs without a sign-in of its own.
    expect(usualChoices(subs, []).use.claude).toBe('sub-aaaaaa')
    expect(usualChoices(subs, [own, { ...own, use: { ...own.use, claude: 'sub-aaaaaa' } }]).use.claude).toBe('sub-aaaaaa')
  })

  it('says why a CLI can\'t start for what the record names', () => {
    const use = { claude: 'sub-gone00', codex: 'own', qwen: null }
    expect(useProblem('claude', 'Claude Code', use, () => false)).toBe('its Claude Code subscription is gone; pick another one in Settings › Agents')
    expect(useProblem('claude', 'Claude Code', use, () => true)).toBeNull()
    expect(useProblem('codex', 'Codex', use, () => false)).toBeNull()
    expect(useProblem('qwen', 'Qwen Code', use, () => true)).toBe('it has no Qwen Code API; pick one in Settings › Agents')
  })
})

describe('Claude in Chrome by what a space runs on', () => {
  it('works on a browser sign-in (or the folder\'s own) only, never on a setup-token or an API', async () => {
    const { chromeWorksOn } = await import('../src/domain/subscription.js')
    expect(chromeWorksOn('signin')).toBe(true)
    expect(chromeWorksOn('own')).toBe(true)
    expect(chromeWorksOn('token')).toBe(false)
    expect(chromeWorksOn('api')).toBe(false)
  })
})
