import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { AGENTS_DIR, COCKPIT_HOME } from '../src/paths.js'
import { agentSignInTarget, openSpaceRuntime } from '../src/agent-runtime.js'
import { agentRecordFile, allowedMcpServers, foldersOf, newAgentRecord, parseAgentRecord, type AgentRecordV1, type AgentRecordV2 } from '../src/domain/agent-runtime.js'
import { readAgentMcpDefinitions, readAgentRuntime, writeAgentMcpDefinitions, writeAgentRuntime } from '../src/infrastructure/agent-records.js'
import { fileSubscriptionStore } from '../src/infrastructure/subscription-store.js'

// An agent's runtime record (agent.json), its MCP file and the problems a space with it reports, word for word:
// the pane shows these messages as they are.

const AGENT = 'kira'
const dir = join(AGENTS_DIR, AGENT)
const recordFile = join(dir, 'agent.json')
const mcpFile = join(dir, 'mcp-servers.json')
const configDir = join(dir, 'claude-config')
// A v1 record as it is on disk today (no version), and as the cockpit reads it.
const valid = () => ({ agentId: AGENT, mcpServers: ['alpha'], skills: ['mine'], tempDir: join(dir, 'tmp'), harnesses: { claude: { configDir } } })
// What a record from before `use`, `start` and `ask` runs on until the boot settles it.
const choices = () => ({ use: { claude: 'own', codex: 'own', qwen: null }, start: 'claude' as const, ask: true, codex: { sandboxNetwork: false, reasoningEffort: 'default' } })
const validRead = (chrome = false): AgentRecordV1 => ({ version: 1, ...valid(), login: null, chrome, ...choices() })
const v2 = (): AgentRecordV2 => ({
  version: 2, agentId: AGENT, login: 'home', ...choices(), skills: 'all', chrome: true, tempDir: join(dir, 'tmp'),
  harnesses: { claude: { configDir }, codex: { configDir: join(dir, 'codex-config') }, qwen: { configDir: join(dir, 'qwen-config') } },
})
const writeRecord = (record: unknown) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(recordFile, typeof record === 'string' ? record : JSON.stringify(record))
}
const stop = (why: string) => `Agent "${AGENT}": ${why}. The session did not start; it never falls back to the shared config.`

beforeEach(() => rmSync(AGENTS_DIR, { recursive: true, force: true }))

