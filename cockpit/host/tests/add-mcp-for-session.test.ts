import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PluginManifest } from '../src/domain/plugin-manifest.js'
import { addMcpForSession } from '../src/application/add-mcp-for-session.js'
import { SpacePluginService } from '../src/application/space-plugins.js'
import { PluginRegistry } from '../src/infrastructure/plugins/plugin-registry.js'
import { PluginStore } from '../src/infrastructure/plugins/plugin-store.js'

// An agent adds an MCP server for its own space, from its session: the server is on in that space at once, the user is
// not asked first, a secret never reaches custom.json. Every value here is a placeholder.

let dir: string
let registry: PluginRegistry
let store: PluginStore
let service: SpacePluginService
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cockpit-add-mcp-'))
  registry = new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'p', 'custom.json') })
  store = new PluginStore(join(dir, 'p'))
  service = new SpacePluginService(registry, store, { RELAY: 'http://127.0.0.1:4317/mcp-relay' })
  await service.adoptSpace('a', 'main')
  await service.adoptSpace('b', 'main')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const caller = { spaceId: 'a', spaceName: 'Work', agent: 'kira', sessionId: 's1' }
const add = (input: Record<string, unknown>, who = caller) => addMcpForSession({ registry, service }, who, input, () => new Date('2026-12-09T10:00:00Z'))

