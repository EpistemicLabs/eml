import { describe, it, expect } from 'vitest'
import { signedInFor } from '../src/brain-space.js'
import { homeSpaceRuntime } from '../src/agent-runtime.js'
import type { AgentCredential, AgentProvider } from '../src/domain/agent-provider.js'
import type { OwnSpaceRuntime } from '../src/agent-runtime.js'

// Whether a CLI can talk to its model in a space: on what its agent's record names, not only on a folder's sign-in.

const login = { id: 'home', label: 'Home', configDirs: { claude: '/l/claude', codex: '/l/codex', qwen: '/l/qwen' } }
const provider = (signedIn: boolean) => ({ id: 'claude', auth: { signedIn: async () => signedIn } }) as unknown as AgentProvider
const own = (credential: AgentCredential | null): OwnSpaceRuntime => ({
  kind: 'own', id: 'atlas', record: null, configDirs: { claude: '/a/claude' }, tempDir: '/a/tmp', chrome: false,
  credential: () => credential, problem: () => null, setProblem: () => {},
})

describe('signed in for a space', () => {
  it('is on a subscription or an API its agent names, without a folder sign-in', async () => {
    expect(await signedInFor({ login, runtime: own({ kind: 'token', token: 't' }) }, provider(false))).toBe(true)
    expect(await signedInFor({ login, runtime: own({ kind: 'api', baseUrl: 'https://h', model: 'm', apiKey: null }) }, provider(false))).toBe(true)
  })

  it('is not on nothing, and on its own sign-in only when the folder is signed in', async () => {
    expect(await signedInFor({ login, runtime: own(null) }, provider(true))).toBe(false)
    expect(await signedInFor({ login, runtime: own({ kind: 'own' }) }, provider(true))).toBe(true)
    expect(await signedInFor({ login, runtime: own({ kind: 'own' }) }, provider(false))).toBe(false)
    expect(await signedInFor({ login, runtime: homeSpaceRuntime({ login, loginProblem: null }) }, provider(true))).toBe(true)
  })
})
