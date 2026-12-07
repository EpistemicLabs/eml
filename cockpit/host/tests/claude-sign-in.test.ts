import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { LoginTarget, SessionAgentRuntime, SessionSpace } from '../src/domain/agent-provider.js'
import type { SessionLogin } from '../src/domain/login.js'
import { targetFolder } from '../src/infrastructure/providers/claude/folders.js'
import { ClaudeSignIn, loginEnv, type LoginProcess } from '../src/infrastructure/providers/claude/sign-in.js'

/**
 * `claude auth login` driven by the host, against a process that is none: what the
 * CLI would print is pushed into its stdout by hand, what the host writes to its
 * stdin is read here. All codes are made up.
 */

const LINK = 'https://claude.example/oauth/authorize?code=true&state=fake'

/** The outcome a log line names: `[sign-in] <id> <target> <outcome> …`. */
const outcome = (line: string) => line.split(' ')[3]

class FakeLogin extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  written = ''
  killed = false
  stdin = Object.assign(new EventEmitter(), {
    write: (chunk: string) => { this.written += chunk },
    end: () => {},
  })

  kill(): boolean {
    this.killed = true
    queueMicrotask(() => this.emit('exit', null))
    return true
  }

  printLink(): void {
    this.stdout.emit('data', Buffer.from('Opening browser to sign in…\n'))
    this.stdout.emit('data', Buffer.from(`If the browser didn't open, visit: ${LINK}\nPaste code here if prompted > `))
  }

  exit(code: number, stderr = ''): void {
    if (stderr) this.stderr.emit('data', Buffer.from(stderr))
    this.emit('exit', code)
  }
}

const loginOf = (id: string): SessionLogin => ({ id, label: id, configDirs: { claude: `/logins/${id}/claude-config`, codex: `/logins/${id}/codex-config`, qwen: `/logins/${id}/qwen-config` } })
const SPACE = { id: 'main', mcpToken: 't', login: loginOf('home'), files: { mcpConfig: 'm', settings: 's', emlConfig: 'e' } } as SessionSpace

function setup(opts: { configDir?: string; configDirFor?: (target: LoginTarget) => string; urlTimeoutMs?: number; attemptTtlMs?: number } = {}) {
  const processes: FakeLogin[] = []
  const spawned: Array<{ args: string[]; env: Record<string, string> }> = []
  const signedIn = vi.fn()
  const lines: string[] = []
  const signIn = new ClaudeSignIn({
    configDirFor: opts.configDirFor ?? (() => opts.configDir ?? '/config/shared'),
    signedIn,
    urlTimeoutMs: opts.urlTimeoutMs,
    attemptTtlMs: opts.attemptTtlMs,
    log: (line) => { lines.push(line) },
    spawn: (_bin, args, env) => {
      const child = new FakeLogin()
      processes.push(child)
      spawned.push({ args, env })
      queueMicrotask(() => child.printLink())
      return child as unknown as LoginProcess
    },
  })
  return { signIn, processes, spawned, signedIn, lines }
}

const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5)) }
// Two agents with folders of their own: a sign-in for one leaves the other's open.
const agentTarget = (id: string): LoginTarget => ({ login: loginOf('home'), runtime: { id, configDirs: { claude: `/agents/${id}/claude` }, tempDir: `/tmp/${id}`, chrome: false, problem: () => null, setProblem: () => {} } })
const byFolder = (target: LoginTarget) => target.runtime?.configDirs.claude ?? '/config/shared'
const NOVA = agentTarget('nova')
const MOTTI = agentTarget('motti')

