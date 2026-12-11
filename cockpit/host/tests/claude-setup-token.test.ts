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
    // Held for the subscription made of it, until that is made.
    expect(signIn.heldToken('other')).toBeNull()
    expect(signIn.heldToken(attempt.id)).toBe(TOKEN)
    expect(signIn.heldToken(attempt.id)).toBe(TOKEN)
    signIn.dropToken(attempt.id)
    expect(signIn.heldToken(attempt.id)).toBeNull()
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

  it('says why a sign-in failed without the code Claude Code echoed on its prompt line, also in the log', async () => {
    const lines: string[] = []
    const { spawn } = fakeTerminal({ onCode: (code) => [`Paste code here if prompted > ${code}\r\n`], exitAfterToken: true })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null, log: (line) => { lines.push(line) } })
    const attempt = await signIn.start()
    const failed = await signIn.submitCode(attempt.id, 'fake-code-echoed')
    expect(failed.state).toBe('failed')
    expect(failed.error).toMatch(/Paste code here if prompted > …$/)
    expect(failed.error).not.toContain('fake-code-echoed')
    expect(lines.some((line) => / failed /.test(line))).toBe(true)
    for (const line of lines) expect(line).not.toContain('fake-code-echoed')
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
    expect(signIn.heldToken(attempt.id)).toBe(TOKEN)
  })

  it('takes a token printed last, when Claude Code ends right after it', async () => {
    const { spawn } = fakeTerminal({ onCode: () => [TOKEN], exitAfterToken: true })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null })
    const attempt = await signIn.start()
    expect(await signIn.submitCode(attempt.id, 'abc')).toMatchObject({ state: 'done' })
    expect(signIn.heldToken(attempt.id)).toBe(TOKEN)
  })

  it('holds no token for a sign-in cancelled while its name was being found', async () => {
    const { spawn } = fakeTerminal({ onCode: () => `${TOKEN}\r\n` })
    let answer: (name: string | null) => void = () => undefined
    const signIn = new SetupTokenSignIn({ spawn, nameFor: () => new Promise((resolve) => { answer = resolve }) })
    const attempt = await signIn.start()
    const submitted = signIn.submitCode(attempt.id, 'abc')
    for (let i = 0; i < 100 && signIn.read(attempt.id)?.state !== 'checking'; i++) await new Promise((r) => setTimeout(r, 5))
    await new Promise((r) => setTimeout(r, 20))
    await signIn.cancel(attempt.id)
    answer('Claude Max · a@example.com')
    await submitted
    expect(signIn.heldToken(attempt.id)).toBeNull()
    expect(signIn.read(attempt.id)?.state).toBe('cancelled')
  })

  it('drops a held token when the sign-in is cancelled after it', async () => {
    const { spawn } = fakeTerminal({ onCode: () => `${TOKEN}\r\n` })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null })
    const attempt = await signIn.start()
    expect(await signIn.submitCode(attempt.id, 'abc')).toMatchObject({ state: 'done', suggestedName: null })
    await signIn.cancel(attempt.id)
    expect(signIn.heldToken(attempt.id)).toBeNull()
  })

  it('never shows the token in what it says', () => {
    expect(plainText(`\x1b[1mtoken: ${TOKEN}\x1b[0m`)).toBe('token: …')
  })
})

/** A Claude Code that does as told: shows its link or not, ends on a kill or not, and records what it was sent. */
function scriptedTerminal(script: { showUrl?: boolean; exitOnKill?: boolean; exitAfterMs?: number }) {
  const runs: Array<{ folder: string; kills: Array<string | undefined>; exit: () => void }> = []
  const spawn = (_bin: string, _args: string[], env: Record<string, string>) => {
    let data: (chunk: string) => void = () => undefined
    let onExit: (e: { exitCode: number }) => void = () => undefined
    let over = false
    const exit = () => { if (!over) { over = true; onExit({ exitCode: 1 }) } }
    const run = { folder: env.CLAUDE_CONFIG_DIR, kills: [] as Array<string | undefined>, exit }
    runs.push(run)
    const terminal: TokenTerminal = {
      onData: (l) => { data = l },
      onExit: (l) => { onExit = l },
      write: () => undefined,
      kill(signal) { run.kills.push(signal); if (script.exitOnKill !== false || signal === 'SIGKILL') setTimeout(exit, 1) },
    }
    if (script.showUrl !== false) setTimeout(() => data(`Use the URL below\r\n${URL}\r\nPaste code here if prompted >`), 1)
    if (script.exitAfterMs !== undefined) setTimeout(exit, script.exitAfterMs)
    return terminal
  }
  return { spawn, runs }
}

/** The outcome a log line names: `[sign-in] <id> <target> <outcome> …`. */
const outcome = (line: string) => line.split(' ')[3]
const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5)) }