describe('the agent record', () => {
  it('reads a v1 record as today: its lists, its folders, chrome only when set, its own folders holding its sign-in', () => {
    writeRecord(valid())
    expect(readAgentRuntime(AGENT)).toEqual(validRead())
    writeRecord({ ...valid(), chrome: true })
    expect(readAgentRuntime(AGENT)).toEqual(validRead(true))
    writeRecord({ ...valid(), chrome: false })
    expect(readAgentRuntime(AGENT)).toEqual(validRead())
  })

  it('reads only the CLIs a v1 record names, and ignores what it does not know', () => {
    writeRecord({ ...valid(), brainId: 'old', harnesses: { claude: { configDir }, other: { configDir: '/x' } } })
    expect(readAgentRuntime(AGENT)).toEqual(validRead())
  })

  it.each<[string, unknown, string]>([
    ['a record that is not JSON', '{', `${recordFile} cannot be read as JSON`],
    ['a record of another agent', { ...valid(), agentId: 'juno' }, `${recordFile} names another agent`],
    ['a record that is null', null, `${recordFile} is not a record`],
    ['a record that is a list', [], `${recordFile} is not a record`],
    ['a record that is a JSON string', '"x"', `${recordFile} is not a record`],
    ['mcpServers that are not names', { ...valid(), mcpServers: ['alpha', ''] }, `${recordFile}: mcpServers must be a list of names`],
    ['skills that are not a list', { ...valid(), skills: 'mine' }, `${recordFile}: skills must be a list of names`],
    ['skills "all" in a v1 record', { ...valid(), skills: 'all' }, `${recordFile}: skills must be a list of names`],
    ['a relative tempDir', { ...valid(), tempDir: 'tmp' }, `${recordFile}: tempDir must be an absolute path`],
    ['no harnesses', { ...valid(), harnesses: undefined }, `${recordFile} names no config folder`],
    ['a chrome that is not a switch', { ...valid(), chrome: 'yes' }, `${recordFile}: chrome must be true or false`],
    ['a relative configDir', { ...valid(), harnesses: { claude: { configDir: 'claude-config' } } }, `${recordFile}: configDir must be an absolute path`],
  ])('refuses %s', (_name, record, message) => {
    writeRecord(record)
    expect(() => readAgentRuntime(AGENT)).toThrow(new Error(message))
  })

  it('says when the record is missing', () => {
    expect(() => readAgentRuntime(AGENT)).toThrow(new Error(`${recordFile} is missing`))
  })

  it('makes an existing record and MCP file owner-only when it writes them', () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(recordFile, '{}', { mode: 0o644 })
    writeFileSync(mcpFile, '{}', { mode: 0o644 })
    writeAgentRuntime(v2())
    writeAgentMcpDefinitions(AGENT, {})
    // Windows has no owner-only mode bits.
    if (process.platform !== 'win32') {
      expect(statSync(recordFile).mode & 0o777).toBe(0o600)
      expect(statSync(mcpFile).mode & 0o777).toBe(0o600)
    }
  })

  it('writes the record owner-only, making its folder', () => {
    writeAgentRuntime(v2())
    expect(readAgentRuntime(AGENT)).toEqual(v2())
    // Windows has no owner-only mode bits.
    if (process.platform !== 'win32') {
      expect(statSync(recordFile).mode & 0o777).toBe(0o600)
      expect(statSync(dir).mode & 0o777).toBe(0o700)
    }
  })

  it('round-trips a v2 record, with skills as "all" or a list', () => {
    writeAgentRuntime(v2())
    expect(JSON.parse(readFileSync(recordFile, 'utf8'))).toEqual(v2())
    const listed: AgentRecordV2 = { ...v2(), skills: ['mine'], chrome: false, login: 'home', harnesses: { claude: { configDir } } }
    writeAgentRuntime(listed)
    expect(readAgentRuntime(AGENT)).toEqual(listed)
  })

  it('writes a v1 record back in its own shape, as agent create makes it', () => {
    writeAgentRuntime(validRead())
    expect(JSON.parse(readFileSync(recordFile, 'utf8'))).toEqual(valid())
    expect(readAgentRuntime(AGENT)).toEqual(validRead())
    writeAgentRuntime(validRead(true))
    expect(JSON.parse(readFileSync(recordFile, 'utf8'))).toEqual({ ...valid(), chrome: true })
  })

  it.each<[string, unknown, string]>([
    ['an unknown version', { ...v2(), version: 3 }, `${recordFile}: unknown version 3`],
    ['a version 1 that is written out', { ...v2(), version: 1 }, `${recordFile}: unknown version 1`],
    ['a version that is not a number', { ...v2(), version: '2' }, `${recordFile}: unknown version "2"`],
    ['a v2 record of another agent', { ...v2(), agentId: 'juno' }, `${recordFile} names another agent`],
    ['skills that are neither "all" nor a list', { ...v2(), skills: 'some' }, `${recordFile}: skills must be "all" or a list of names`],
    ['skills with an empty name', { ...v2(), skills: ['mine', ''] }, `${recordFile}: skills must be "all" or a list of names`],
    ['no skills', { ...v2(), skills: undefined }, `${recordFile}: skills must be "all" or a list of names`],
    ['no login', { ...v2(), login: undefined }, `${recordFile}: login must be a login's id`],
    ['a login that is a path', { ...v2(), login: '../work' }, `${recordFile}: login must be a login's id`],
    ['a login in capitals', { ...v2(), login: 'Work' }, `${recordFile}: login must be a login's id`],
    ['no chrome switch', { ...v2(), chrome: undefined }, `${recordFile}: chrome must be true or false`],
    ['a relative tempDir', { ...v2(), tempDir: 'tmp' }, `${recordFile}: tempDir must be an absolute path`],
    ['no harnesses', { ...v2(), harnesses: undefined }, `${recordFile} names no config folder`],
    ['a relative configDir', { ...v2(), harnesses: { codex: { configDir: 'codex-config' } } }, `${recordFile}: configDir must be an absolute path`],
    ['a use that is not an object', { ...v2(), use: 'own' }, `${recordFile}: use must name what each agent CLI runs on`],
    ['a Codex use that is no id', { ...v2(), use: { claude: 'own', codex: 'Sub-ABC', qwen: null } }, `${recordFile}: use.codex must be a subscription's id, "own" or null`],
    ['a Qwen Code own sign-in', { ...v2(), use: { claude: 'own', codex: 'own', qwen: 'own' } }, `${recordFile}: use.qwen must be a subscription's id, "own" or null`],
    ['an unknown start', { ...v2(), start: 'gemini' }, `${recordFile}: start must be one of claude, codex, qwen`],
    ['an ask that is not a switch', { ...v2(), ask: 'yes' }, `${recordFile}: ask must be true or false`],
    ['Codex settings that are not an object', { ...v2(), codex: true }, `${recordFile}: codex must be an object`],
    ['a Codex network that is not a switch', { ...v2(), codex: { sandboxNetwork: 'yes', reasoningEffort: 'default' } }, `${recordFile}: codex.sandboxNetwork must be true or false`],
    ['a Codex effort that is no effort id', { ...v2(), codex: { sandboxNetwork: false, reasoningEffort: 'Very High!' } }, `${recordFile}: codex.reasoningEffort must be "default" or an effort id`],
  ])('refuses a v2 record with %s', (_name, record, message) => {
    writeRecord(record)
    expect(() => readAgentRuntime(AGENT)).toThrow(new Error(message))
  })
})