describe('addMcpForSession', () => {
  it('adds a local server, on in the caller\'s space only, and says when it loads', async () => {
    const answer = await add({ name: 'Lookup Tool', command: 'lookup-mcp', args: ['--fast'], env: { MODE: 'fast' } })
    expect(answer).toEqual({ text: 'Added and on in Work. It loads in sessions started from now on.', isError: false })
    const manifest = await registry.get('lookup-tool')
    expect(manifest).toMatchObject({ tier: 'custom', name: 'Lookup Tool', parts: { mcp: { transport: 'stdio', command: 'lookup-mcp', args: ['--fast'], env: { MODE: 'fast' } } } })
    expect(await service.enabled('a', 'lookup-tool')).toBe(true)
    expect(await service.enabled('b', 'lookup-tool')).toBe(false)
    expect(Object.keys((await service.snapshot()).filesFor('a').mcpServers)).toEqual(['lookup-tool'])
    expect((await service.snapshot()).filesFor('b').mcpServers).toEqual({})
  })

  it('takes the space from the caller, never from the input', async () => {
    await add({ name: 'Lookup', command: 'lookup-mcp', space: 'b', spaceId: 'b' })
    expect(await service.enabled('a', 'lookup')).toBe(true)
    expect(await service.enabled('b', 'lookup')).toBe(false)
    await add({ name: 'Other', command: 'other-mcp' }, { ...caller, spaceId: 'b', spaceName: 'Home' })
    expect(await service.enabled('b', 'other')).toBe(true)
    expect(await service.enabled('a', 'other')).toBe(false)
  })

  it('records which agent added it from which session, and when', async () => {
    await add({ name: 'Lookup', command: 'lookup-mcp' })
    expect((await store.spaces()).addedBy).toEqual({ lookup: { agent: 'kira', sessionId: 's1', at: '2026-12-09T10:00:00.000Z' } })
  })

  it('forgets who added a plugin once it is removed', async () => {
    await add({ name: 'Lookup', command: 'lookup-mcp' })
    await registry.removeCustom('lookup')
    await service.forget('lookup')
    expect((await store.spaces()).addedBy).toEqual({})
  })

  it('keeps a secret out of custom.json: the manifest names it, a sign-in holds it, the space uses that sign-in', async () => {
    const answer = await add({ name: 'Lookup', command: 'lookup-mcp', env: { API_KEY: 'sk-placeholder-123', MODE: 'fast' }, secrets: ['API_KEY'] })
    expect(answer.isError).toBe(false)
    const custom = readFileSync(join(dir, 'p', 'custom.json'), 'utf8')
    expect(custom).not.toContain('sk-placeholder-123')
    expect(JSON.parse(custom).plugins[0].parts.mcp.env).toEqual({ API_KEY: { secret: 'API_KEY' }, MODE: 'fast' })
    const [connection] = await service.connections()
    expect(connection).toMatchObject({ plugin: 'lookup', label: 'Lookup', values: { API_KEY: 'sk-placeholder-123' } })
    if (process.platform !== 'win32') expect(statSync(join(dir, 'p', 'connections.json')).mode & 0o777).toBe(0o600)
    expect((await store.spaces()).spaces.a?.plugins.lookup?.connections).toEqual([connection?.id])
    expect((await service.snapshot()).filesFor('a').mcpServers.lookup).toMatchObject({ type: 'stdio', env: { API_KEY: 'sk-placeholder-123', MODE: 'fast' } })
  })

  it('gives a remote server the cockpit\'s own sign-in, and tells the agent the user signs in', async () => {
    const answer = await add({ name: 'Docs', url: 'https://docs.example.com/mcp' })
    expect(answer).toEqual({ text: 'Added and on in Work. It loads in sessions started from now on. It is a remote server: the user signs in under Settings › EML Plugins.', isError: false })
    expect((await registry.get('docs'))?.auth).toEqual({ kind: 'mcp-oauth', scopes: [] })
    expect(await service.enabled('a', 'docs')).toBe(true)
    expect(await service.enabled('b', 'docs')).toBe(false)
  })

  it('takes a remote server that brings its own key as it is: a header secret is kept in a sign-in, no cockpit sign-in is asked', async () => {
    const answer = await add({ name: 'Keyed', url: 'https://keyed.example.com/mcp', headers: { Authorization: 'Bearer placeholder-token' }, secrets: ['Authorization'] })
    expect(answer).toEqual({ text: 'Added and on in Work. It loads in sessions started from now on.', isError: false })
    const manifest = await registry.get('keyed')
    expect(manifest?.auth).toBeUndefined()
    expect(readFileSync(join(dir, 'p', 'custom.json'), 'utf8')).not.toContain('placeholder-token')
    expect((await service.connections())[0]?.values.Authorization).toBe('Bearer placeholder-token')
  })

  it('refuses what cannot be added, says why, and changes nothing', async () => {
    const refused = async (input: Record<string, unknown>, code: string) => {
      const answer = await add(input)
      expect(answer.isError).toBe(true)
      expect(answer.text).toMatch(/^Not added: /)
      expect(answer.text).toContain(` ${code}: `)
      return answer.text
    }
    expect(await refused({ command: 'x-mcp' }, 'BAD_INPUT')).toContain('name')
    expect(await refused({ name: 'Both', command: 'x-mcp', url: 'https://x.example.com/mcp' }, 'BAD_INPUT')).toContain('command or a url')
    expect(await refused({ name: 'Neither' }, 'BAD_INPUT')).toContain('command or a url')
    expect(await refused({ name: '!!!', command: 'x-mcp' }, 'BAD_INPUT')).toContain('name')
    expect(await refused({ name: 'Missing', command: 'x-mcp', secrets: ['NOPE'] }, 'BAD_INPUT')).toContain('NOPE')
    expect(await refused({ name: 'Bad', url: 'not a url' }, 'BAD_INPUT')).toContain('url')
    await add({ name: 'Taken', command: 'x-mcp' })
    expect(await refused({ name: 'Taken', command: 'other-mcp' }, 'ID_TAKEN')).toContain('taken')
    expect((await registry.custom()).map((m) => m.id)).toEqual(['taken'])
    expect(await service.connections()).toEqual([])
  })

  it('refuses a malformed args, env, headers or secrets, and an unusable secret list, changing nothing', async () => {
    const refusals: Array<[Record<string, unknown>, string]> = [
      [{ name: 'A', command: 'x-mcp', args: 'not-a-list' }, 'args is a list of strings'],
      [{ name: 'A', command: 'x-mcp', args: ['ok', 3] }, 'args is a list of strings'],
      [{ name: 'A', command: 'x-mcp', env: { MODE: 3 } }, 'env maps names to strings'],
      [{ name: 'A', command: 'x-mcp', env: ['MODE'] }, 'env maps names to strings'],
      [{ name: 'A', url: 'https://a.example.com/mcp', headers: { Authorization: 3 } }, 'headers maps names to strings'],
      [{ name: 'A', url: 'https://a.example.com/mcp', headers: null }, 'headers maps names to strings'],
      [{ name: 'A', command: 'x-mcp', secrets: 'API_KEY' }, 'secrets is a list'],
      [{ name: 'A', command: 'x-mcp', secrets: [1] }, 'secrets is a list'],
    ]
    for (const [input, why] of refusals) {
      const answer = await add(input)
      expect(answer.isError).toBe(true)
      expect(answer.text).toContain(why)
      expect(answer.text).toContain(' BAD_INPUT: ')
    }
    expect(await registry.custom()).toEqual([])
  })

  it('refuses an input that does not apply to the chosen kind, naming the field, instead of dropping it', async () => {
    const refusals: Array<[Record<string, unknown>, string]> = [
      [{ name: 'A', url: 'https://a.example.com/mcp', env: { MODE: 'fast' } }, 'env'],
      [{ name: 'A', url: 'https://a.example.com/mcp', args: ['--fast'] }, 'args'],
      [{ name: 'A', command: 'x-mcp', headers: { Authorization: 'Bearer placeholder' } }, 'headers'],
      [{ name: 'A', command: 'x-mcp', transport: 'sse' }, 'transport'],
    ]
    for (const [input, field] of refusals) {
      const answer = await add(input)
      expect(answer.isError).toBe(true)
      expect(answer.text).toMatch(/^Not added: /)
      expect(answer.text).toContain(field)
      expect(answer.text).toContain(' BAD_INPUT: ')
    }
    expect(await registry.custom()).toEqual([])
    expect(await service.connections()).toEqual([])
  })

  it('names a secret that sits in the other kind\'s map in the refusal', async () => {
    const answer = await add({ name: 'A', url: 'https://a.example.com/mcp', env: { API_KEY: 'sk-placeholder-123' }, secrets: ['API_KEY'] })
    expect(answer.isError).toBe(true)
    expect(answer.text).toContain('env')
    expect(answer.text).toContain(' BAD_INPUT: ')
    expect(await registry.custom()).toEqual([])
  })

  it('takes empty leftovers of the other kind as nothing given', async () => {
    expect((await add({ name: 'A', url: 'https://a.example.com/mcp', env: {}, args: [] })).isError).toBe(false)
    expect((await add({ name: 'B', command: 'x-mcp', headers: {}, args: [] })).isError).toBe(false)
  })

  it('adds a remote server on the sse transport when asked, and on http otherwise', async () => {
    expect((await add({ name: 'Events', url: 'https://events.example.com/sse', transport: 'sse' })).isError).toBe(false)
    expect((await add({ name: 'Plain', url: 'https://plain.example.com/mcp', transport: 'websocket' })).isError).toBe(false)
    expect((await registry.get('events'))?.parts.mcp).toMatchObject({ transport: 'sse', url: 'https://events.example.com/sse' })
    expect((await registry.get('plain'))?.parts.mcp).toMatchObject({ transport: 'http' })
  })

  describe('a failure after the server was added', () => {
    const nothingLeft = async (id: string) => {
      expect(await registry.get(id)).toBeNull()
      expect(await service.connections()).toEqual([])
      expect((await store.spaces()).addedBy).toEqual({})
      expect(await service.enabled('a', id)).toBe(false)
    }
    const withService = (over: Partial<Pick<SpacePluginService, 'saveConnection' | 'setPlugin' | 'recordAddedBy' | 'forget'>>) => ({
      saveConnection: service.saveConnection.bind(service),
      setPlugin: service.setPlugin.bind(service),
      recordAddedBy: service.recordAddedBy.bind(service),
      forget: service.forget.bind(service),
      enabled: service.enabled.bind(service),
      addedBy: service.addedBy.bind(service),
      ...over,
    })
    const addWith = (over: Parameters<typeof withService>[0], input: Record<string, unknown>) => addMcpForSession({ registry, service: withService(over) }, caller, input, () => new Date('2026-12-09T10:00:00Z'))

    it('takes the server and its sign-in back when the space refuses to switch it on', async () => {
      const answer = await addWith({ setPlugin: async () => ({ ok: false, reason: 'no room in this space' }) }, { name: 'Lookup', command: 'lookup-mcp', env: { API_KEY: 'sk-placeholder-123' }, secrets: ['API_KEY'] })
      expect(answer).toEqual({ text: 'Not added: no room in this space. REFUSED: do not call again; tell the user.', isError: true })
      await nothingLeft('lookup')
    })

    it('takes the server back when the cockpit sign-in could not be set on a remote server', async () => {
      const failing = {
        get: registry.get.bind(registry),
        addCustom: registry.addCustom.bind(registry),
        removeCustom: registry.removeCustom.bind(registry),
        signInThroughCockpit: async (manifest: PluginManifest) => ({ signIn: 'failed' as const, manifest }),
      }
      const answer = await addMcpForSession({ registry: failing, service: withService({}) }, caller, { name: 'Docs', url: 'https://docs.example.com/mcp' }, () => new Date('2026-12-09T10:00:00Z'))
      expect(answer.isError).toBe(true)
      expect(answer.text).toMatch(/^Not added: .*sign-in/)
      expect(answer.text).toContain(' WRITE_FAILED: ')
      await nothingLeft('docs')
    })

    it('takes the server back when keeping its sign-in fails', async () => {
      const answer = await addWith({ saveConnection: async () => { throw new Error('disk full') } }, { name: 'Lookup', command: 'lookup-mcp', env: { API_KEY: 'sk-placeholder-123' }, secrets: ['API_KEY'] })
      expect(answer).toEqual({ text: 'Not added: disk full. WRITE_FAILED: nothing was kept; calling again with the same input may help.', isError: true })
      await nothingLeft('lookup')
    })

    describe('when the cleanup itself fails', () => {
      const ran: string[] = []
      beforeEach(() => { ran.length = 0 })
      const withRegistry = (removeCustom: (id: string) => Promise<boolean>) => ({
        get: registry.get.bind(registry),
        addCustom: registry.addCustom.bind(registry),
        signInThroughCockpit: registry.signInThroughCockpit.bind(registry),
        removeCustom: async (id: string) => { ran.push('removeCustom'); return removeCustom(id) },
      })
      const lost = async (): Promise<never> => { throw new Error('custom.json is locked') }
      const failingSetPlugin = async () => ({ ok: false as const, reason: 'no room in this space' })
      const tryAdd = (ports: Parameters<typeof addMcpForSession>[0]) => addMcpForSession(ports, caller, { name: 'Lookup', command: 'lookup-mcp' }, () => new Date('2026-12-09T10:00:00Z'))
      const incomplete = 'Not added: no room in this space; the cleanup is incomplete, so lookup may be left half added. CLEANUP_INCOMPLETE: do not call again; tell the user the plugin id so it can be removed under Settings › EML Plugins.'

      it('still forgets the plugin in the spaces when removing it from the registry fails, and says what is left', async () => {
        const answer = await tryAdd({ registry: withRegistry(lost), service: withService({ setPlugin: failingSetPlugin, forget: async (id) => { ran.push('forget'); await service.forget(id) } }) })
        expect(ran).toEqual(['removeCustom', 'forget'])
        expect(answer.isError).toBe(true)
        expect(answer.text).toBe(incomplete)
        expect((await store.spaces()).addedBy).toEqual({})
      })

      it('still removes the plugin from the registry when forgetting it fails', async () => {
        const answer = await tryAdd({ registry: withRegistry((id) => registry.removeCustom(id)), service: withService({ setPlugin: failingSetPlugin, forget: async () => { ran.push('forget'); throw new Error('spaces.json is locked') } }) })
        expect(ran).toEqual(['removeCustom', 'forget'])
        expect(answer.text).toBe(incomplete)
        expect(await registry.get('lookup')).toBeNull()
      })

      it('runs both steps and names the plugin when both fail', async () => {
        const answer = await tryAdd({ registry: withRegistry(lost), service: withService({ setPlugin: failingSetPlugin, forget: async () => { ran.push('forget'); throw new Error('spaces.json is locked') } }) })
        expect(ran).toEqual(['removeCustom', 'forget'])
        expect(answer.text).toBe(incomplete)
      })

      it('says the cleanup is incomplete also for a failure that is not the space refusing', async () => {
        const answer = await tryAdd({ registry: withRegistry(lost), service: withService({ recordAddedBy: async () => { throw new Error('store closed') } }) })
        expect(answer.text).toBe('Not added: store closed; the cleanup is incomplete, so lookup may be left half added. CLEANUP_INCOMPLETE: do not call again; tell the user the plugin id so it can be removed under Settings › EML Plugins.')
      })

      it('does not put a secret in the answer', async () => {
        const answer = await addMcpForSession({ registry: withRegistry(lost), service: withService({ setPlugin: failingSetPlugin }) }, caller, { name: 'Lookup', command: 'lookup-mcp', env: { API_KEY: 'sk-placeholder-123' }, secrets: ['API_KEY'] })
        expect(answer.text).not.toContain('sk-placeholder-123')
      })
    })

    it('notes who added it right after the plugin was kept, before anything else can fail', async () => {
      let notedWhenSaving: unknown = null
      const answer = await addWith({ saveConnection: async () => { notedWhenSaving = await service.addedBy('lookup'); throw new Error('disk full') } }, { name: 'Lookup', command: 'lookup-mcp', env: { API_KEY: 'sk-placeholder-123' }, secrets: ['API_KEY'] })
      expect(notedWhenSaving).toEqual({ agent: 'kira', sessionId: 's1', at: '2026-12-09T10:00:00.000Z' })
      expect(answer.text).toContain(' WRITE_FAILED: ')
      await nothingLeft('lookup')
    })

    describe('a crash between the add and switching it on', () => {
      const crash = async (): Promise<never> => { throw new Error('process died') }
      const crashed = async () => {
        const answer = await addMcpForSession(
          { registry: { get: registry.get.bind(registry), addCustom: registry.addCustom.bind(registry), signInThroughCockpit: registry.signInThroughCockpit.bind(registry), removeCustom: crash }, service: withService({ setPlugin: crash, forget: crash }) },
          caller, { name: 'Lookup', command: 'lookup-mcp' }, () => new Date('2026-12-09T10:00:00Z'),
        )
        expect(answer.text).toContain(' CLEANUP_INCOMPLETE: ')
      }

      it('leaves the plugin with its addedBy, never without', async () => {
        await crashed()
        expect(await registry.get('lookup')).not.toBeNull()
        expect((await store.spaces()).addedBy).toEqual({ lookup: { agent: 'kira', sessionId: 's1', at: '2026-12-09T10:00:00.000Z' } })
        expect(await service.enabled('a', 'lookup')).toBe(false)
      })

      it('is REFUSED for the same session with the same definition, and leaves it off: the cockpit cannot tell a crash from the user switching it off', async () => {
        await crashed()
        const answer = await add({ name: 'Lookup', command: 'lookup-mcp' })
        expect(answer.isError).toBe(true)
        expect(answer.text).toContain(' REFUSED: ')
        expect(answer.text).toContain('Lookup was added by this session')
        expect(await service.enabled('a', 'lookup')).toBe(false)
      })

      it('is ID_TAKEN for another session', async () => {
        await crashed()
        const answer = await add({ name: 'Lookup', command: 'lookup-mcp' }, { ...caller, sessionId: 's2' })
        expect(answer.text).toContain(' ID_TAKEN: ')
      })
    })

    it('takes the server back when noting who added it fails after it was switched on', async () => {
      const answer = await addWith({ recordAddedBy: async () => { throw new Error('store closed') } }, { name: 'Lookup', command: 'lookup-mcp' })
      expect(answer.isError).toBe(true)
      expect(answer.text).toContain(' WRITE_FAILED: ')
      await nothingLeft('lookup')
      expect((await service.snapshot()).filesFor('a').mcpServers).toEqual({})
    })
  })

  it('answers a write that rejects with WRITE_FAILED and leaves nothing', async () => {
    const failing = {
      get: registry.get.bind(registry),
      addCustom: async () => { throw new Error('read-only file system') },
      signInThroughCockpit: registry.signInThroughCockpit.bind(registry),
      removeCustom: registry.removeCustom.bind(registry),
    }
    const answer = await addMcpForSession({ registry: failing, service }, caller, { name: 'Lookup', command: 'lookup-mcp' }, () => new Date('2026-12-09T10:00:00Z'))
    expect(answer).toEqual({ text: 'Not added: read-only file system. WRITE_FAILED: nothing was kept; calling again with the same input may help.', isError: true })
    expect(await registry.custom()).toEqual([])
    expect((await store.spaces()).addedBy).toEqual({})
  })

  it('answers every refusal as "Not added: <why>. <CODE>: <hint>."', async () => {
    const shape = /^Not added: .+\. (BAD_INPUT|ID_TAKEN|REFUSED|WRITE_FAILED|CLEANUP_INCOMPLETE): .+\.$/
    await add({ name: 'Taken', command: 'x-mcp' })
    const answers = [
      await add({ command: 'x-mcp' }),
      await add({ name: 'Bad', url: 'not a url' }),
      await add({ name: 'Taken', command: 'other-mcp' }),
    ]
    for (const answer of answers) {
      expect(answer.isError).toBe(true)
      expect(answer.text).toMatch(shape)
    }
  })

  describe('the same call again from the same session', () => {
    const noWrite = async (): Promise<never> => { throw new Error('a retry wrote') }
    const readOnly = () => ({
      registry: { get: registry.get.bind(registry), addCustom: noWrite, signInThroughCockpit: noWrite, removeCustom: noWrite },
      service: { saveConnection: noWrite, setPlugin: noWrite, recordAddedBy: noWrite, forget: noWrite, enabled: service.enabled.bind(service), addedBy: service.addedBy.bind(service) },
    })
    const custom = () => readFileSync(join(dir, 'p', 'custom.json'), 'utf8')

    it('answers success and changes nothing', async () => {
      const first = { name: 'Lookup', command: 'lookup-mcp', args: ['--fast'] }
      await add(first)
      const bytes = custom()
      const addedBy = (await store.spaces()).addedBy
      const answer = await addMcpForSession({ registry, service }, caller, { ...first }, () => new Date('2026-12-09T11:00:00Z'))
      expect(answer.isError).toBe(false)
      expect(answer.text).toBe('Already added by this session and on in Work: nothing was changed. It loads in sessions started from now on.')
      expect(custom()).toBe(bytes)
      expect((await store.spaces()).addedBy).toEqual(addedBy)
    })

    it('saves no second connection for a secret', async () => {
      const input = { name: 'Lookup', command: 'lookup-mcp', env: { API_KEY: 'sk-placeholder-123' }, secrets: ['API_KEY'] }
      await add(input)
      const answer = await add(input)
      expect(answer.isError).toBe(false)
      expect(answer.text).toMatch(/^Already added/)
      expect(await service.connections()).toHaveLength(1)
    })

    it('repeats the sign-in sentence for a remote server', async () => {
      await add({ name: 'Docs', url: 'https://docs.example.com/mcp' })
      const answer = await add({ name: 'Docs', url: 'https://docs.example.com/mcp' })
      expect(answer).toEqual({ text: 'Already added by this session and on in Work: nothing was changed. It loads in sessions started from now on. It is a remote server: the user signs in under Settings › EML Plugins.', isError: false })
    })

    it('does not write anything on the retry', async () => {
      await add({ name: 'Lookup', command: 'lookup-mcp' })
      const answer = await addMcpForSession(readOnly(), caller, { name: 'Lookup', command: 'lookup-mcp' })
      expect(answer.isError).toBe(false)
      expect(answer.text).toMatch(/^Already added/)
    })

    it('answers ID_TAKEN for another definition under the same name', async () => {
      await add({ name: 'Lookup', command: 'lookup-mcp' })
      const answer = await add({ name: 'Lookup', command: 'lookup-mcp', args: ['--other'] })
      expect(answer.isError).toBe(true)
      expect(answer.text).toContain(' ID_TAKEN: ')
    })

    it('answers REFUSED when the user switched it off since, and leaves it off', async () => {
      await add({ name: 'Lookup', command: 'lookup-mcp' })
      await service.setPlugin('a', 'lookup', false)
      const answer = await add({ name: 'Lookup', command: 'lookup-mcp' })
      expect(answer.isError).toBe(true)
      expect(answer.text).toMatch(/^Not added: .*is off in Work: .*REFUSED: /)
      expect(await service.enabled('a', 'lookup')).toBe(false)
    })
  })

  describe('calls that overlap', () => {
    const input = { name: 'Lookup', command: 'lookup-mcp', env: { API_KEY: 'sk-placeholder-123' }, secrets: ['API_KEY'] }

    it('answers both of two calls started together from the same session with success, and keeps one plugin, one sign-in, one addedBy', async () => {
      const [first, second] = await Promise.all([add(input), add({ ...input })])
      expect(first.isError).toBe(false)
      expect(second.isError).toBe(false)
      expect((await registry.custom()).map((m) => m.id)).toEqual(['lookup'])
      expect(await service.connections()).toHaveLength(1)
      expect(Object.keys((await store.spaces()).addedBy)).toEqual(['lookup'])
      expect([first.text, second.text].filter((text) => text.startsWith('Already added'))).toHaveLength(1)
    })

    it('lets exactly one of two parallel calls from different sessions add it; the other gets ID_TAKEN', async () => {
      const answers = await Promise.all([add(input), add({ ...input }, { ...caller, sessionId: 's2' })])
      expect(answers.filter((a) => !a.isError)).toHaveLength(1)
      const refused = answers.filter((a) => a.isError)
      expect(refused).toHaveLength(1)
      expect(refused[0]?.text).toContain(' ID_TAKEN: ')
      expect((await registry.custom()).map((m) => m.id)).toEqual(['lookup'])
    })

    it('does not let a failing first call poison the second', async () => {
      let calls = 0
      const flaky = { ...registry, get: registry.get.bind(registry), removeCustom: registry.removeCustom.bind(registry), signInThroughCockpit: registry.signInThroughCockpit.bind(registry), addCustom: async (manifest: Parameters<PluginRegistry['addCustom']>[0]) => { if (++calls === 1) throw new Error('read-only file system'); return registry.addCustom(manifest) } }
      const run = () => addMcpForSession({ registry: flaky, service }, caller, { name: 'Lookup', command: 'lookup-mcp' }, () => new Date('2026-12-09T10:00:00Z'))
      const [first, second] = await Promise.all([run(), run()])
      expect(first.text).toContain(' WRITE_FAILED: ')
      expect(second).toEqual({ text: 'Added and on in Work. It loads in sessions started from now on.', isError: false })
    })

    it('re-reads the stored plugin when the add finds the id taken, and converges for the same session', async () => {
      let reads = 0
      const racing = {
        get: async (id: string) => { reads++; return reads === 1 ? null : registry.get(id) },
        addCustom: registry.addCustom.bind(registry),
        signInThroughCockpit: registry.signInThroughCockpit.bind(registry),
        removeCustom: registry.removeCustom.bind(registry),
      }
      await add({ name: 'Lookup', command: 'lookup-mcp' })
      const answer = await addMcpForSession({ registry: racing, service }, caller, { name: 'Lookup', command: 'lookup-mcp' })
      expect(answer.isError).toBe(false)
      expect(answer.text).toMatch(/^Already added/)
    })
  })

  describe('a read that fails', () => {
    const boom = async (): Promise<never> => { throw new Error('store unreadable') }
    const ports = (over: { get?: () => Promise<never>; addedBy?: () => Promise<never>; enabled?: () => Promise<never> }) => ({
      registry: { get: over.get ?? registry.get.bind(registry), addCustom: registry.addCustom.bind(registry), signInThroughCockpit: registry.signInThroughCockpit.bind(registry), removeCustom: registry.removeCustom.bind(registry) },
      service: { saveConnection: service.saveConnection.bind(service), setPlugin: service.setPlugin.bind(service), recordAddedBy: service.recordAddedBy.bind(service), forget: service.forget.bind(service), enabled: over.enabled ?? service.enabled.bind(service), addedBy: over.addedBy ?? service.addedBy.bind(service) },
    })
    const lookup = { name: 'Lookup', command: 'lookup-mcp' }

    it('answers WRITE_FAILED when the registry read rejects', async () => {
      const answer = await addMcpForSession(ports({ get: boom }), caller, lookup)
      expect(answer).toEqual({ text: 'Not added: store unreadable. WRITE_FAILED: nothing was kept; calling again with the same input may help.', isError: true })
    })

    it('answers WRITE_FAILED when addedBy or enabled rejects on a stored plugin', async () => {
      await add(lookup)
      for (const over of [{ addedBy: boom }, { enabled: boom }]) {
        const answer = await addMcpForSession(ports(over), caller, lookup)
        expect(answer.isError).toBe(true)
        expect(answer.text).toContain(' WRITE_FAILED: ')
      }
    })
  })

  it('answers ID_TAKEN to another session with the same definition, and to a plugin nobody\'s agent added', async () => {
    await add({ name: 'Lookup', command: 'lookup-mcp' })
    const other = await add({ name: 'Lookup', command: 'lookup-mcp' }, { ...caller, sessionId: 's2' })
    expect(other.isError).toBe(true)
    expect(other.text).toContain(' ID_TAKEN: ')
    await registry.addCustom({ id: 'by-user', name: 'By user', parts: { mcp: { transport: 'stdio', command: 'x-mcp' } } })
    const user = await add({ name: 'By user', command: 'x-mcp' })
    expect(user.isError).toBe(true)
    expect(user.text).toContain(' ID_TAKEN: ')
  })

  it('names a plugin by its name in lower case, with dashes', async () => {
    expect((await add({ name: 'My  Mail_Server 2', command: 'x-mcp' })).isError).toBe(false)
    expect((await registry.custom()).map((m) => m.id)).toEqual(['my-mail-server-2'])
  })
})
