import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readManifest, sameMcpDefinition, secretsOf } from '../src/domain/plugin-manifest.js'
import { PluginRegistry } from '../src/infrastructure/plugins/plugin-registry.js'
import { OFFICIAL_PLUGINS_DIR } from '../src/paths.js'

// Plugin manifests (domain/plugin-manifest.ts) and where the cockpit finds
// them (infrastructure/plugins/plugin-registry.ts).

const mcp = { transport: 'stdio', command: 'x-mcp', env: { X_KEY: { secret: 'key' }, X_MODE: 'fast' } }

describe('readManifest', () => {
  it('takes a pane-only community plugin and fills the defaults', () => {
    const result = readManifest({ id: 'clock', name: 'Clock', tier: 'community', parts: { pane: { entry: 'index.html' } } }, 'community')
    expect(result).toMatchObject({ ok: true, manifest: { description: '', defaultEnabled: false } })
  })

  it('keeps server parts away from community plugins; a custom one (a promoted community plugin) may have all parts', () => {
    expect(readManifest({ id: 'x', name: 'X', tier: 'community', parts: { mcp } }, 'community')).toMatchObject({ ok: false })
    expect(readManifest({ id: 'x', name: 'X', tier: 'custom', parts: { pane: { entry: 'index.html' }, mcp } }, 'custom')).toMatchObject({ ok: true })
  })

  it('refuses a plugin claiming another tier than where it was found, or one without parts', () => {
    expect(readManifest({ id: 'x', name: 'X', tier: 'official', parts: { mcp } }, 'custom')).toMatchObject({ ok: false })
    expect(readManifest({ id: 'x', name: 'X', tier: 'official', parts: {} }, 'official')).toMatchObject({ ok: false })
  })

  it('names the secrets an MCP part asks for', () => {
    const result = readManifest({ id: 'x', name: 'X', tier: 'custom', parts: { mcp } }, 'custom')
    if (!result.ok || !result.manifest.parts.mcp) throw new Error('expected a manifest')
    expect(secretsOf(result.manifest.parts.mcp)).toEqual(['key'])
  })
})

describe('sameMcpDefinition', () => {
  const manifest = (over: Record<string, unknown> = {}, part: Record<string, unknown> = {}) => {
    const result = readManifest({ id: 'x', name: 'X', description: 'Looks things up', tier: 'custom', parts: { mcp: { transport: 'stdio', command: 'x-mcp', args: ['--a', '--b'], env: { A: '1', B: { secret: 'B' } }, ...part } }, ...over }, 'custom')
    if (!result.ok) throw new Error(result.reason)
    return result.manifest
  }

  it('is the same when only the key order of env or headers differs', () => {
    expect(sameMcpDefinition(manifest(), manifest({}, { env: { B: { secret: 'B' }, A: '1' } }))).toBe(true)
    const remote = (headers: Record<string, string>) => manifest({ parts: { mcp: { transport: 'http', url: 'https://x.example.com/mcp', headers } } })
    expect(sameMcpDefinition(remote({ P: '1', Q: '2' }), remote({ Q: '2', P: '1' }))).toBe(true)
  })

  it.each([
    ['the order of args', { parts: { mcp: { transport: 'stdio', command: 'x-mcp', args: ['--b', '--a'], env: { A: '1', B: { secret: 'B' } } } } }],
    ['the command', { parts: { mcp: { transport: 'stdio', command: 'y-mcp', args: ['--a', '--b'], env: { A: '1', B: { secret: 'B' } } } } }],
    ['the transport and url', { parts: { mcp: { transport: 'http', url: 'https://x.example.com/mcp', headers: {} } } }],
    ['the name', { name: 'Y' }],
    ['the description', { description: 'Other' }],
  ])('differs in %s', (_what, over) => {
    expect(sameMcpDefinition(manifest(), manifest(over))).toBe(false)
  })

  it('differs when the url or the transport of a remote server differs', () => {
    const remote = (part: Record<string, unknown>) => manifest({ parts: { mcp: { headers: {}, ...part } } })
    expect(sameMcpDefinition(remote({ transport: 'http', url: 'https://x.example.com/a' }), remote({ transport: 'http', url: 'https://x.example.com/b' }))).toBe(false)
    expect(sameMcpDefinition(remote({ transport: 'http', url: 'https://x.example.com/a' }), remote({ transport: 'sse', url: 'https://x.example.com/a' }))).toBe(false)
  })

  it('ignores the sign-in, the tier and the default', () => {
    const signedIn = { ...manifest(), auth: { kind: 'mcp-oauth' as const, scopes: [] }, defaultEnabled: true, tier: 'dev' as const }
    expect(sameMcpDefinition(manifest(), signedIn)).toBe(true)
  })
})