describe('a setup-token sign-in that does not go through', () => {
  it('says so when Claude Code shows no link in time, and removes its scratch folder', async () => {
    const { spawn, runs } = scriptedTerminal({ showUrl: false })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null, urlTimeoutMs: 20 })
    await expect(signIn.start()).rejects.toThrow('did not show a sign-in link')
    await until(() => !existsSync(runs[0].folder))
    expect(existsSync(runs[0].folder)).toBe(false)
  })

  it('says so when Claude Code ends before its link, and removes its scratch folder', async () => {
    const { spawn, runs } = scriptedTerminal({ showUrl: false, exitAfterMs: 5 })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null })
    await expect(signIn.start()).rejects.toThrow('ended before it showed a sign-in link')
    await until(() => !existsSync(runs[0].folder))
    expect(existsSync(runs[0].folder)).toBe(false)
  })

  it('fails when no token comes in time after the code, and removes its scratch folder', async () => {
    const { spawn, runs } = scriptedTerminal({})
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null, codeTimeoutMs: 20 })
    const attempt = await signIn.start()
    const failed = await signIn.submitCode(attempt.id, 'abc')
    expect(failed.state).toBe('failed')
    expect(existsSync(runs[0].folder)).toBe(false)
  })

  it('ends a sign-in left open too long, and says why', async () => {
    const { spawn, runs } = scriptedTerminal({})
    const lines: string[] = []
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null, attemptTtlMs: 20, log: (line) => { lines.push(line) } })
    const attempt = await signIn.start()
    await until(() => signIn.read(attempt.id)?.state === 'cancelled' && !existsSync(runs[0].folder))
    expect(signIn.read(attempt.id)).toMatchObject({ state: 'cancelled', error: 'This sign-in was open for more than 10 minutes.' })
    expect(existsSync(runs[0].folder)).toBe(false)
    expect(lines.map(outcome)).toEqual(['started', 'expired'])
  })

  it('a new start ends the open one: its id reads null, and the log says it was replaced', async () => {
    const { spawn } = scriptedTerminal({})
    const lines: string[] = []
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null, log: (line) => { lines.push(line) } })
    const first = await signIn.start()
    const second = await signIn.start()
    expect(signIn.read(first.id)).toBeNull()
    expect(signIn.read(second.id)?.state).toBe('waiting')
    await expect(signIn.submitCode(first.id, 'abc')).rejects.toThrow('no longer open')
    expect(lines.filter((line) => line.includes(first.id.slice(0, 8))).map(outcome)).toEqual(['started', 'replaced'])
    await signIn.cancel(second.id)
  })

  it('logs one line when a sign-in starts and one when it ends, never the link, the code or the token', async () => {
    const lines: string[] = []
    const log = (line: string) => { lines.push(line) }
    const good = fakeTerminal({ onCode: () => `${TOKEN}\r\n` })
    const done = new SetupTokenSignIn({ spawn: good.spawn, nameFor: async () => null, log })
    const doneAttempt = await done.start()
    await done.submitCode(doneAttempt.id, 'fake-code-done')
    const bad = fakeTerminal({ onCode: () => null })
    const failed = new SetupTokenSignIn({ spawn: bad.spawn, nameFor: async () => null, log })
    const failedAttempt = await failed.start()
    await failed.submitCode(failedAttempt.id, 'fake-code-failed')
    const open = scriptedTerminal({})
    const cancelled = new SetupTokenSignIn({ spawn: open.spawn, nameFor: async () => null, log })
    const cancelledAttempt = await cancelled.start()
    await cancelled.cancel(cancelledAttempt.id)
    const silent = scriptedTerminal({ showUrl: false })
    await expect(new SetupTokenSignIn({ spawn: silent.spawn, nameFor: async () => null, urlTimeoutMs: 20, log }).start()).rejects.toThrow()
    await until(() => lines.some((line) => outcome(line) === 'no-link'))
    const of = (id: string) => lines.filter((line) => line.includes(id.slice(0, 8)))
    expect(of(doneAttempt.id).map(outcome)).toEqual(['started', 'done'])
    expect(of(failedAttempt.id).map(outcome)).toEqual(['started', 'failed'])
    expect(of(cancelledAttempt.id).map(outcome)).toEqual(['started', 'cancelled'])
    expect(lines.map(outcome).filter((o) => o === 'no-link')).toHaveLength(1)
    expect(new Set(lines.map((line) => line.split(' ')[2]))).toEqual(new Set(['subscription']))
    for (const line of lines) {
      expect(line.startsWith('[sign-in] ')).toBe(true)
      expect(line).not.toContain('fake-code')
      expect(line).not.toContain('https://')
      expect(line).not.toContain('sk-ant-')
    }
  })

  it('ends a sign-in still waiting for its link when another starts', async () => {
    const { spawn, runs } = scriptedTerminal({ showUrl: false })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null })
    const first = signIn.start()
    const firstFailed = expect(first).rejects.toThrow()
    await until(() => runs.length === 1)
    const second = signIn.start()
    await firstFailed
    expect(runs[0].kills.length).toBeGreaterThan(0)
    expect(existsSync(runs[0].folder)).toBe(false)
    runs[1].exit()
    await expect(second).rejects.toThrow()
  })

  it('stops waiting for a Claude Code that does not end on cancel, and kills it hard', async () => {
    const { spawn, runs } = scriptedTerminal({ exitOnKill: false })
    const signIn = new SetupTokenSignIn({ spawn, nameFor: async () => null, killWaitMs: 20 })
    const attempt = await signIn.start()
    expect(await signIn.cancel(attempt.id)).toMatchObject({ state: 'cancelled' })
    expect(runs[0].kills).toEqual([undefined, 'SIGKILL'])
    expect(existsSync(runs[0].folder)).toBe(false)
  })
})
