import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { claudeTokenProfile, tokenAuthStatus } from '../src/infrastructure/providers/claude/login.js'

// Who a Claude Code token belongs to, for the name the add form suggests: first what Claude Code itself says with the
// token set in a scratch folder (`claude auth status --json`), else Anthropic's profile; null when neither says.

const TOKEN = `sk-ant-oat01-${'d'.repeat(40)}`

describe('who a Claude Code token belongs to', () => {
  it('asks Claude Code in a scratch folder with only the token and a bare environment, and removes the folder', async () => {
    const seen: { args: string[]; env: Record<string, string> }[] = []
    const status = await tokenAuthStatus(TOKEN, async (args, env) => {
      seen.push({ args, env })
      expect(existsSync(env.CLAUDE_CONFIG_DIR)).toBe(true)
      return JSON.stringify({ loggedIn: true, authMethod: 'oauth_token', email: 'a@example.com', subscriptionType: 'max' })
    }, { PATH: '/bin', HOME: '/h', CLAUDE_CODE_SESSION_ID: 'x', COCKPIT_SPAWN_TOKEN: 'y', ANTHROPIC_API_KEY: 'z' })
    expect(status).toEqual({ email: 'a@example.com', plan: 'max' })
    expect(seen[0].args).toEqual(['auth', 'status', '--json'])
    expect(seen[0].env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN)
    expect(Object.keys(seen[0].env).sort()).toEqual(['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'DISABLE_AUTOUPDATER', 'HOME', 'PATH'])
    expect(existsSync(seen[0].env.CLAUDE_CONFIG_DIR)).toBe(false)
  })

  it('reads nothing from Claude Code that names neither plan nor email, or says something else', async () => {
    expect(await tokenAuthStatus(TOKEN, async () => JSON.stringify({ loggedIn: true, authMethod: 'oauth_token' }))).toBeNull()
    expect(await tokenAuthStatus(TOKEN, async () => 'not json')).toBeNull()
    expect(await tokenAuthStatus(TOKEN, async () => { throw new Error('missing') })).toBeNull()
  })

  it('takes Claude Code\'s word first, else Anthropic\'s profile, else none', async () => {
    const profile = (body: unknown, ok = true) => (async () => new Response(JSON.stringify(body), { status: ok ? 200 : 403 })) as unknown as typeof fetch
    expect(await claudeTokenProfile(TOKEN, { status: async () => ({ email: 'a@example.com', plan: 'pro' }), fetcher: profile({}, false) })).toEqual({ email: 'a@example.com', plan: 'pro' })
    expect(await claudeTokenProfile(TOKEN, { status: async () => null, fetcher: profile({ account: { email_address: 'b@example.com', has_claude_max: true } }) })).toEqual({ email: 'b@example.com', plan: 'max' })
    expect(await claudeTokenProfile(TOKEN, { status: async () => null, fetcher: profile({}, false) })).toBeNull()
  })
})