describe('what a v2 record runs on', () => {
  it('reads its subscriptions per CLI, the CLI it starts with and whether it asks', () => {
    const record = { ...v2(), use: { claude: 'sub-abcdef', codex: 'own', qwen: 'sub-qwen01' }, start: 'qwen', ask: false }
    writeRecord(record)
    expect(readAgentRuntime(AGENT)).toEqual(record)
    expect(JSON.parse(readFileSync(recordFile, 'utf8'))).toEqual(record)
  })

  it('reads its Codex network and reasoning effort, per agent', () => {
    const record = { ...v2(), codex: { sandboxNetwork: true, reasoningEffort: 'high' } }
    writeRecord(record)
    expect(readAgentRuntime(AGENT)).toEqual(record)
    writeAgentRuntime(readAgentRuntime(AGENT))
    expect(JSON.parse(readFileSync(recordFile, 'utf8')).codex).toEqual({ sandboxNetwork: true, reasoningEffort: 'high' })
  })

  it('reads Codex settings it does not know past, as a newer cockpit may write them', () => {
    writeRecord({ ...v2(), codex: { sandboxNetwork: true, reasoningEffort: 'high', approvals: 'later' } })
    expect(readAgentRuntime(AGENT).codex).toEqual({ sandboxNetwork: true, reasoningEffort: 'high' })
  })

  it('reads a record from before them with its own sign-ins, Claude Code and asking', () => {
    const { use: _use, start: _start, ask: _ask, codex: _codex, ...older } = v2()
    writeRecord(older)
    expect(readAgentRuntime(AGENT)).toEqual(v2())
  })

  it('makes a new record on the choices given', () => {
    const made = newAgentRecord({ agentId: AGENT, folder: dir, skills: 'all', use: { claude: 'sub-abcdef', codex: 'own', qwen: null }, start: 'codex', ask: false, codex: { sandboxNetwork: true, reasoningEffort: 'low' } })
    expect(made).toMatchObject({ use: { claude: 'sub-abcdef', codex: 'own', qwen: null }, start: 'codex', ask: false, codex: { sandboxNetwork: true, reasoningEffort: 'low' } })
    expect(() => newAgentRecord({ agentId: AGENT, folder: dir, skills: 'all', use: { claude: 'own', codex: 'own', qwen: 'own' } })).toThrow('use.qwen')
  })
})