describe('ClaudeSignIn', () => {
  it('starts `claude auth login` in the space\'s config folder and hands back the link it prints', async () => {
    const { signIn, spawned } = setup({ configDir: '/agents/a/claude-config' })
    const attempt = await signIn.start(SPACE)
    expect(attempt).toMatchObject({ state: 'waiting', url: LINK, takesCode: true, userCode: null, error: null })
    expect(spawned[0].args).toEqual(['auth', 'login', '--claudeai'])
    expect(spawned[0].env.CLAUDE_CONFIG_DIR).toBe('/agents/a/claude-config')
    expect(spawned[0].env.DISABLE_AUTOUPDATER).toBe('1')
  })

  it('writes the pasted code to the CLI\'s stdin and reports success', async () => {
    const { signIn, processes, signedIn } = setup()
    const { id } = await signIn.start(SPACE)
    const answer = signIn.submitCode(id, '  fake-code-123#fake-state  ', SPACE)
    await Promise.resolve()
    expect(processes[0].written).toBe('fake-code-123#fake-state\n')
    expect(signIn.read(id, SPACE)?.state).toBe('checking')
    processes[0].exit(0)
    expect(await answer).toMatchObject({ state: 'done', error: null })
    expect(signedIn).toHaveBeenCalledWith('/config/shared')
  })

  it('reports the CLI\'s refusal without the code in it', async () => {
    const { signIn, processes, signedIn } = setup()
    const { id } = await signIn.start(SPACE)
    const answer = signIn.submitCode(id, 'fake-code-456', SPACE)
    processes[0].exit(1, "Couldn't log in: That code wasn't accepted (fake-code-456).\n")
    const result = await answer
    expect(result.state).toBe('failed')
    expect(result.error).toBe("That code wasn't accepted (…).")
    expect(JSON.stringify(result)).not.toContain('fake-code-456')
    expect(signedIn).not.toHaveBeenCalled()
  })

  it('refuses a code that is not one line of visible characters, and leaves the attempt open', async () => {
    const { signIn, processes } = setup()
    const { id } = await signIn.start(SPACE)
    await expect(signIn.submitCode(id, 'two words', SPACE)).rejects.toThrow(/one line/)
    await expect(signIn.submitCode(id, '', SPACE)).rejects.toThrow(/one line/)
    expect(processes[0].written).toBe('')
    expect(signIn.read(id, SPACE)?.state).toBe('waiting')
  })

  it('is done without a code when the CLI finishes on its own (the browser on this computer)', async () => {
    const { signIn, processes, signedIn } = setup()
    const { id } = await signIn.start(SPACE)
    processes[0].exit(0)
    await Promise.resolve()
    expect(signIn.read(id, SPACE)?.state).toBe('done')
    expect(signedIn).toHaveBeenCalledTimes(1)
  })

  it('cancel ends the process; a new start for the same folder ends the open one there', async () => {
    const { signIn, processes, lines } = setup()
    const first = await signIn.start(SPACE)
    const second = await signIn.start(SPACE)
    expect(processes[0].killed).toBe(true)
    expect(signIn.read(first.id, SPACE)).toBeNull()
    expect(lines.some((line) => line.includes(first.id.slice(0, 8)) && /\breplaced\b/.test(line))).toBe(true)
    expect((await signIn.cancel(second.id, SPACE))?.state).toBe('cancelled')
    expect(processes[1].killed).toBe(true)
    await expect(signIn.submitCode(second.id, 'fake-code', SPACE)).resolves.toMatchObject({ state: 'cancelled', error: null })
    expect(processes[1].written).toBe('')
  })

  it('keeps one sign-in open per folder: two agents signing in one after the other both wait', async () => {
    const { signIn, processes } = setup({ configDirFor: byFolder })
    const nova = await signIn.start(agentTarget('nova'))
    const motti = await signIn.start(agentTarget('motti'))
    expect(processes.map((p) => p.killed)).toEqual([false, false])
    expect(signIn.read(nova.id, NOVA)?.state).toBe('waiting')
    expect(signIn.read(motti.id, MOTTI)?.state).toBe('waiting')
    const answer = signIn.submitCode(nova.id, 'fake-code-nova', NOVA)
    await Promise.resolve()
    expect(processes[0].written).toBe('fake-code-nova\n')
    expect(processes[1].written).toBe('')
    processes[0].exit(0)
    expect(await answer).toMatchObject({ state: 'done' })
    expect(signIn.read(motti.id, MOTTI)?.state).toBe('waiting')
    // A finished one stays readable until the next start in its own folder, whatever starts elsewhere.
    await signIn.start(agentTarget('motti'))
    expect(signIn.read(nova.id, NOVA)?.state).toBe('done')
    expect(signIn.read(motti.id, MOTTI)).toBeNull()
    await signIn.start(agentTarget('nova'))
    expect(signIn.read(nova.id, NOVA)).toBeNull()
  })

  it('knows an attempt only for its own target: another agent can neither read, cancel nor answer it', async () => {
    const { signIn, processes } = setup({ configDirFor: byFolder })
    await signIn.start(NOVA)
    const motti = await signIn.start(MOTTI)
    expect(signIn.read(motti.id, NOVA)).toBeNull()
    expect(await signIn.cancel(motti.id, NOVA)).toBeNull()
    await expect(signIn.submitCode(motti.id, 'fake-code', NOVA)).rejects.toThrow(/no longer open/)
    expect(processes[1].killed).toBe(false)
    expect(processes[1].written).toBe('')
    expect(signIn.read(motti.id, MOTTI)?.state).toBe('waiting')
  })

  it('ends a sign-in left open too long, and says why', async () => {
    const { signIn, processes, lines } = setup({ attemptTtlMs: 20 })
    const { id } = await signIn.start(SPACE)
    await until(() => signIn.read(id, SPACE)?.state === 'cancelled')
    expect(signIn.read(id, SPACE)).toMatchObject({ state: 'cancelled', error: 'This sign-in was open for more than 10 minutes.' })
    expect(processes[0].killed).toBe(true)
    expect(lines.filter((line) => line.includes(id.slice(0, 8))).map(outcome)).toEqual(['started', 'expired'])
  })

  it('logs one line when a sign-in starts and one when it ends, with its outcome, never the link, the code or a token', async () => {
    const { signIn, processes, lines } = setup({ configDirFor: byFolder })
    const done = await signIn.start(agentTarget('nova'))
    const doneAnswer = signIn.submitCode(done.id, 'fake-code-done', NOVA)
    processes[0].exit(0)
    await doneAnswer
    const failed = await signIn.start(agentTarget('motti'))
    const failedAnswer = signIn.submitCode(failed.id, 'fake-code-failed', MOTTI)
    processes[1].exit(1, "Couldn't log in: fake-code-failed was refused for someone@example.com (sk-ant-oat01-abcdefghijklmnopqrstuvwxyz).\n")
    await failedAnswer
    const cancelled = await signIn.start(SPACE)
    await signIn.cancel(cancelled.id, SPACE)
    const of = (id: string) => lines.filter((line) => line.includes(id.slice(0, 8)))
    expect(of(done.id).map(outcome)).toEqual(['started', 'done'])
    expect(of(failed.id).map(outcome)).toEqual(['started', 'failed'])
    expect(of(cancelled.id).map(outcome)).toEqual(['started', 'cancelled'])
    // An agent by its id; a login, whose id may carry a person's name, only by a short hash of it.
    expect(of(done.id)[0].split(' ')[2]).toBe('agent:nova')
    expect(of(failed.id)[0].split(' ')[2]).toBe('agent:motti')
    expect(of(cancelled.id)[0].split(' ')[2]).toBe(`login:${createHash('sha256').update('home').digest('hex').slice(0, 8)}`)
    expect(of(cancelled.id).join('\n')).not.toMatch(/\bhome\b/)
    expect(of(failed.id)[1]).toContain('<email>')
    expect(of(done.id)[1]).toMatch(/\d+s\b/)
    for (const line of lines) {
      expect(line.startsWith('[sign-in] ')).toBe(true)
      expect(line).not.toContain('fake-code')
      expect(line).not.toContain('https://')
      expect(line).not.toContain('someone@example.com')
      expect(line).not.toMatch(/sk-ant-[A-Za-z0-9_-]{8,}/)
    }
  })

  it('logs a failure\'s reason without a link the CLI repeats in it', async () => {
    const { signIn, processes, lines } = setup()
    const { id } = await signIn.start(SPACE)
    processes[0].exit(1, "Couldn't log in: open https://claude.example/oauth/authorize?state=fake again\n")
    await until(() => signIn.read(id, SPACE)?.state === 'failed')
    const failed = lines.find((line) => outcome(line) === 'failed')
    expect(failed).toContain('<link>')
    expect(failed).not.toContain('https://')
    expect(failed).not.toContain('state=fake')
  })

  it('rejects when the CLI shows no link, and logs it', async () => {
    const processes: FakeLogin[] = []
    const lines: string[] = []
    const signIn = new ClaudeSignIn({
      configDirFor: () => '/config/shared',
      signedIn: () => {},
      urlTimeoutMs: 20,
      log: (line) => { lines.push(line) },
      spawn: () => { const child = new FakeLogin(); processes.push(child); return child as unknown as LoginProcess },
    })
    await expect(signIn.start(SPACE)).rejects.toThrow(/did not show a sign-in link/)
    expect(processes[0].killed).toBe(true)
    expect(lines.map(outcome)).toEqual(['no-link'])
  })

  it('rejects when the space has no folder for it, before starting anything', async () => {
    const spawn = vi.fn()
    const signIn = new ClaudeSignIn({ configDirFor: () => { throw new Error('no folder') }, signedIn: () => {}, spawn })
    await expect(signIn.start(SPACE)).rejects.toThrow('no folder')
    expect(spawn).not.toHaveBeenCalled()
    // Nor does it know an attempt for it.
    expect(signIn.read('any', SPACE)).toBeNull()
    expect(await signIn.cancel('any', SPACE)).toBeNull()
  })

  it('signs into the target\'s login folder, or its agent\'s own folder whatever the login', async () => {
    const { signIn, spawned } = setup({ configDirFor: targetFolder })
    const runtime = { id: 'motti', configDirs: { claude: '/agents/motti/claude' }, tempDir: '/tmp/m', chrome: false, problem: () => null, setProblem: () => {} } satisfies SessionAgentRuntime
    await signIn.start({ login: loginOf('work') })
    await signIn.start({ login: loginOf('work'), runtime })
    await signIn.start({ login: loginOf('home'), runtime: null })
    expect(spawned.map((s) => s.env.CLAUDE_CONFIG_DIR)).toEqual(['/logins/work/claude-config', '/agents/motti/claude', '/logins/home/claude-config'])
    await expect(signIn.start({ login: loginOf('work'), runtime: { ...runtime, configDirs: {} } })).rejects.toThrow(/no config folder/)
    await expect(signIn.start({ login: loginOf('work'), runtime: { ...runtime, problem: () => 'its folder is missing' } })).rejects.toThrow('its folder is missing')
    expect(spawned).toHaveLength(3)
  })

  it('runs the CLI with an allowlisted environment, never the host\'s Claude variables', () => {
    const env = loginEnv('/config/x', { PATH: '/bin', HOME: '/home/u', CLAUDE_CODE_OAUTH_TOKEN: 'fake-token', ANTHROPIC_API_KEY: 'fake-key', HTTPS_PROXY: 'http://proxy' })
    expect(env).toMatchObject({ PATH: '/bin', HOME: '/home/u', HTTPS_PROXY: 'http://proxy', CLAUDE_CONFIG_DIR: '/config/x' })
    expect(env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY')
  })
})
