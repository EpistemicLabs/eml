import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SpacePluginService, type SpacePluginFiles } from '../src/application/space-plugins.js'
import type { FoundProjectServer } from '../src/domain/space-plugins.js'
import { PluginRegistry } from '../src/infrastructure/plugins/plugin-registry.js'
import { PluginStore } from '../src/infrastructure/plugins/plugin-store.js'

// A space's project servers in the plugin service: what the session files carry, the rewrite when a project's
// .mcp.json changed, the switches, and the catalogue. Every value here is a placeholder.

const docs: FoundProjectServer = { project: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json', name: 'docs', url: 'https://docs.example.com/mcp', selfAllowed: false }
const tool: FoundProjectServer = { project: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json', name: 'tool', command: 'tool-mcp', selfAllowed: false }
const own: FoundProjectServer = { project: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json', name: 'own', command: 'own-mcp', selfAllowed: true }

let dir: string
let service: SpacePluginService
let found: Record<string, FoundProjectServer[]>
let written: Array<{ spaceId: string; files: SpacePluginFiles }>
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cockpit-space-projects-'))
  const store = new PluginStore(join(dir, 'p'))
  service = new SpacePluginService(new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'p', 'custom.json') }), store)
  found = { a: [docs, tool] }
  written = []
  service.onProjectServers((spaceId) => found[spaceId] ?? [])
  service.onRewrite((spaceId, files) => { written.push({ spaceId, files }); return true })
  await service.adoptSpace('a', 'main')
  await service.adoptSpace('b', 'main')
  written.length = 0
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const filesOf = async (spaceId: string) => (await service.snapshot()).filesFor(spaceId)

describe('the session files of a space', () => {
  it('carry the project servers found as on, by URL or name, and none off', async () => {
    const files = await filesOf('a')
    expect(files.projectOn).toEqual([{ name: 'docs', url: 'https://docs.example.com/mcp' }, { name: 'tool' }])
    expect(files.projectOff).toEqual([])
  })

  it('carry a server the space switched off in projectOff, and the others still on', async () => {
    await service.setProjectServer('a', { project: 'p1', name: 'docs' }, false)
    const files = await filesOf('a')
    expect(files.projectOn).toEqual([{ name: 'tool' }])
    expect(files.projectOff).toEqual(['docs'])
  })

  it('leave a server the project allows itself to the project: it is not named again, until it is switched off', async () => {
    found = { a: [docs, own] }
    expect((await filesOf('a')).projectOn).toEqual([{ name: 'docs', url: 'https://docs.example.com/mcp' }])
    await service.setProjectServer('a', { project: 'p1', name: 'own' }, false)
    const files = await filesOf('a')
    expect(files.projectOn).toEqual([{ name: 'docs', url: 'https://docs.example.com/mcp' }])
    expect(files.projectOff).toEqual(['own'])
  })

  it('keep a name on when another project of the space still has it on: the switch is by name, and disabled would beat enabled', async () => {
    const otherDocs: FoundProjectServer = { ...docs, project: 'p2', projectName: 'Blog', file: '/work/blog/.mcp.json', url: 'https://docs.example.org/mcp' }
    found = { a: [docs, otherDocs] }
    await service.setProjectServer('a', { project: 'p1', name: 'docs' }, false)
    const files = await filesOf('a')
    expect(files.projectOn).toEqual([{ name: 'docs', url: 'https://docs.example.org/mcp' }])
    expect(files.projectOff).toEqual([])
    await service.setProjectServer('a', { project: 'p2', name: 'docs' }, false)
    expect((await filesOf('a')).projectOff).toEqual(['docs'])
  })

  it('switch a project server in one space only', async () => {
    found = { a: [docs], b: [docs] }
    await service.setProjectServer('a', { project: 'p1', name: 'docs' }, false)
    expect((await filesOf('a')).projectOff).toEqual(['docs'])
    expect((await filesOf('b')).projectOff).toEqual([])
  })
})

describe('setProjectServer', () => {
  it('rewrites that space\'s files at once, and no other\'s', async () => {
    await service.setProjectServer('a', { project: 'p1', name: 'docs' }, false)
    expect(written.map((w) => w.spaceId)).toEqual(['a'])
    expect(written[0]?.files.projectOff).toEqual(['docs'])
    await service.setProjectServer('a', { project: 'p1', name: 'docs' }, true)
    expect(written[1]?.files.projectOff).toEqual([])
  })
})

describe('rediscover', () => {
  it('rewrites the space\'s files once when the servers found changed, and not otherwise', async () => {
    await filesOf('a')
    expect(await service.rediscover('a')).toBe(false)
    expect(written).toEqual([])
    found = { a: [docs, tool, own] }
    expect(await service.rediscover('a')).toBe(true)
    expect(written.map((w) => w.spaceId)).toEqual(['a'])
    expect(written[0]?.files.projectOn.map((s) => s.name)).toEqual(['docs', 'tool'])
    expect(await service.rediscover('a')).toBe(false)
    expect(written).toHaveLength(1)
  })

  it('sees a server taken out of a project, and one whose address changed', async () => {
    await filesOf('a')
    found = { a: [docs] }
    expect(await service.rediscover('a')).toBe(true)
    found = { a: [{ ...docs, url: 'https://docs.example.com/v2' }] }
    expect(await service.rediscover('a')).toBe(true)
    expect(written).toHaveLength(2)
  })

  it('writes nothing for a space with no project server, from the start', async () => {
    expect(await service.rediscover('b')).toBe(false)
    expect(written).toEqual([])
  })

  it('compares with what the files were last made from, also a boot that saw no project yet', async () => {
    found = {}
    await filesOf('a')
    found = { a: [docs] }
    expect(await service.rediscover('a')).toBe(true)
  })
})

describe('catalogue', () => {
  it('lists the project servers with their state in each space, scope and origin, never an argument', async () => {
    found = { a: [docs, tool] }
    await service.setProjectServer('a', { project: 'p1', name: 'tool' }, false)
    const entries = await service.catalogue([{ id: 'a', claude: { kind: 'token' } }, { id: 'b', claude: { kind: 'token' } }], {})
    const project = entries.filter((e) => e.origin === 'project')
    expect(project.map((e) => e.id)).toEqual(['project:p1:docs', 'project:p1:tool'])
    expect(project[0]?.spaces).toEqual({ a: { on: true, state: 'on' }, b: null })
    expect(project[1]?.spaces).toEqual({ a: { on: false, state: 'off' }, b: null })
    expect(project[0]?.scope).toEqual({ kind: 'project', projectId: 'p1', projectName: 'Shop', file: '/work/shop/.mcp.json', sameNameIn: {} })
  })
})
