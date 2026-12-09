import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrainSpace } from '../src/brain-space.js'
import type { AgentCredential, SessionSpace } from '../src/domain/agent-provider.js'
import { OutsideServers, outsideServersPerSpace } from '../src/infrastructure/plugins/outside-servers.js'
import { catalogueSpaceOf, claudeSideOf, outsideOfFolder } from '../src/outside-host.js'

// One reader of Claude Code's own servers per Claude config folder for the whole host, and the one word for how a
// space's Claude Code signs in. Every value here is a placeholder.

// A space on its agent's own runtime, signed in to its Claude folder as the credential says.
const ownSpace = (credential: AgentCredential | null, claude: string | null = '/agent/claude') => ({
  runtime: { kind: 'own', configDirs: claude ? { claude } : {}, credential: () => credential } as unknown as BrainSpace['runtime'],
})
const unbound = { runtime: { kind: 'unbound', configDirs: {}, problem: () => 'no agent' } as unknown as BrainSpace['runtime'] }

describe('outsideOfFolder', () => {
  const onRuntime = (claude: string): Pick<SessionSpace, 'runtime'> => ({ runtime: { configDirs: { claude } } as unknown as SessionSpace['runtime'] })

  it('is one reader per Claude folder, whoever asks', () => {
    const first = outsideOfFolder(onRuntime('/folders/one'))
    expect(outsideOfFolder(onRuntime('/folders/one'))).toBe(first)
    expect(outsideOfFolder(onRuntime('/folders/two'))).not.toBe(first)
  })

  it('reads none for a space without a Claude folder: there is no home folder to fall back on', () => {
    expect(outsideOfFolder({ runtime: null })).toBeNull()
    expect(outsideOfFolder({ runtime: { configDirs: {} } as unknown as SessionSpace['runtime'] })).toBeNull()
  })
})

describe('claudeSideOf', () => {
  const account = (loggedIn: boolean, email: string | null = null) => async () => ({ loggedIn, authMethod: null, subscriptionType: null, email })

  it('reads the sign-in of the folder a space on a browser sign-in runs in', async () => {
    expect(await claudeSideOf(ownSpace({ kind: 'own' }), undefined, account(true, 'me@example.com'))).toEqual({ kind: 'account', signedIn: true, label: 'me@example.com' })
    expect(await claudeSideOf(ownSpace({ kind: 'own' }), undefined, account(false))).toEqual({ kind: 'account', signedIn: false, label: null })
  })

  it('counts Claude Code as signed out when it cannot be asked', async () => {
    expect(await claudeSideOf(ownSpace({ kind: 'own' }), undefined, async () => null)).toEqual({ kind: 'account', signedIn: false, label: null })
  })

  it('is none for a space without an agent of its own runtime, or without a Claude folder', async () => {
    const never = async () => { throw new Error('not asked') }
    expect(await claudeSideOf(unbound, undefined, never)).toEqual({ kind: 'none' })
    expect(await claudeSideOf(ownSpace({ kind: 'own' }, null), undefined, never)).toEqual({ kind: 'none' })
  })

  it('is a token, an API or none for a space on a subscription, without asking Claude Code', async () => {
    const never = async () => { throw new Error('not asked') }
    expect(await claudeSideOf(ownSpace({ kind: 'token', token: 'placeholder' }), undefined, never)).toEqual({ kind: 'token' })
    expect(await claudeSideOf(ownSpace({ kind: 'api', baseUrl: 'https://api.example.com', model: 'm', apiKey: null }), undefined, never)).toEqual({ kind: 'api' })
    expect(await claudeSideOf(ownSpace(null), undefined, never)).toEqual({ kind: 'none' })
  })

  it('reads the folder it is given in place of the runtime\'s own (one the runtime migration moved)', async () => {
    const asked: string[] = []
    await claudeSideOf(ownSpace({ kind: 'own' }), '/renamed', async (folder) => { asked.push(folder); return null })
    expect(asked).toEqual(['/renamed'])
  })
})