describe('the folders of a record', () => {
  it('gives the folder set its record names, a folder per CLI it runs with', () => {
    expect(foldersOf(v2())).toEqual([{ configDirs: { claude: configDir, codex: join(dir, 'codex-config'), qwen: join(dir, 'qwen-config') } }])
    expect(foldersOf(validRead())).toEqual([{ configDirs: { claude: configDir } }])
  })
})

describe('a new agent record', () => {
  it('names a config folder per agent CLI and a temp folder inside the agent\'s folder, chrome on', () => {
    expect(newAgentRecord({ agentId: AGENT, folder: dir, skills: 'all' })).toEqual(v2())
  })

  it('takes a skill list and chrome off', () => {
    expect(newAgentRecord({ agentId: AGENT, folder: dir, skills: ['mine'], chrome: false })).toMatchObject({ login: 'home', skills: ['mine'], chrome: false })
  })

  it('is written so that 0.27 reads it: version 2, login "home", the fields 0.27 checks', () => {
    // The checks of 0.27's parseAgentRecord for a v2 record, as that version shipped them.
    const file = agentRecordFile(newAgentRecord({ agentId: AGENT, folder: dir, skills: 'all' }))
    expect(file.version).toBe(2)
    expect(file.agentId).toBe(AGENT)
    expect(file.login).toBe('home')
    expect(file.skills).toBe('all')
    expect(typeof file.chrome).toBe('boolean')
    expect(typeof file.tempDir === 'string' && isAbsolute(file.tempDir)).toBe(true)
    const harnesses = file.harnesses as Record<string, { configDir: string }>
    expect(Object.values(harnesses).every((h) => isAbsolute(h.configDir))).toBe(true)
    expect(file).toHaveProperty('use')
    expect(parseAgentRecord(JSON.parse(JSON.stringify(file)), AGENT, recordFile)).toEqual({ record: v2() })
  })

  it('reads back as it was written', () => {
    writeAgentRuntime(newAgentRecord({ agentId: AGENT, folder: dir, skills: ['mine'] }))
    expect(readAgentRuntime(AGENT)).toEqual({ ...v2(), skills: ['mine'] })
  })

  it.each<[string, Parameters<typeof newAgentRecord>[0], string]>([
    ['an agent id that is not one', { agentId: 'Kira', folder: dir, skills: 'all' }, 'agent id "Kira" is not valid'],
    ['a relative folder', { agentId: AGENT, folder: 'agents/kira', skills: 'all' }, 'the agent\'s folder must be an absolute path'],
    ['a skill without a name', { agentId: AGENT, folder: dir, skills: [''] }, 'skills must be "all" or a list of names'],
  ])('refuses %s', (_name, input, message) => {
    expect(() => newAgentRecord(input)).toThrow(new Error(message))
  })
})

