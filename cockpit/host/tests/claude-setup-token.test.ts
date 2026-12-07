import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { SetupTokenSignIn, plainText, type TokenTerminal } from '../src/infrastructure/providers/claude/setup-token.js'

// A Claude Code subscription signed in once: the host drives `claude setup-token` in a pseudo-terminal, hands the
// pasted code to it and keeps the token it prints as a subscription, never anywhere else.

const TOKEN = `sk-ant-oat01-${'c'.repeat(90)}`
const URL = 'https://claude.ai/oauth/authorize?code=true&client_id=x&state=y'

function fakeTerminal(script: { onCode: (code: string) => string | null; exitAfterToken?: boolean }) {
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
      setTimeout(() => {
        if (answer) data(answer)
        if (!answer || script.exitAfterToken) exit({ exitCode: answer ? 0 : 1 })
      }, 1)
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
  it('shows the link, types the pasted code and keeps the printed token as a subscription', async () => {
    const kept: string[] = []
    const { spawn, seen } = fakeTerminal({ onCode: (code) => (code === 'abc#123' ? `\x1b[32m✓ Long-lived authentication token created\x1b[0m\r\n${TOKEN}\r\n` : null) })
    const signIn = new SetupTokenSignIn({ spawn, onToken: async (token) => { kept.push(token); return 'sub-aaaaaa' } })
    const attempt = await signIn.start()
    expect(attempt).toMatchObject({ state: 'waiting', url: URL, takesCode: true, subscriptionId: null })
    expect(seen.args).toEqual(['setup-token'])
    const folder = seen.env.CLAUDE_CONFIG_DIR
    expect(existsSync(folder)).toBe(true)
    const done = await signIn.submitCode(attempt.id, ' abc#123 ')
    expect(done).toMatchObject({ state: 'done', subscriptionId: 'sub-aaaaaa', error: null })
    expect(JSON.stringify(done)).not.toContain(TOKEN)
    expect(kept).toEqual([TOKEN])
    expect(seen.typed).toEqual(['abc#123', '\r'])
    expect(seen.killed).toBe(true)
    // The scratch folder goes with the attempt.
    expect(existsSync(folder)).toBe(false)
  })

  it('says why when Claude Code refuses the code, without a token', async () => {
    const { spawn } = fakeTerminal({ onCode: () => null })
    const signIn = new SetupTokenSignIn({ spawn, onToken: async () => 'sub-x' })
    const attempt = await signIn.start()
    const failed = await signIn.submitCode(attempt.id, 'wrong')
    expect(failed.state).toBe('failed')
    expect(failed.error).toBeTruthy()
  })

  it('refuses a code that is not one line, and can be cancelled', async () => {
    const { spawn } = fakeTerminal({ onCode: () => null })
    const signIn = new SetupTokenSignIn({ spawn, onToken: async () => 'sub-x' })
    const attempt = await signIn.start()
    await expect(signIn.submitCode(attempt.id, 'a b')).rejects.toThrow('one line')
    expect(await signIn.cancel(attempt.id)).toMatchObject({ state: 'cancelled' })
    expect(signIn.read(attempt.id)).toMatchObject({ state: 'cancelled' })
  })

  it('never shows the token in what it says', () => {
    expect(plainText(`\x1b[1mtoken: ${TOKEN}\x1b[0m`)).toBe('token: …')
  })
})
