import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { SetupTokenSignIn, plainText, type TokenTerminal } from '../src/infrastructure/providers/claude/setup-token.js'

// A Claude Code subscription signed in once: the host drives `claude setup-token` in a pseudo-terminal, hands the
// pasted code to it and holds the token it prints until the page names the subscription; never anywhere else.

const TOKEN = `sk-ant-oat01-${'c'.repeat(90)}`
const URL = 'https://claude.ai/oauth/authorize?code=true&client_id=x&state=y'

function fakeTerminal(script: { onCode: (code: string) => string | string[] | null; exitAfterToken?: boolean }) {
  let data: (chunk: string) => void = () => undefined
  let exit: (e: { exitCode: number }) => void = () => undefined
  const seen: { args: string[]; env: Record<string, string>; typed: string[]; killed: boolean } = { args: [], env: {}, typed: [], killed: false }
  let typed = ''
  const terminal: TokenTerminal = {
    onData: (l) => { data = l },
    onExit: (l) => { exit = l },
    write(chunk) {
      seen.typed.push(chunk)
      if (chunk !== '\r') { typed += chunk; return }
      const answer = script.onCode(typed)
      // An answer in parts comes as the pseudo-terminal hands it over: one chunk at a time.
      const parts = answer === null ? [] : Array.isArray(answer) ? answer : [answer]
      parts.forEach((part, i) => setTimeout(() => data(part), 1 + i * 5))
      setTimeout(() => {
        if (parts.length === 0 || script.exitAfterToken) exit({ exitCode: parts.length ? 0 : 1 })
      }, 2 + parts.length * 5)
    },
    kill() { seen.killed = true; setTimeout(() => exit({ exitCode: 0 }), 1) },
  }
  const spawn = (_bin: string, args: string[], env: Record<string, string>) => {
    seen.args = args
    seen.env = env
    setTimeout(() => data(`\x1b[2JWelcome\r\nBrowser didn't open? Use the URL below\r\n\x1b]8;id=1;${URL}\x07${URL}\x1b]8;;\x07\r\nPaste code here if prompted >`), 1)
    return terminal
  }
  return { spawn, seen }
}

describe('a Claude Code subscription signed in once', () => {
  it('shows the link, types the pasted code and holds the printed token, with the name Claude Code suggests', async () => {
    const kept: string[] = []
    const { spawn, seen } = fakeTerminal({ onCode: (code) => (code === 'abc#123' ? `\x1b[32m✓ Long-lived authentication token created\x1b[0m\r\n${TOKEN}\r\n` : null) })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async (token) => { kept.push(token); return 'Claude Max · a@example.com' } })
    const attempt = await signIn.start()
    expect(attempt).toMatchObject({ state: 'waiting', url: URL, takesCode: true, suggestedName: null })
    expect(seen.args).toEqual(['setup-token'])
    const folder = seen.env.CLAUDE_CONFIG_DIR
    expect(existsSync(folder)).toBe(true)
    const done = await signIn.submitCode(attempt.id, ' abc#123 ')
    expect(done).toMatchObject({ state: 'done', suggestedName: 'Claude Max · a@example.com', error: null })
    expect(JSON.stringify(done)).not.toContain(TOKEN)
    expect(kept).toEqual([TOKEN])
    // Handed out once, to the subscription made of it.
    expect(signIn.take('other')).toBeNull()
    expect(signIn.take(attempt.id)).toBe(TOKEN)
    expect(signIn.take(attempt.id)).toBeNull()
    expect(seen.typed).toEqual(['abc#123', '\r'])
    expect(seen.killed).toBe(true)
    // The scratch folder goes with the attempt.
    expect(existsSync(folder)).toBe(false)
  })

  it('says why when Claude Code refuses the code, without a token', async () => {
    const { spawn } = fakeTerminal({ onCode: () => null })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null })
    const attempt = await signIn.start()
    const failed = await signIn.submitCode(attempt.id, 'wrong')
    expect(failed.state).toBe('failed')
    expect(failed.error).toBeTruthy()
  })

  it('refuses a code that is not one line, and can be cancelled', async () => {
    const { spawn } = fakeTerminal({ onCode: () => null })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null })
    const attempt = await signIn.start()
    await expect(signIn.submitCode(attempt.id, 'a b')).rejects.toThrow('one line')
    expect(await signIn.cancel(attempt.id)).toMatchObject({ state: 'cancelled' })
    expect(signIn.read(attempt.id)).toMatchObject({ state: 'cancelled' })
  })

  it('takes a token that comes in two chunks whole, not the part before the cut', async () => {
    const { spawn } = fakeTerminal({ onCode: () => [`✓ created\r\n${TOKEN.slice(0, 40)}`, `${TOKEN.slice(40)}\r\n`] })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null })
    const attempt = await signIn.start()
    expect(await signIn.submitCode(attempt.id, 'abc')).toMatchObject({ state: 'done' })
    expect(signIn.take(attempt.id)).toBe(TOKEN)
  })

  it('takes a token printed last, when Claude Code ends right after it', async () => {
    const { spawn } = fakeTerminal({ onCode: () => [TOKEN], exitAfterToken: true })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null })
    const attempt = await signIn.start()
    expect(await signIn.submitCode(attempt.id, 'abc')).toMatchObject({ state: 'done' })
    expect(signIn.take(attempt.id)).toBe(TOKEN)
  })

  it('drops a held token when the sign-in is cancelled after it', async () => {
    const { spawn } = fakeTerminal({ onCode: () => `${TOKEN}\r\n` })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null })
    const attempt = await signIn.start()
    expect(await signIn.submitCode(attempt.id, 'abc')).toMatchObject({ state: 'done', suggestedName: null })
    await signIn.cancel(attempt.id)
    expect(signIn.take(attempt.id)).toBeNull()
  })

  it('never shows the token in what it says', () => {
    expect(plainText(`\x1b[1mtoken: ${TOKEN}\x1b[0m`)).toBe('token: …')
  })
})
