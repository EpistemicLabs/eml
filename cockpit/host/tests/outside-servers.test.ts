import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OutsideServers, readInstalledPlugins } from '../src/infrastructure/plugins/outside-servers.js'

// What the cockpit reads of one Claude config folder without asking the user: the servers `claude mcp list` names (kept,
// peeked at without a process, forgotten on request) and the Claude Code plugins the folder installed.
// Every value here is a placeholder.

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cockpit-outside-servers-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Run as `<node> mcp list` in the folder: node runs the folder's file `mcp`, which counts the calls and lists one server. */
const fakeClaude = () => writeFileSync(join(dir, 'mcp'), "require('fs').appendFileSync('calls', 'x\\n'); console.log('github: github-mcp - ✓ Connected')")
const calls = () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').length : 0)

describe('OutsideServers.peek', () => {
  it('is null before anything was read and never starts a process', async () => {
    fakeClaude()
    const servers = new OutsideServers({ bin: process.execPath, configDir: dir })
    expect(servers.peek()).toBeNull()
    expect(servers.checkedAt).toBeNull()
    expect(servers.checking).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(calls()).toBe(0)
  })

  it('answers with the list once it was read, and when', async () => {
    fakeClaude()
    let now = Date.parse('2026-12-09T10:00:00Z')
    const servers = new OutsideServers({ bin: process.execPath, configDir: dir, now: () => now })
    await servers.known()
    expect(servers.peek()).toEqual([{ name: 'github', kind: 'claude-server', command: 'github-mcp' }])
    expect(servers.checkedAt).toBe(now)
    now += 11 * 60_000
    expect(servers.peek()).toBeNull()
    expect(calls()).toBe(1)
  })

  it('tells while a read runs', async () => {
    fakeClaude()
    const servers = new OutsideServers({ bin: process.execPath, configDir: dir })
    const reading = servers.known()
    expect(servers.checking).toBe(true)
    await reading
    expect(servers.checking).toBe(false)
  })
})

describe('OutsideServers.forget', () => {
  it('drops the kept list, so the next read runs Claude Code again', async () => {
    fakeClaude()
    const servers = new OutsideServers({ bin: process.execPath, configDir: dir })
    await servers.known()
    await servers.known()
    expect(calls()).toBe(1)
    servers.forget()
    expect(servers.peek()).toBeNull()
    expect(servers.checkedAt).toBeNull()
    await servers.known()
    expect(calls()).toBe(2)
  })
})

describe('readInstalledPlugins', () => {
  const write = (value: unknown) => {
    mkdirSync(join(dir, 'plugins'), { recursive: true })
    writeFileSync(join(dir, 'plugins', 'installed_plugins.json'), typeof value === 'string' ? value : JSON.stringify(value))
  }

  it('gives each installed plugin\'s version and install date by its name, from the v2 file', () => {
    write({ version: 2, plugins: {
      'stripe@claude-plugins-official': [{ scope: 'user', installPath: '/x', version: '1.2.0', installedAt: '2026-11-01T08:00:00.000Z', lastUpdated: '2026-11-02T08:00:00.000Z', gitCommitSha: 'abc' }],
      'fmt@acme': [{ scope: 'local', version: '0.3.1', installedAt: '2026-10-01T08:00:00.000Z', projectPath: '/work/x' }],
    } })
    expect(readInstalledPlugins(dir)).toEqual({
      stripe: { version: '1.2.0', installedAt: '2026-11-01T08:00:00.000Z' },
      fmt: { version: '0.3.1', installedAt: '2026-10-01T08:00:00.000Z' },
    })
  })

  it('gives none for another shape, a broken file or a missing one', () => {
    expect(readInstalledPlugins(dir)).toEqual({})
    write('{ broken')
    expect(readInstalledPlugins(dir)).toEqual({})
    write({ version: 1, plugins: { 'stripe@x': { version: '1.0.0' } } })
    expect(readInstalledPlugins(dir)).toEqual({})
    write({ version: 3, plugins: { 'stripe@x': [{ version: '1.0.0' }] } })
    expect(readInstalledPlugins(dir)).toEqual({})
    write([])
    expect(readInstalledPlugins(dir)).toEqual({})
  })

  it('reads a plugin without a version or date as unknown fields, never a path', () => {
    write({ version: 2, plugins: { 'stripe@x': [{ installPath: '/home/someone/.claude/plugins/stripe', gitCommitSha: 'abc' }] } })
    const read = readInstalledPlugins(dir)
    expect(read).toEqual({ stripe: { version: null, installedAt: null } })
    expect(JSON.stringify(read)).not.toContain('/home/someone')
  })
})
