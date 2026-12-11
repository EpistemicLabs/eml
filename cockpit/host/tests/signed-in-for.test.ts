import { describe, it, expect } from 'vitest'
import { launchProblem, refreshSignIns, signInProblem, signedInFor, watchSignIns } from '../src/brain-space.js'
import { unboundSpaceRuntime } from '../src/agent-runtime.js'
import type { AgentCredential, AgentProvider } from '../src/domain/agent-provider.js'
import type { FolderSet } from '../src/domain/folder-set.js'
import type { OwnSpaceRuntime } from '../src/agent-runtime.js'

// Whether a CLI can talk to its model in a space: on what its agent's record names, not only on a folder's sign-in.
// The sign-in asked for is the one in the agent's own folders; a space without an agent of its own runtime is never signed in.

const asked: FolderSet[] = []
const provider = (signedIn: boolean) => ({ id: 'claude', label: 'Claude Code', auth: { signedIn: async (folders: FolderSet) => { asked.push(folders); return signedIn } } }) as unknown as AgentProvider
const own = (credential: AgentCredential | null): OwnSpaceRuntime => ({
  kind: 'own', id: 'atlas', record: null, configDirs: { claude: '/a/claude' }, tempDir: '/a/tmp', chrome: false,
  credential: () => credential, problem: () => null, setProblem: () => {},
})

describe('signed in for a space', () => {
  it('is on a subscription or an API its agent names, without a folder sign-in', async () => {
    expect(await signedInFor({ runtime: own({ kind: 'token', token: 't' }) }, provider(false))).toBe(true)
    expect(await signedInFor({ runtime: own({ kind: 'api', baseUrl: 'https://h', model: 'm', apiKey: null }) }, provider(false))).toBe(true)
  })

  it('is not on nothing, and on its own sign-in only when its own folder is signed in', async () => {
    expect(await signedInFor({ runtime: own(null) }, provider(true))).toBe(false)
    asked.length = 0
    expect(await signedInFor({ runtime: own({ kind: 'own' }) }, provider(true))).toBe(true)
    expect(await signedInFor({ runtime: own({ kind: 'own' }) }, provider(false))).toBe(false)
    expect(asked.map((folders) => folders.configDirs)).toEqual([{ claude: '/a/claude' }, { claude: '/a/claude' }])
  })

  it('is never on a space without an agent of its own runtime, and asks no folder', async () => {
    asked.length = 0
    expect(await signedInFor({ runtime: unboundSpaceRuntime(() => 'none bound') }, provider(true))).toBe(false)
    expect(asked).toEqual([])
  })
})

describe('a start in a space its agent is not signed in for', () => {
  const store = { get: (id: string) => (id === 'sub-rp' ? { cli: 'claude' as const, kind: 'signin' as const, name: 'Lasse rpvibat' } : undefined) }
  const use = { claude: 'sub-rp', codex: null, qwen: null }

  it('is refused with the sign-in to the browser sign-in the space runs on, and where to do it', async () => {
    expect(await signInProblem({ runtime: own({ kind: 'own' }), use }, provider(false), store))
      .toBe('Sign in to Lasse rpvibat for this space in Settings › Subscriptions & APIs.')
  })

  it('is not refused once signed in', async () => {
    expect(await signInProblem({ runtime: own({ kind: 'own' }), use }, provider(true), store)).toBeNull()
  })

  it('says the CLI is not signed in where the space names no browser sign-in', async () => {
    expect(await signInProblem({ runtime: own({ kind: 'own' }), use: undefined }, provider(false), store))
      .toBe('Claude Code is not signed in for this space. Sign in in Settings › Subscriptions & APIs.')
  })
})

describe('every start in a space on a browser sign-in', () => {
  // A browser sign-in the space names: its agent's folder for it holds the sign-in (credential own).
  const store = { get: (id: string) => (id === 'sub-rp' ? { name: 'Lasse rpvibat' } : undefined) }
  const use = { claude: 'sub-rp', codex: null, qwen: null }
  const SENTENCE = 'Sign in to Lasse rpvibat for this space in Settings › Subscriptions & APIs.'
  const space = (folder: string) => ({ switching: false, use, runtime: { ...own({ kind: 'own' }), configDirs: { claude: folder } } })

  it('lets a start through while the host does not know yet, and asks the CLI in the background', async () => {
    const s = space('/never-checked')
    const asked: unknown[] = []
    const cli = { ...provider(true), auth: { ...provider(true).auth, invalidate: () => {}, signedIn: async (folders: FolderSet) => { asked.push(folders); return true } } } as unknown as AgentProvider
    watchSignIns({ get: () => cli })
    expect(launchProblem(s, 'claude', store)).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(asked).toHaveLength(1)
  })

  it('refuses only on a definite "not signed in", and lets through once signed in', async () => {
    const s = space('/rp-folder')
    await signedInFor(s, provider(false))
    expect(launchProblem(s, 'claude', store)).toBe(SENTENCE)
    await signedInFor(s, provider(true))
    expect(launchProblem(s, 'claude', store)).toBeNull()
  })

  it('keeps the last known answer when a check fails (a timeout, the CLI updating or missing)', async () => {
    const failing = { id: 'claude', label: 'Claude Code', auth: { signedIn: async () => false, signInState: async () => null, invalidate: () => {} } } as unknown as AgentProvider
    const out = space('/known-out')
    await signedInFor(out, provider(false))
    expect(await signedInFor(out, failing)).toBe(false)
    expect(launchProblem(out, 'claude', store)).toBe(SENTENCE)
    const signedIn = space('/known-in')
    await signedInFor(signedIn, provider(true))
    await signedInFor(signedIn, failing)
    expect(launchProblem(signedIn, 'claude', store)).toBeNull()
    // Never known, and the check failed: still unknown, so a start goes ahead.
    const never = space('/failed-first')
    await signedInFor(never, failing)
    expect(launchProblem(never, 'claude', store)).toBeNull()
  })

  it('asks the CLI afresh on a refresh, forgetting its cached answer first', async () => {
    const s = space('/refresh-folder')
    const forgotten: unknown[] = []
    const cli = { ...provider(true), auth: { ...provider(true).auth, invalidate: (folders: unknown) => { forgotten.push(folders) } } } as unknown as AgentProvider
    await refreshSignIns([s], { get: () => cli })
    expect(forgotten).toHaveLength(1)
    expect(launchProblem(s, 'claude', store)).toBeNull()
  })

  it('leaves a setup-token, an API and a space without a choice alone', () => {
    expect(launchProblem({ switching: false, use, runtime: own({ kind: 'token', token: 't' }) }, 'claude', store)).toBeNull()
    expect(launchProblem({ switching: false, use: undefined, runtime: own({ kind: 'own' }) }, 'claude', store)).toBeNull()
  })
})