describe('catalogueSpaceOf', () => {
  // A Claude folder with a `claude mcp list` that names the cockpit's own server and one of the user's, and a local-scope
  // server in .claude.json for one project.
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cockpit-outside-host-'))
    writeFileSync(join(dir, 'mcp'), "console.log('eml_brain: http://127.0.0.1:4317/mcp (HTTP) - ✓ Connected'); console.log('github: github-mcp - ✓ Connected'); console.log('claude.ai Slack: https://mcp.slack.com/mcp (HTTP) - ✓ Connected')")
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ projects: {
      '/work/shop': { mcpServers: { db: { command: 'db-mcp', args: ['--password', 'local-secret'] } } },
      '/work/nobody': { mcpServers: { notes: { command: 'notes-mcp' } } },
    } }))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const brainSpace = (id: string, projects: string[], claude: string | null = dir): BrainSpace => ({
    id,
    mcpToken: 't',
    agent: 'atlas',
    files: { mcpConfig: '/m.json', settings: '/s.json', emlConfig: '/e' },
    runtime: { kind: 'own', id: 'atlas', configDirs: claude ? { claude } : {}, credential: () => ({ kind: 'own' }) },
    registry: { list: () => projects.map((path) => ({ projectId: path, path })) },
  } as unknown as BrainSpace)
  // Node stands in for Claude Code: it runs the folder's file `mcp` as `mcp list`.
  const readers = outsideServersPerSpace((configDir) => new OutsideServers({ bin: process.execPath, configDir }))
  const account = { folderOf: readers, readAccount: async () => ({ loggedIn: true, authMethod: null, subscriptionType: null, email: 'me@example.com' }) }
  const origin = 'http://127.0.0.1:4317'

  it('reads the folder its sessions run in, once, without the cockpit\'s own servers', async () => {
    const shop = brainSpace('a', ['/work/shop'])
    const space = await catalogueSpaceOf(shop, [shop], origin, account)
    expect(space.claude).toEqual({ kind: 'account', signedIn: true, label: 'me@example.com' })
    expect(await space.folder.known()).toEqual([
      { name: 'github', kind: 'claude-server', command: 'github-mcp' },
      { name: 'claude.ai Slack', kind: 'connector', url: 'https://mcp.slack.com/mcp' },
    ])
    expect(space.folder.peek()?.map((s) => s.name)).toEqual(['github', 'claude.ai Slack'])
    expect(space.folder.checkedAt).not.toBeNull()
    space.folder.forget()
    expect(space.folder.peek()).toBeNull()
  })

  it('shares the reader with every space on the folder', async () => {
    const a = brainSpace('a', ['/work/shop'])
    const b = brainSpace('b', [])
    const [first, second] = await Promise.all([catalogueSpaceOf(a, [a, b], origin, account), catalogueSpaceOf(b, [a, b], origin, account)])
    await first.folder.known()
    expect(second.folder.peek()).not.toBeNull()
  })

  it('gives a space the local servers of its own projects, and one no space works in to every space on the folder', async () => {
    const a = brainSpace('a', ['/work/shop'])
    const b = brainSpace('b', [])
    const forA = await catalogueSpaceOf(a, [a, b], origin, account)
    const forB = await catalogueSpaceOf(b, [a, b], origin, account)
    expect(forA.local().map((s) => s.name).sort()).toEqual(['db', 'notes'])
    expect(forB.local().map((s) => s.name)).toEqual(['notes'])
    expect(JSON.stringify(forA.local())).not.toContain('local-secret')
  })

  it('reads nothing of Claude Code\'s own for a space without a Claude folder', async () => {
    const bare = brainSpace('c', ['/work/shop'], null)
    const space = await catalogueSpaceOf(bare, [bare], origin, account)
    expect(space.claude).toEqual({ kind: 'none' })
    expect(await space.folder.known()).toEqual([])
    expect(space.local()).toEqual([])
  })
})
