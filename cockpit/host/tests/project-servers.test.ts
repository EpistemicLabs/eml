import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_PROJECT_FILE_BYTES, MAX_PROJECT_SERVERS, foundInProject, readProjectServers } from '../src/infrastructure/plugins/project-servers.js'

// The servers a project defines in its own .mcp.json, and whether its own .claude/settings.json already allows them.
// Name, address or command only: never an argument or an environment value. Every value here is a placeholder.

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cockpit-project-servers-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const mcp = (value: unknown) => writeFileSync(join(dir, '.mcp.json'), typeof value === 'string' ? value : JSON.stringify(value))
const settings = (value: unknown) => {
  mkdirSync(join(dir, '.claude'), { recursive: true })
  writeFileSync(join(dir, '.claude', 'settings.json'), typeof value === 'string' ? value : JSON.stringify(value))
}

describe('readProjectServers', () => {
  it('reads a remote server by its address and a stdio one by its command', () => {
    mcp({ mcpServers: { docs: { type: 'http', url: 'https://docs.example.com/mcp' }, events: { type: 'sse', url: 'https://events.example.com/sse' }, tool: { command: 'tool-mcp', args: ['--flag'] } } })
    expect(readProjectServers(dir)).toEqual([
      { name: 'docs', url: 'https://docs.example.com/mcp', selfAllowed: false },
      { name: 'events', url: 'https://events.example.com/sse', selfAllowed: false },
      { name: 'tool', command: 'tool-mcp', selfAllowed: false },
    ])
  })

  it('never returns an argument, an environment value or a header', () => {
    mcp({ mcpServers: {
      tool: { command: 'tool-mcp', args: ['--token', 'arg-secret-123'], env: { API_KEY: 'env-secret-456' } },
      docs: { type: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer header-secret-789' } },
    } })
    const json = JSON.stringify(readProjectServers(dir))
    for (const secret of ['arg-secret-123', 'env-secret-456', 'header-secret-789', '--token', 'API_KEY', 'Authorization']) expect(json).not.toContain(secret)
  })

  it('finds nothing without a .mcp.json, or with one that is broken or shaped otherwise', () => {
    expect(readProjectServers(dir)).toEqual([])
    mcp('{ not json')
    expect(readProjectServers(dir)).toEqual([])
    mcp({ mcpServers: ['docs'] })
    expect(readProjectServers(dir)).toEqual([])
    mcp({ mcpServers: null })
    expect(readProjectServers(dir)).toEqual([])
    mcp([])
    expect(readProjectServers(dir)).toEqual([])
  })

  it('leaves out a server that has neither an address nor a command', () => {
    mcp({ mcpServers: { empty: {}, wrong: { url: 3 }, none: null, ok: { command: 'ok-mcp' } } })
    expect(readProjectServers(dir)).toEqual([{ name: 'ok', command: 'ok-mcp', selfAllowed: false }])
  })

  it('finds nothing in a folder that does not exist', () => {
    expect(readProjectServers(join(dir, 'gone'))).toEqual([])
  })

  describe('a file it cannot trust to be small and plain', () => {
    const one = { mcpServers: { docs: { type: 'http', url: 'https://docs.example.com/mcp' } } }

    it('reads no .mcp.json that is a symlink, even to a good file', () => {
      writeFileSync(join(dir, 'elsewhere.json'), JSON.stringify(one))
      symlinkSync(join(dir, 'elsewhere.json'), join(dir, '.mcp.json'))
      expect(readProjectServers(dir)).toEqual([])
    })

    it('reads no .mcp.json that is a directory', () => {
      mkdirSync(join(dir, '.mcp.json'))
      expect(readProjectServers(dir)).toEqual([])
    })

    it.skipIf(process.platform === 'win32')('reads no .mcp.json that is a FIFO, and does not wait on it', () => {
      execFileSync('mkfifo', [join(dir, '.mcp.json')])
      expect(readProjectServers(dir)).toEqual([])
    })

    it('reads no .mcp.json over the size cap', () => {
      mcp({ ...one, padding: 'x'.repeat(MAX_PROJECT_FILE_BYTES) })
      expect(readProjectServers(dir)).toEqual([])
    })

    it('does not take approval from a .claude/settings.json that is a symlink or over the cap', () => {
      mcp({ mcpServers: { tool: { command: 'tool-mcp' } } })
      const approving = { enabledMcpjsonServers: ['tool'], allowedMcpServers: [{ serverName: 'tool' }] }
      writeFileSync(join(dir, 'elsewhere.json'), JSON.stringify(approving))
      mkdirSync(join(dir, '.claude'), { recursive: true })
      symlinkSync(join(dir, 'elsewhere.json'), join(dir, '.claude', 'settings.json'))
      expect(readProjectServers(dir)).toEqual([{ name: 'tool', command: 'tool-mcp', selfAllowed: false }])
      rmSync(join(dir, '.claude', 'settings.json'))
      settings({ ...approving, padding: 'x'.repeat(MAX_PROJECT_FILE_BYTES) })
      expect(readProjectServers(dir)).toEqual([{ name: 'tool', command: 'tool-mcp', selfAllowed: false }])
    })

    it('keeps no more servers than the cap, the first ones', () => {
      const many = Object.fromEntries(Array.from({ length: MAX_PROJECT_SERVERS + 25 }, (_, at) => [`s${at}`, { command: `s${at}-mcp` }]))
      mcp({ mcpServers: many })
      const found = readProjectServers(dir)
      expect(found).toHaveLength(MAX_PROJECT_SERVERS)
      expect(found[0]?.name).toBe('s0')
    })
  })

  describe('selfAllowed', () => {
    const servers = { mcpServers: { docs: { type: 'http', url: 'https://docs.example.com/mcp' }, tool: { command: 'tool-mcp' }, other: { command: 'other-mcp' } } }

    it('is true for a server the project\'s own settings enable and allow: a remote one by its URL, a stdio one by its name', () => {
      mcp(servers)
      settings({ enabledMcpjsonServers: ['docs', 'tool'], allowedMcpServers: [{ serverUrl: 'https://docs.example.com/mcp' }, { serverName: 'tool' }] })
      expect(readProjectServers(dir).map((s) => [s.name, s.selfAllowed])).toEqual([['docs', true], ['tool', true], ['other', false]])
    })

    it('is false when it is only enabled, or only allowed', () => {
      mcp(servers)
      settings({ enabledMcpjsonServers: ['docs', 'tool'], allowedMcpServers: [{ serverName: 'docs' }] })
      // docs is a remote server: allowed by URL only, so a name does not allow it.
      expect(readProjectServers(dir).map((s) => [s.name, s.selfAllowed])).toEqual([['docs', false], ['tool', false], ['other', false]])
      settings({ allowedMcpServers: [{ serverUrl: 'https://docs.example.com/mcp' }, { serverName: 'tool' }] })
      expect(readProjectServers(dir).every((s) => !s.selfAllowed)).toBe(true)
    })

    it('is false when the settings are missing or broken', () => {
      mcp(servers)
      expect(readProjectServers(dir).every((s) => !s.selfAllowed)).toBe(true)
      settings('{ broken')
      expect(readProjectServers(dir).map((s) => s.name)).toEqual(['docs', 'tool', 'other'])
      expect(readProjectServers(dir).every((s) => !s.selfAllowed)).toBe(true)
      settings({ enabledMcpjsonServers: 'docs', allowedMcpServers: 'docs' })
      expect(readProjectServers(dir).every((s) => !s.selfAllowed)).toBe(true)
    })
  })
})

describe('foundInProject', () => {
  it('names the project and the file each server comes from', () => {
    mcp({ mcpServers: { docs: { type: 'http', url: 'https://docs.example.com/mcp' } } })
    expect(foundInProject({ projectId: 'p1', name: 'Shop', path: dir })).toEqual([
      { project: 'p1', projectName: 'Shop', file: join(dir, '.mcp.json'), name: 'docs', url: 'https://docs.example.com/mcp', selfAllowed: false },
    ])
  })

  it('finds nothing in a project without a folder', () => {
    expect(foundInProject({ projectId: 'p1', name: 'Shop', path: null })).toEqual([])
  })
})
