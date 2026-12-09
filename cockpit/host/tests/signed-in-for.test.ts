import { describe, it, expect } from 'vitest'
import { signedInFor } from '../src/brain-space.js'
import { unboundSpaceRuntime } from '../src/agent-runtime.js'
import type { AgentCredential, AgentProvider } from '../src/domain/agent-provider.js'
import type { FolderSet } from '../src/domain/folder-set.js'
import type { OwnSpaceRuntime } from '../src/agent-runtime.js'

// Whether a CLI can talk to its model in a space: on what its agent's record names, not only on a folder's sign-in.
// The sign-in asked for is the one in the agent's own folders; a space without an agent of its own runtime is never signed in.

const asked: FolderSet[] = []
const provider = (signedIn: boolean) => ({ id: 'claude', auth: { signedIn: async (folders: FolderSet) => { asked.push(folders); return signedIn } } }) as unknown as AgentProvider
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