describe('the MCP file', () => {
  it('is written owner-only, making the agent\'s folder, and reads back by name', () => {
    writeAgentMcpDefinitions(AGENT, { alpha: { command: 'a', env: { KEY: 'value' } } })
    expect(readAgentMcpDefinitions(AGENT)).toEqual({ alpha: { command: 'a', env: { KEY: 'value' } } })
    // Windows has no owner-only mode bits.
    if (process.platform !== 'win32') {
      expect(statSync(mcpFile).mode & 0o777).toBe(0o600)
      expect(statSync(dir).mode & 0o777).toBe(0o700)
    }
  })

  it('gives the definitions by name', () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: { alpha: { command: 'a' } } }))
    expect(readAgentMcpDefinitions(AGENT)).toEqual({ alpha: { command: 'a' } })
  })

  it.each<[string, string | null, string]>([
    ['missing', null, `its MCP file ${mcpFile} is missing`],
    ['not JSON', '{', `its MCP file ${mcpFile} cannot be read as JSON`],
    ['without an mcpServers object', JSON.stringify({ mcpServers: [] }), `its MCP file ${mcpFile} has no mcpServers object`],
  ])('refuses one that is %s', (_name, text, message) => {
    mkdirSync(dir, { recursive: true })
    if (text !== null) writeFileSync(mcpFile, text)
    expect(() => readAgentMcpDefinitions(AGENT)).toThrow(new Error(message))
  })

  it('picks the allowed servers, and refuses one without a definition or with the brain\'s name', () => {
    expect(allowedMcpServers(['alpha'], { alpha: { command: 'a' }, beta: { command: 'b' } })).toEqual({ alpha: { command: 'a' } })
    expect(() => allowedMcpServers(['gamma'], {})).toThrow(new Error('the allowed MCP server "gamma" has no definition in its MCP file'))
    expect(() => allowedMcpServers(['eml_brain'], { eml_brain: {} })).toThrow(new Error('"eml_brain" is the brain\'s server and cannot be listed'))
  })
})

