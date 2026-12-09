import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OUTSIDE_STEP, type OutsideOn } from '../src/domain/space-plugins.js'
import { PluginRegistry } from '../src/infrastructure/plugins/plugin-registry.js'
import { PluginStore } from '../src/infrastructure/plugins/plugin-store.js'
import { SpacePluginService, whenSignedIn, type ClaudeSignIn } from '../src/application/space-plugins.js'

// The connector carry waits for a signed-in Claude folder (application/space-plugins.ts whenSignedIn): a signed-out
// folder lists no claude.ai connector, and a carry from it would switch them off for good. The one-time repair
// (repairOutside) switches on again what such a carry missed. Every value here is a placeholder.

const slack: OutsideOn = { name: 'claude.ai Slack', kind: 'connector', url: 'https://mcp.slack.com/mcp' }
const drive: OutsideOn = { name: 'claude.ai Drive', kind: 'connector', url: 'https://drivemcp.googleapis.com/mcp/v1' }
const stripe: OutsideOn = { name: 'plugin:stripe:stripe', kind: 'claude-plugin', url: 'https://mcp.stripe.com' }

let dir: string
let store: PluginStore
let service: SpacePluginService
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cockpit-outside-repair-'))
  store = new PluginStore(join(dir, 'p'))
  service = new SpacePluginService(new PluginRegistry({ officialDir: join(dir, 'official'), customFile: join(dir, 'p', 'custom.json') }), store)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const space = (id: string) => ({ id, agent: 'kira', ownRuntime: false })

describe('the connector carry waits for a signed-in folder', () => {
  it('leaves a space on a signed-out folder pending without asking Claude Code, and carries it once signed in', async () => {
    let signIn: ClaudeSignIn = { kind: 'folder', signedIn: false }
    const asked: string[] = []
    const outside = whenSignedIn(async (s) => { asked.push(s.id); return [slack, stripe] }, async () => signIn)
    expect(await service.carryOutside([space('a')], outside)).toBe(false)
    expect(asked).toEqual([])
    expect((await store.spaces()).spaces.a?.on).toBeUndefined()
    expect((await service.snapshot()).filesFor('a').pendingOff).toEqual([])
    signIn = { kind: 'folder', signedIn: true }
    expect(await service.carryOutside([space('a')], outside)).toBe(true)
    expect((await store.spaces()).spaces.a.on).toEqual([slack, stripe])
  })

  it('carries a space on a token, or on none, from its folder as before, signed in or not', async () => {
    const outside = whenSignedIn(async () => [stripe], async () => ({ kind: 'other' }))
    expect(await service.carryOutside([space('a')], outside)).toBe(true)
    expect((await store.spaces()).spaces.a.on).toEqual([stripe])
  })
})

describe('the one-time repair of a carry from a signed-out folder', () => {
  // The state an older carry left: each space carried from the folder as it was, the step done for the home.
  const carriedBefore = async () => {
    await store.updateSpaces((state) => ({
      ...state,
      spaces: {
        a: { plugins: {}, off: ['claude.ai Drive'], projectOff: [], on: [] },
        b: { plugins: {}, off: [], projectOff: [], on: [slack] },
        c: { plugins: {}, off: [], projectOff: [], on: [] },
      },
      done: [...state.done, OUTSIDE_STEP],
    }))
  }

  it('switches on what a space without a connector lacks, honours its off list, says so once per space, and runs once', async () => {
    await carriedBefore()
    const asked: string[] = []
    const outside = async (s: { id: string }) => { asked.push(s.id); return [slack, drive, stripe] }
    const first = await service.repairOutside([space('a'), space('b')], outside)
    expect(first.done).toBe(true)
    // A space with a connector on its list is not asked.
    expect(asked).toEqual(['a'])
    const state = await store.spaces()
    expect(state.spaces.a.on).toEqual([slack, stripe])
    expect(state.spaces.b.on).toEqual([slack])
    // The space outside the repair set is untouched.
    expect(state.spaces.c.on).toEqual([])
    expect(first.repaired).toEqual([{ spaceId: 'a', servers: ['claude.ai Slack', 'plugin:stripe:stripe'] }])
    expect((await service.snapshot()).filesFor('a').outsideOn).toEqual([slack, stripe])
    // Once: a switch afterwards stays, and Claude Code is not asked again.
    await service.setOutside('a', slack, false)
    asked.length = 0
    const again = await service.repairOutside([space('a'), space('b')], outside)
    expect(again).toEqual({ done: true, repaired: [] })
    expect(asked).toEqual([])
    expect((await store.spaces()).spaces.a.on).toEqual([stripe])
  })

  it('waits while the folder is signed out, and repairs once it is signed in', async () => {
    await carriedBefore()
    let signIn: ClaudeSignIn = { kind: 'folder', signedIn: false }
    const outside = whenSignedIn(async () => [slack], async () => signIn)
    expect(await service.repairOutside([space('a')], outside)).toEqual({ done: false, repaired: [] })
    expect((await store.spaces()).spaces.a.on).toEqual([])
    signIn = { kind: 'folder', signedIn: true }
    const repaired = await service.repairOutside([space('a')], outside)
    expect(repaired.done).toBe(true)
    expect((await store.spaces()).spaces.a.on).toEqual([slack])
  })

  it('tells nothing for a space that had nothing missing', async () => {
    await carriedBefore()
    const repaired = await service.repairOutside([space('c')], async () => [])
    expect(repaired).toEqual({ done: true, repaired: [] })
  })
})
