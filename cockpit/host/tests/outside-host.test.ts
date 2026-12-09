import { describe, it, expect } from 'vitest'
import type { BrainSpace } from '../src/brain-space.js'
import type { AgentCredential, SessionSpace } from '../src/domain/agent-provider.js'
import type { SessionLogin } from '../src/domain/login.js'
import { claudeSideOf, outsideOfFolder } from '../src/outside-host.js'

// One reader of Claude Code's own servers per Claude config folder for the whole host, and the one word for how a
// space's Claude Code signs in. Every value here is a placeholder.

const login = (claude: string): SessionLogin => ({ id: 'home', label: 'Home', configDirs: { claude, codex: '/c', qwen: '/q' } })
const homeSpace = (claude: string) => ({ login: login(claude), runtime: { kind: 'home' } as BrainSpace['runtime'] })
const ownSpace = (credential: AgentCredential | null, claude = '/agent/claude') => ({
  login: login('/login/claude'),
  runtime: { kind: 'own', configDirs: { claude }, credential: () => credential } as unknown as BrainSpace['runtime'],
})

describe('outsideOfFolder', () => {
  const onLogin = (claude: string): Pick<SessionSpace, 'login' | 'runtime'> => ({ login: login(claude) })
  const onRuntime = (claude: string): Pick<SessionSpace, 'login' | 'runtime'> => ({
    login: login('/login/claude'),
    runtime: { configDirs: { claude } } as unknown as SessionSpace['runtime'],
  })

  it('is one reader per Claude folder, whoever asks', () => {
    const first = outsideOfFolder(onLogin('/folders/one'))
    expect(outsideOfFolder(onLogin('/folders/one'))).toBe(first)
    expect(outsideOfFolder(onLogin('/folders/two'))).not.toBe(first)
  })

  it('reads an agent runtime from the folder it keeps', () => {
    expect(outsideOfFolder(onRuntime('/folders/agent'))).toBe(outsideOfFolder(onLogin('/folders/agent')))
  })
})

describe('claudeSideOf', () => {
  const account = (loggedIn: boolean, email: string | null = null) => async () => ({ loggedIn, authMethod: null, subscriptionType: null, email })

  it('reads the sign-in of the folder for a space on its own sign-in', async () => {
    expect(await claudeSideOf(homeSpace('/f'), undefined, account(true, 'me@example.com'))).toEqual({ kind: 'account', signedIn: true, label: 'me@example.com' })
    expect(await claudeSideOf(ownSpace({ kind: 'own' }), undefined, account(false))).toEqual({ kind: 'account', signedIn: false, label: null })
  })

  it('counts Claude Code as signed out when it cannot be asked', async () => {
    expect(await claudeSideOf(homeSpace('/f'), undefined, async () => null)).toEqual({ kind: 'account', signedIn: false, label: null })
  })

  it('is a token, an API or none for a space on a subscription, without asking Claude Code', async () => {
    const never = async () => { throw new Error('not asked') }
    expect(await claudeSideOf(ownSpace({ kind: 'token', token: 'placeholder' }), undefined, never)).toEqual({ kind: 'token' })
    expect(await claudeSideOf(ownSpace({ kind: 'api', baseUrl: 'https://api.example.com', model: 'm', apiKey: null }), undefined, never)).toEqual({ kind: 'api' })
    expect(await claudeSideOf(ownSpace(null), undefined, never)).toEqual({ kind: 'none' })
  })

  it('reads the login it is given in place of the space\'s own', async () => {
    const asked: string[] = []
    await claudeSideOf(homeSpace('/f'), login('/renamed'), async (folder) => { asked.push(folder); return null })
    expect(asked).toEqual(['/renamed'])
  })
})