describe('a space\'s runtime', () => {
  // What the cockpit writes for each CLI and the runtime looks for before a launch: Claude Code's per space, the others' per folder.
  const generated = (provider: string, folder: string) => provider === 'claude' ? join(folder, 'spaces', 'space-1', 'mcp.json') : join(folder, `${provider}.generated`)

  it('opens with the record\'s folders and reports nothing when every file is there', () => {
    writeRecord({ ...valid(), chrome: true })
    mkdirSync(join(configDir, 'spaces', 'space-1'), { recursive: true })
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: {} }))
    writeFileSync(generated('claude', configDir), '{}')
    const runtime = openSpaceRuntime(AGENT, generated)
    expect(runtime).toMatchObject({ kind: 'own', id: AGENT, record: validRead(true), configDirs: { claude: configDir }, tempDir: join(dir, 'tmp'), chrome: true })
    expect(runtime.problem('claude')).toBeNull()
    expect(existsSync(join(dir, 'tmp'))).toBe(false)
  })

  it('reports, in order, a missing folder, MCP file and generated MCP file, and a CLI it has no folder for', () => {
    writeRecord(valid())
    const runtime = openSpaceRuntime(AGENT, generated)
    expect(runtime.problem('codex')).toBe(stop('it has no config folder for codex'))
    expect(runtime.problem('claude')).toBe(stop(`its config folder ${configDir} is missing`))
    expect(existsSync(configDir)).toBe(false)
    mkdirSync(configDir, { recursive: true })
    expect(runtime.problem('claude')).toBe(stop(`its MCP file ${mcpFile} is missing`))
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: {} }))
    expect(runtime.problem('claude')).toBe(stop(`its generated MCP file ${generated('claude', configDir)} is missing; restart the cockpit to write it`))
  })

  it('starts no Qwen Code on a v1 record, which names no API: it runs on an API only', () => {
    const qwenDir = join(dir, 'qwen-config')
    writeRecord({ ...valid(), harnesses: { claude: { configDir }, qwen: { configDir: qwenDir } } })
    mkdirSync(qwenDir, { recursive: true })
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: {} }))
    writeFileSync(generated('qwen', qwenDir), '{}')
    const runtime = openSpaceRuntime(AGENT, generated)
    expect(runtime.problem('qwen')).toBe(stop('Qwen Code runs on an API only; pick one for this space in Settings › Subscriptions & APIs'))
    expect(runtime.credential?.('qwen')).toEqual({ kind: 'own' })
  })

  it('without a readable record: no folders, and the record\'s problem for every CLI', () => {
    const runtime = openSpaceRuntime(AGENT, generated)
    expect(runtime).toMatchObject({ kind: 'own', record: null, configDirs: {}, tempDir: '', chrome: false })
    expect(runtime.problem('claude')).toBe(stop(`${recordFile} is missing`))
    expect(runtime.problem('qwen')).toBe(stop(`${recordFile} is missing`))
  })

  it('answers with what the boot found once it is set', () => {
    writeRecord(valid())
    const runtime = openSpaceRuntime(AGENT, generated)
    runtime.setProblem('the listed skills mine are not in its folder')
    expect(runtime.problem('claude')).toBe(stop('the listed skills mine are not in its folder'))
  })

  it('stops a v2 record\'s sessions for a CLI it names nothing for, or a subscription that is gone; the login its file names is not read', () => {
    const store = fileSubscriptionStore(join(dir, '..', 'subscriptions.json'))
    const kept = store.add({ cli: 'claude', kind: 'token', name: 'Max', label: null, who: null }, { token: 'sk-ant-oat01-x' })
    // A login with no folder anywhere: the file keeps the field for 0.27, nothing reads it.
    writeRecord({ ...v2(), login: 'work', use: { claude: kept.id, codex: 'own', qwen: null } })
    mkdirSync(join(configDir, 'spaces', 'space-1'), { recursive: true })
    writeFileSync(generated('claude', configDir), '{}')
    const runtime = openSpaceRuntime(AGENT, generated, store)
    expect(runtime.problem('claude')).toBeNull()
    expect(runtime.credential?.('claude')).toEqual({ kind: 'token', token: 'sk-ant-oat01-x' })
    expect(runtime.credential?.('codex')).toEqual({ kind: 'own' })
    expect(runtime.problem('qwen')).toBe(stop('it has no Qwen Code API; pick one in Settings › Agents'))
    expect(runtime.credential?.('qwen')).toBeNull()
    // A store that can't be read stops the session and says why; it is not "gone".
    const storeFile = join(dir, '..', 'subscriptions.json')
    const whole = readFileSync(storeFile, 'utf8')
    writeFileSync(storeFile, '{')
    expect(runtime.problem('claude')).toMatch(/subscriptions\.json can't be read/)
    expect(runtime.credential?.('claude')).toBeNull()
    writeFileSync(storeFile, whole)
    store.remove(kept.id)
    expect(runtime.problem('claude')).toBe(stop('its Claude Code subscription is gone; pick another one in Settings › Agents'))
    expect(runtime.credential?.('claude')).toBeNull()
  })

  it('signs in with what `use` names, asked at every call; without it, with what its record names', () => {
    const store = fileSubscriptionStore(join(dir, '..', 'subscriptions.json'))
    const kept = store.add({ cli: 'claude', kind: 'token', name: 'Max', label: null, who: null }, { token: 'sk-ant-oat01-x' })
    writeRecord({ ...v2(), use: { claude: 'own', codex: 'own', qwen: null } })
    mkdirSync(join(configDir, 'spaces', 'space-1'), { recursive: true })
    writeFileSync(generated('claude', configDir), '{}')
    let use: { claude: string | null; codex: string | null; qwen: string | null } | null = { claude: kept.id, codex: 'own', qwen: null }
    const runtime = openSpaceRuntime(AGENT, generated, store, () => use)
    expect(runtime.credential?.('claude')).toEqual({ kind: 'token', token: 'sk-ant-oat01-x' })
    use = { claude: null, codex: 'own', qwen: null }
    expect(runtime.credential?.('claude')).toBeNull()
    expect(runtime.problem('claude')).toBe(stop('it has no Claude Code subscription; pick one in Settings › Agents'))
    // Nothing named: its own folders' sign-ins, as a v1 record.
    use = null
    expect(runtime.credential?.('claude')).toEqual({ kind: 'own' })
    expect(runtime.problem('claude')).toBeNull()
    expect(openSpaceRuntime(AGENT, generated, store).credential?.('claude')).toEqual({ kind: 'own' })
  })

  it('hands a v2 record\'s start, ask and API to its sessions', () => {
    const store = fileSubscriptionStore(join(dir, '..', 'subscriptions.json'))
    const api = store.add({ cli: 'qwen', kind: 'api', name: 'm · h', label: 'm', who: 'h', endpoint: { baseUrl: 'https://h/v1', model: 'm' } }, { apiKey: 'k' })
    writeRecord({ ...v2(), use: { claude: 'own', codex: 'own', qwen: api.id }, start: 'qwen', ask: false, codex: { sandboxNetwork: true, reasoningEffort: 'high' } })
    const runtime = openSpaceRuntime(AGENT, generated, store)
    expect(runtime).toMatchObject({ start: 'qwen', ask: false, codex: { sandboxNetwork: true, reasoningEffort: 'high' } })
    expect(runtime.credential?.('qwen')).toEqual({ kind: 'api', baseUrl: 'https://h/v1', model: 'm', apiKey: 'k' })
    // A v1 record: its own folders' sign-ins, the cockpit-wide start and mode.
    writeRecord(valid())
    const v1 = openSpaceRuntime(AGENT, generated, store)
    expect(v1.ask).toBeUndefined()
    expect(v1.codex).toBeUndefined()
    expect(v1.credential?.('qwen')).toEqual({ kind: 'own' })
  })

  it('opens a v2 record with a folder per CLI it names; its tools are the space\'s plugins, so it needs no MCP file', () => {
    writeRecord(v2())
    mkdirSync(join(configDir, 'spaces', 'space-1'), { recursive: true })
    writeFileSync(generated('claude', configDir), '{}')
    const runtime = openSpaceRuntime(AGENT, generated)
    expect(runtime).toMatchObject({ kind: 'own', record: v2(), configDirs: { claude: configDir, codex: join(dir, 'codex-config'), qwen: join(dir, 'qwen-config') }, chrome: true })
    expect(runtime.problem('claude')).toBeNull()
    expect(runtime.problem('codex')).toBe(stop(`its config folder ${join(dir, 'codex-config')} is missing`))
  })

  it('runs Codex and Qwen Code in the folders a v2 record names, once the cockpit wrote their files there', () => {
    const store = fileSubscriptionStore(join(dir, '..', 'subscriptions.json'))
    const api = store.add({ cli: 'qwen', kind: 'api', name: 'm · h', label: 'm', who: 'h', endpoint: { baseUrl: 'https://h/v1', model: 'm' } }, {})
    writeRecord({ ...v2(), use: { claude: 'own', codex: 'own', qwen: api.id } })
    const runtime = openSpaceRuntime(AGENT, generated, store)
    for (const cli of ['codex', 'qwen'] as const) {
      const folder = join(dir, `${cli}-config`)
      mkdirSync(folder, { recursive: true })
      expect(runtime.problem(cli)).toBe(stop(`its generated MCP file ${generated(cli, folder)} is missing; restart the cockpit to write it`))
      writeFileSync(generated(cli, folder), '')
      expect(runtime.problem(cli)).toBeNull()
    }
  })
})

