import { describe, it, expect } from 'vitest'
import { subscriptionSignInCheck } from '../src/application/sign-in-check.js'
import type { AgentAuth, AgentProvider } from '../src/domain/agent-provider.js'
import type { FolderSet } from '../src/domain/folder-set.js'

// Whether a browser subscription is signed in on this computer (GET /api/providers/:cli/sign-in?subscription=): true or
// false when the CLI said so, null when it could not say, and false without asking when the subscription has no folder.

const folders: FolderSet = { configDirs: { claude: '/subs/sub-rp/claude-config' } }

/** A provider whose CLI answers these; what it was asked is kept. */
function fake(auth: Partial<AgentAuth>) {
  const asked = { signedIn: 0, signInState: 0, account: 0 }
  const provider = {
    id: 'claude',
    label: 'Claude Code',
    auth: {
      signedIn: async () => { asked.signedIn++; return false },
      account: async () => { asked.account++; return { email: 'rp@example.com', plan: 'max' } },
      invalidate: () => {},
      ...auth,
    },
  } as unknown as AgentProvider
  return { provider, asked }
}

describe('a browser subscription\'s sign-in check', () => {
  it('says null when the CLI could not say, without reading the account', async () => {
    const { provider, asked } = fake({ signedIn: async () => false, signInState: async () => null })
    expect(await subscriptionSignInCheck(provider, folders, 'rp@example.com')).toEqual({ signedIn: null, account: null, expected: 'rp@example.com' })
    expect(asked.account).toBe(0)
  })

  it('says signed in with the account the CLI names', async () => {
    const { provider } = fake({ signInState: async () => true })
    expect(await subscriptionSignInCheck(provider, folders, null)).toEqual({ signedIn: true, account: 'rp@example.com', expected: null })
  })

  it('keeps a signed-in answer when the account can\'t be read', async () => {
    const { provider } = fake({ signInState: async () => true, account: async () => { throw new Error('gone') } })
    expect(await subscriptionSignInCheck(provider, folders, null)).toEqual({ signedIn: true, account: null, expected: null })
  })

  it('says not signed in when the CLI says so, without reading the account', async () => {
    const { provider, asked } = fake({ signInState: async () => false })
    expect(await subscriptionSignInCheck(provider, folders, 'rp@example.com')).toEqual({ signedIn: false, account: null, expected: 'rp@example.com' })
    expect(asked.account).toBe(0)
  })

  it('takes signedIn\'s answer from a CLI without signInState', async () => {
    const { provider, asked } = fake({ signedIn: async () => { asked.signedIn++; return true } })
    expect((await subscriptionSignInCheck(provider, folders, null)).signedIn).toBe(true)
    expect(asked.signedIn).toBe(1)
  })

  it('says null when the check itself fails', async () => {
    const { provider } = fake({ signInState: async () => { throw new Error('timed out') } })
    expect((await subscriptionSignInCheck(provider, folders, null)).signedIn).toBeNull()
  })

  it('says not signed in without asking when the subscription has no folder for the CLI', async () => {
    const { provider, asked } = fake({ signInState: async () => { asked.signInState++; return true } })
    expect(await subscriptionSignInCheck(provider, null, 'rp@example.com')).toEqual({ signedIn: false, account: null, expected: 'rp@example.com' })
    expect(await subscriptionSignInCheck(provider, { configDirs: { codex: '/subs/sub-rp/codex-config' } }, null)).toEqual({ signedIn: false, account: null, expected: null })
    expect(asked).toEqual({ signedIn: 0, signInState: 0, account: 0 })
  })
})
