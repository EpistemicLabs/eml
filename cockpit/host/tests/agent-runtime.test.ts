import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENTS_DIR } from '../src/paths.js'
import { openSpaceRuntime } from '../src/agent-runtime.js'
import { allowedMcpServers, type AgentRuntime } from '../src/domain/agent-runtime.js'
import { readAgentMcpDefinitions, readAgentRuntime, writeAgentRuntime } from '../src/infrastructure/agent-records.js'

// An agent's runtime record (agent.json), its MCP file and the problems a space with it reports, word for word:
// the pane shows these messages as they are.

const AGENT = 'kira'
const dir = join(AGENTS_DIR, AGENT)
const recordFile = join(dir, 'agent.json')
const mcpFile = join(dir, 'mcp-servers.json')
const configDir = join(dir, 'claude-config')
const valid = (): AgentRuntime => ({ agentId: AGENT, mcpServers: ['alpha'], skills: ['mine'], tempDir: join(dir, 'tmp'), harnesses: { claude: { configDir } } })
const writeRecord = (record: unknown) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(recordFile, typeof record === 'string' ? record : JSON.stringify(record))
}
const stop = (why: string) => `Agent "${AGENT}": ${why}. The session did not start; it never falls back to the shared config.`

beforeEach(() => rmSync(AGENTS_DIR, { recursive: true, force: true }))

describe('the agent record', () => {
  it('reads a valid record as it is', () => {
    writeRecord({ ...valid(), chrome: true })
    expect(readAgentRuntime(AGENT)).toEqual({ ...valid(), chrome: true })
  })

  it.each<[string, unknown, string]>([
    ['a record that is not JSON', '{', `${recordFile} cannot be read as JSON`],
    ['a record of another agent', { ...valid(), agentId: 'juno' }, `${recordFile} names another agent`],
    ['mcpServers that are not names', { ...valid(), mcpServers: ['alpha', ''] }, `${recordFile}: mcpServers must be a list of names`],
    ['skills that are not a list', { ...valid(), skills: 'mine' }, `${recordFile}: skills must be a list of names`],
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

  it('writes the record owner-only, making its folder', () => {
    writeAgentRuntime(valid())
    expect(readAgentRuntime(AGENT)).toEqual(valid())
    expect(statSync(recordFile).mode & 0o777).toBe(0o600)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
  })
})

describe('the MCP file', () => {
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
  const generated = (folder: string) => join(folder, 'spaces', 'space-1', 'mcp.json')

  it('opens with the record\'s folders and reports nothing when every file is there', () => {
    writeRecord({ ...valid(), chrome: true })
    mkdirSync(join(configDir, 'spaces', 'space-1'), { recursive: true })
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: {} }))
    writeFileSync(generated(configDir), '{}')
    const runtime = openSpaceRuntime(AGENT, generated)
    expect(runtime).toMatchObject({ id: AGENT, record: { ...valid(), chrome: true }, configDirs: { claude: configDir }, tempDir: join(dir, 'tmp'), chrome: true })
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
    expect(runtime.problem('claude')).toBe(stop(`its generated MCP file ${generated(configDir)} is missing; restart the cockpit to write it`))
  })

  it('without a readable record: no folders, and the record\'s problem for every CLI', () => {
    const runtime = openSpaceRuntime(AGENT, generated)
    expect(runtime).toMatchObject({ record: null, configDirs: {}, tempDir: '', chrome: false })
    expect(runtime.problem('claude')).toBe(stop(`${recordFile} is missing`))
    expect(runtime.problem('qwen')).toBe(stop(`${recordFile} is missing`))
  })

  it('answers with what the boot found once it is set', () => {
    writeRecord(valid())
    const runtime = openSpaceRuntime(AGENT, generated)
    runtime.setProblem('the listed skills mine are not in its folder')
    expect(runtime.problem('claude')).toBe(stop('the listed skills mine are not in its folder'))
  })
})