it('two agents on one subscription run in the same folder per CLI: the subscription\'s', () => {
  const store = fileSubscriptionStore(join(dir, 'subscriptions.json'))
  const claude = store.add({ cli: 'claude', kind: 'signin', name: 'Personal', who: null, label: null }, {})
  const codex = store.add({ cli: 'codex', kind: 'signin', name: 'ChatGPT', who: null, label: null }, {})
  const qwen = store.add({ cli: 'qwen', kind: 'api', name: 'q', who: null, label: null, endpoint: { baseUrl: 'https://h/v1', model: 'm' } }, { apiKey: 'k' })
  const use = { claude: claude.id, codex: codex.id, qwen: qwen.id }
  const generated = (_provider: string, folder: string) => join(folder, 'generated')
  writeAgentRuntime({ ...v2(), accounts: { claude: { [claude.id]: { configDir: join(dir, 'accounts', claude.id, 'claude-config') } } } })
  writeAgentRuntime({ ...v2(), agentId: 'juno', tempDir: join(AGENTS_DIR, 'juno', 'tmp'), harnesses: { claude: { configDir: join(AGENTS_DIR, 'juno', 'claude-config') } } })
  const kira = openSpaceRuntime(AGENT, generated, store, undefined, use)
  const juno = openSpaceRuntime('juno', generated, store, undefined, use)
  const expected = { claude: join(COCKPIT_HOME, 'subscriptions', claude.id, 'claude-config'), codex: join(COCKPIT_HOME, 'subscriptions', codex.id, 'codex-config'), qwen: join(COCKPIT_HOME, 'subscriptions', qwen.id, 'qwen-config') }
  expect(kira.configDirs).toEqual(expected)
  expect(juno.configDirs).toEqual(expected)
  for (const folder of Object.values(expected)) {
    mkdirSync(folder, { recursive: true })
    writeFileSync(generated('', folder), '')
  }
  expect(kira.credential?.('claude')).toEqual({ kind: 'own' })
  expect(juno.problem('claude')).toBeNull()
  expect(juno.credential?.('qwen')).toEqual({ kind: 'api', baseUrl: 'https://h/v1', model: 'm', apiKey: 'k' })
  // Without a choice: the record's folders, as before.
  expect(openSpaceRuntime('juno', generated, store).configDirs.claude).toBe(join(AGENTS_DIR, 'juno', 'claude-config'))
})