describe('PluginRegistry', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cockpit-plugin-registry-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const official = (id: string, manifest: unknown) => {
    mkdirSync(join(dir, 'official', id), { recursive: true })
    writeFileSync(join(dir, 'official', id, 'plugin.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest))
  }

  it('leaves out a broken manifest or one whose id differs from its folder, and logs it', async () => {
    official('good', { id: 'good', name: 'Good', tier: 'official', parts: { pane: { builtin: 'good' } } })
    official('broken', '{ not json')
    official('other', { id: 'elsewhere', name: 'E', tier: 'official', parts: { pane: { builtin: 'e' } } })
    official('raised', { id: 'raised', name: 'R', tier: 'community', parts: { pane: { builtin: 'r' } } })
    const lines: string[] = []
    const registry = new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'home', 'custom.json'), log: (line) => lines.push(line) })
    expect((await registry.list()).map((m) => m.id)).toEqual(['good'])
    expect(lines).toHaveLength(3)
  })

  it('serialises additions, so two at once both stay', async () => {
    const registry = new PluginRegistry({ officialDir: join(dir, 'none'), customFile: join(dir, 'home', 'custom.json') })
    const results = await Promise.all(['a', 'b'].map((id) => registry.addCustom({ id, name: id, parts: { mcp } })))
    expect(results.every((r) => r.ok)).toBe(true)
    expect((await registry.custom()).map((m) => m.id)).toEqual(['a', 'b'])
  })

  describe('signInThroughCockpit', () => {
    const customFile = () => join(dir, 'home', 'custom.json')
    const registryWith = (input: Record<string, unknown>) => {
      const registry = new PluginRegistry({ officialDir: join(dir, 'none'), customFile: customFile() })
      return { registry, added: registry.addCustom({ id: 'x', name: 'X', parts: { mcp: input } }) }
    }

    it('gives a remote http server without a key of its own the cockpit sign-in, in the answer and in custom.json', async () => {
      const { registry, added } = registryWith({ transport: 'http', url: 'https://docs.example.com/mcp', headers: {} })
      const result = await added
      if (!result.ok) throw new Error('expected a manifest')
      const answer = await registry.signInThroughCockpit(result.manifest)
      expect(answer.signIn).toBe('set')
      expect(answer.manifest.auth).toEqual({ kind: 'mcp-oauth', scopes: [] })
      expect(JSON.parse(readFileSync(customFile(), 'utf8')).plugins[0].auth).toEqual({ kind: 'mcp-oauth', scopes: [] })
    })

    it.each([
      ['a keyed server', { transport: 'http', url: 'https://keyed.example.com/mcp', headers: { Authorization: { secret: 'token' } } }],
      ['a server on this machine', { transport: 'http', url: 'http://localhost:9000/mcp', headers: {} }],
      ['an sse server', { transport: 'sse', url: 'https://events.example.com/sse', headers: {} }],
      ['a stdio server', { transport: 'stdio', command: 'x-mcp' }],
    ])('leaves %s as it is', async (_label, part) => {
      const { registry, added } = registryWith(part)
      const result = await added
      if (!result.ok) throw new Error('expected a manifest')
      const before = readFileSync(customFile(), 'utf8')
      const answer = await registry.signInThroughCockpit(result.manifest)
      expect(answer.signIn).toBe('not-needed')
      expect(answer.manifest).toEqual(result.manifest)
      expect(readFileSync(customFile(), 'utf8')).toBe(before)
    })

    it('says failed when the server needs it but the registry has no custom plugin with that id', async () => {
      const { registry, added } = registryWith({ transport: 'http', url: 'https://docs.example.com/mcp', headers: {} })
      const result = await added
      if (!result.ok) throw new Error('expected a manifest')
      const answer = await registry.signInThroughCockpit({ ...result.manifest, id: 'unknown' })
      expect(answer.signIn).toBe('failed')
      expect(answer.manifest.auth).toBeUndefined()
    })
  })

  it('reads every official plugin the repository ships', async () => {
    const lines: string[] = []
    const registry = new PluginRegistry({ officialDir: OFFICIAL_PLUGINS_DIR, customFile: join(dir, 'custom.json'), log: (line) => lines.push(line) })
    expect((await registry.list()).map((m) => m.id).sort()).toEqual(['brain', 'gmail', 'note', 'repository', 'shell', 'slack', 'time', 'whatsapp', 'worktrees'])
    expect(lines).toEqual([])
  })
})
