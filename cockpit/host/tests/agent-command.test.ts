import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// `eml-cockpit agent create` through the agents' use case (application/agents.ts): a new agent with its own
// runtime and brain, the space it names moved to it, its --mcp servers plugins of that space; through the running
// cockpit when one answers, without stopping it.

const home = mkdtempSync(join(tmpdir(), 'cockpit-agent-command-test-'))
process.env.EML_COCKPIT_HOME = home
process.env.COCKPIT_PORT = '1'
const require = createRequire(import.meta.url)
const core = require('@engramprotocol/core')

afterAll(() => rmSync(home, { recursive: true, force: true }))

describe('agent create', () => {
  let run: typeof import('../src/agent-command.js')['runAgentCommand']
  let read: typeof import('../src/config.js')['readCockpitConfig']
  const said = (fn: () => Promise<unknown>) => async () => {
    let text = ''
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { text += String(chunk); return true })
    try { await fn() } finally { out.mockRestore() }
    return text
  }

  beforeAll(async () => {
    const { provisionBrain, provisionSpace } = await import('../src/provision.js')
    ;({ runAgentCommand: run } = await import('../src/agent-command.js'))
    ;({ readCockpitConfig: read } = await import('../src/config.js'))
    await provisionBrain({ userId: 'alex', userName: 'Alex Doe', agentId: 'juno', agentName: 'Juno' }, core)
    await provisionSpace('Life', { id: 'juno', name: 'Juno' }, { handle: 'alex', name: 'Alex Doe' }, core)
    await provisionSpace('Work', { id: 'juno', name: 'Juno' }, { handle: 'alex', name: 'Alex Doe' }, core)
  })

  it('makes a new agent with its own runtime, its brain and the space, with no cockpit running', async () => {
    const text = await said(() => run(['agent', 'create', 'Kira', '--space', 'Life'], core))()
    // Its spaces run on their subscriptions' folders: no CLI folder of its own is made or announced.
    expect(text).toContain('agent kira: created\n')
    expect(text).not.toContain('own folders')
    expect(text).toContain('space Life: was bound to juno, now runs as kira')
    const config = await read()
    expect(config?.agents?.map((a) => [a.id, a.runtime])).toEqual([['juno', true], ['kira', true]])
    expect(config?.spaces?.map((s) => [s.name, s.agent])).toEqual([['Life', 'kira'], ['Work', 'juno']])
    const kira = join(home, 'agents', 'kira')
    expect(JSON.parse(readFileSync(join(kira, 'agent.json'), 'utf8'))).toEqual({
      version: 2, use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude', ask: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' }, agentId: 'kira', login: 'home', skills: 'all', chrome: true, tempDir: join(kira, 'tmp'),
      harnesses: { claude: { configDir: join(kira, 'claude-config') }, codex: { configDir: join(kira, 'codex-config') }, qwen: { configDir: join(kira, 'qwen-config') } },
    })
    expect(existsSync(join(kira, 'tmp'))).toBe(true)
    for (const folder of ['claude-config', 'codex-config', 'qwen-config']) expect(existsSync(join(kira, folder))).toBe(false)
  })

  it('makes its --mcp servers plugins of the space, never part of the record', async () => {
    const from = join(home, 'servers.json')
    writeFileSync(from, JSON.stringify({ mcpServers: { alpha: { command: 'alpha-mcp', env: { KEY: 'value' } }, beta: { command: 'beta-mcp' } } }))
    const text = await said(() => run(['agent', 'create', 'Nova', '--space', 'Work', '--mcp', 'alpha', '--mcp-from', from], core))()
    expect(text).toContain('space Work: 1 MCP server became a plugin switched on here: alpha')
    const nova = join(home, 'agents', 'nova')
    expect(JSON.parse(readFileSync(join(nova, 'agent.json'), 'utf8'))).not.toHaveProperty('mcpServers')
    expect(existsSync(join(nova, 'mcp-servers.json'))).toBe(false)
    const spaces = JSON.parse(readFileSync(join(home, 'plugins', 'spaces.json'), 'utf8')) as { spaces: Record<string, { plugins?: Record<string, unknown> }> }
    const work = (await read())?.spaces?.find((s) => s.name === 'Work')
    expect(work?.agent).toBe('nova')
    const on = Object.entries(spaces.spaces).filter(([, state]) => state.plugins && 'alpha' in state.plugins).map(([id]) => id)
    expect(on).toHaveLength(1)
    const custom = readFileSync(join(home, 'plugins', 'custom.json'), 'utf8')
    expect(custom).toContain('alpha-mcp')
    expect(custom).not.toContain('beta-mcp')
    expect(custom).not.toContain('value')
  })

  it('refuses a name the home has, --mcp without a space, and leaves the config alone', async () => {
    const before = JSON.stringify(await read())
    await expect(run(['agent', 'create', 'Juno'], core)).rejects.toThrow(/already an agent or a person named "juno"/)
    await expect(run(['agent', 'create', 'Zed', '--mcp', 'alpha', '--mcp-from', join(home, 'servers.json')], core)).rejects.toThrow(/--mcp needs --space/)
    await expect(run(['agent', 'create', 'Zed', '--login', 'gone'], core)).rejects.toThrow(/Choose subscriptions in Settings › Subscriptions & APIs/)
    expect(JSON.stringify(await read())).toBe(before)
    expect(existsSync(join(home, 'agents', 'zed'))).toBe(false)
  })

  it('takes a folder that holds only the temp folder a session made for the agent, and keeps that folder', async () => {
    const orla = join(home, 'agents', 'orla')
    mkdirSync(join(orla, 'tmp'), { recursive: true, mode: 0o755 })
    writeFileSync(join(orla, 'tmp', 'scratch.txt'), 'a session\'s temp file')
    const text = await said(() => run(['agent', 'create', 'Orla'], core))()
    expect(text).toContain('agent orla: created\n')
    expect(readFileSync(join(orla, 'tmp', 'scratch.txt'), 'utf8')).toBe('a session\'s temp file')
    if (process.platform !== 'win32') expect(statSync(join(orla, 'tmp')).mode & 0o777).toBe(0o700)
  })

  it('refuses a folder that holds anything beside that temp folder', async () => {
    const pia = join(home, 'agents', 'pia')
    mkdirSync(join(pia, 'tmp'), { recursive: true })
    writeFileSync(join(pia, 'notes.txt'), 'something of the user\'s')
    await expect(run(['agent', 'create', 'Pia'], core)).rejects.toThrow(/already an agent or a person named "pia"/)
    expect(readFileSync(join(pia, 'notes.txt'), 'utf8')).toBe('something of the user\'s')
  })

  it('creates through the running cockpit instead of stopping it: the agent opens live, the space moves there', async () => {
    const seen: Array<{ method: string; url: string; origin?: string; body: unknown }> = []
    const server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => { raw += c })
      req.on('end', () => {
        seen.push({ method: req.method ?? '', url: req.url ?? '', origin: req.headers.origin, body: raw ? JSON.parse(raw) : null })
        const reply = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
        if (req.url === '/api/spaces' && req.method === 'GET') reply(200, { spaces: [{ id: 'brain-main', name: 'Main' }, { id: 'brain-life', name: 'Life' }] })
        else if (req.url === '/api/agents' && req.method === 'POST') reply(201, { agent: { id: 'luna', name: 'Luna' } })
        else if (req.url === '/api/spaces/brain-life' && req.method === 'PATCH') reply(200, { space: { id: 'brain-life', agent: 'luna' } })
        else reply(404, { error: { code: 'NOT_FOUND', message: 'no' } })
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const before = process.env.COCKPIT_PORT
    process.env.COCKPIT_PORT = String(port)
    try {
      const text = await said(() => run(['agent', 'create', 'Luna', '--space', 'Life'], core))()
      expect(text).toContain('agent luna: created in the running cockpit\n')
      expect(text).toContain('space Life: now runs as luna')
    } finally {
      process.env.COCKPIT_PORT = before
      await new Promise((resolve) => server.close(resolve))
    }
    expect(seen.map((r) => [r.method, r.url, r.body])).toEqual([
      ['GET', '/api/spaces', null],
      ['POST', '/api/agents', { name: 'Luna' }],
      ['PATCH', '/api/spaces/brain-life', { agent: 'luna' }],
    ])
    expect(seen.every((r) => r.origin === `http://127.0.0.1:${port}`)).toBe(true)
    // The cockpit made the agent: nothing of it was written here.
    expect(existsSync(join(home, 'agents', 'luna'))).toBe(false)
  })

  it('status names the spaces that bind the agent', async () => {
    const text = await said(() => run(['agent', 'status', 'juno']))()
    expect(text).toContain('  spaces: Main\n')
    expect(text).not.toContain('  brain:')
  })

  it('status of a v2 record: the subscriptions its spaces run on and each one\'s sign-in, never its own old folder\'s login', async () => {
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { writeAgentRuntime } = await import('../src/infrastructure/agent-records.js')
    const { subscriptionStore } = await import('../src/infrastructure/subscription-store.js')
    const { writeCockpitConfig } = await import('../src/config.js')
    const work = subscriptionStore.add({ cli: 'claude', kind: 'signin', name: 'Work', label: null, who: null }, {})
    const gpt = subscriptionStore.add({ cli: 'codex', kind: 'signin', name: 'ChatGPT', label: null, who: null }, {})
    const workDir = join(home, 'subscriptions', work.id, 'claude-config')
    mkdirSync(workDir, { recursive: true })
    writeFileSync(join(workDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'SECRET-A', refreshToken: 'SECRET-R', expiresAt: 1_800_000_000_000 } }))
    // A record from 0.26/0.27 still names a login in its file; the status does not read it.
    writeAgentRuntime({ ...newAgentRecord({ agentId: 'nova', folder: join(home, 'agents', 'nova'), skills: 'all' }), login: 'work' })
    const config = await read()
    await writeCockpitConfig({ ...config!, spaces: [...(config?.spaces ?? []), { token: 'token-nova', name: 'Nova space', agent: 'nova', use: { claude: work.id, codex: gpt.id, qwen: null } }] })
    const text = await said(() => run(['agent', 'status', 'nova']))()
    expect(text).toContain('  space Nova space:\n    Claude Code: Work, signed in (stored')
    expect(text).toContain('    Codex: ChatGPT, not signed in: sign in in Settings › Subscriptions & APIs\n')
    expect(text).toContain('    Qwen Code: none\n')
    expect(text).toContain('  MCP: the plugins on in each of its spaces\n')
    expect(text).toContain('  skill list (stored, not enforced): all\n')
    expect(text).not.toMatch(/login: work|config folder|SECRET/)
    await writeCockpitConfig(config!)
  })

  it('sync-skills says skills are shared per subscription and copies nothing', async () => {
    const { newAgentRecord } = await import('../src/domain/agent-runtime.js')
    const { readAgentRuntime, writeAgentRuntime } = await import('../src/infrastructure/agent-records.js')
    const juno = readAgentRuntime('juno').harnesses.claude!.configDir
    mkdirSync(join(juno, 'skills', 'review'), { recursive: true })
    writeFileSync(join(juno, 'skills', 'review', 'SKILL.md'), '# review')
    const vela = newAgentRecord({ agentId: 'vela', folder: join(home, 'agents', 'vela'), skills: ['review'] })
    mkdirSync(vela.harnesses.claude!.configDir, { recursive: true })
    writeAgentRuntime(vela)
    const text = await said(() => run(['agent', 'sync-skills', 'vela']))()
    expect(text).toBe('agent vela: skills are shared by every agent on a subscription (the skills in its folder); the list is kept in the record and nothing is copied\n')
    expect(existsSync(join(vela.harnesses.claude!.configDir, 'skills'))).toBe(false)
    await expect(run(['agent', 'sync-skills'])).rejects.toThrow('agent sync-skills <id>')
  })
})