it('a sign-in target for a subscription is its folder, made when asked; the record is not written', () => {
  writeAgentRuntime(v2())
  const before = readFileSync(recordFile, 'utf8')
  const account = { provider: 'claude' as const, id: 'sub-aaaaaa' }
  const expected = join(COCKPIT_HOME, 'subscriptions', account.id, 'claude-config')
  rmSync(expected, { recursive: true, force: true })
  expect(agentSignInTarget(AGENT, { ...account, create: false }).runtime?.configDirs.claude).toBeUndefined()
  const target = agentSignInTarget(AGENT, { ...account, create: true }).runtime
  expect(target?.configDirs).toEqual({ claude: expected })
  expect(target?.credential?.('claude')).toEqual({ kind: 'own' })
  expect(existsSync(join(expected, 'projects'))).toBe(true)
  expect(agentSignInTarget(AGENT, { ...account, create: false }).runtime?.configDirs.claude).toBe(expected)
  expect(agentSignInTarget(AGENT).runtime?.configDirs.claude).toBe(configDir)
  expect(readFileSync(recordFile, 'utf8')).toBe(before)
  expect(existsSync(join(dir, 'accounts'))).toBe(false)
})

it('refuses a start on a browser sign-in the agent has no folder for yet with the sign-in to do, unwrapped', () => {
  const store = fileSubscriptionStore(join(dir, 'subscriptions.json'))
  const rp = store.add({ cli: 'claude', kind: 'signin', name: 'Lasse rpvibat', who: null, label: null }, {})
  writeAgentRuntime(v2())
  const runtime = openSpaceRuntime(AGENT, (_p, folder) => join(folder, 'mcp.json'), store, undefined, { claude: rp.id, codex: null, qwen: null })
  expect(runtime.problem('claude')).toBe('Sign in to Lasse rpvibat for this space in Settings › Subscriptions & APIs.')
})
