import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import type { SignInAttempt } from '../../../domain/agent-provider.js'
import { ensurePtyHelperExecutable } from '../../../pty-helper.js'
import { defaultSignInLog, signInLine, type SignInLog, type SignInOutcome } from '../sign-in-log.js'
import { CLAUDE_BIN } from './runtime.js'
import { loginEnv } from './sign-in.js'

/**
 * A Claude Code subscription signed in once (Settings › Subscriptions & APIs › Add): the host runs `claude
 * setup-token` for the user, so no terminal is needed. Claude Code 2.1 draws it with its terminal UI only, so it runs
 * in a pseudo-terminal: it shows a sign-in link ("Browser didn't open? Use the URL below"), then waits for the code
 * the page ends with ("Paste code here if prompted"); the host types the code the user pasted, and Claude Code prints
 * a long-lived token (sk-ant-oat…) good for a year. The host holds the token, with the name `nameFor` suggests, until
 * the page names the subscription (`heldToken`, then `dropToken` once the subscription is made) or the attempt ends; it
 * goes nowhere else: not into a log, an error or an answer. Claude Code runs in a scratch config folder made for the
 * attempt and removed after it, so no agent's folder and no sign-in of the user's is touched.
 */

/** What the host needs of the pseudo-terminal (node-pty's IPty is one; tests pass a fake). */
export interface TokenTerminal {
  onData(listener: (chunk: string) => void): unknown
  onExit(listener: (exit: { exitCode: number }) => void): unknown
  write(data: string): void
  kill(signal?: string): void
}

export type SpawnTokenTerminal = (bin: string, args: string[], env: Record<string, string>) => TokenTerminal

export interface SetupTokenAttempt extends SignInAttempt {
  /** Once done: the name Claude Code's word on the token suggests ("Claude Max · a@example.com"); null when it says none. */
  suggestedName: string | null
}

export interface SetupTokenDeps {
  /** The name suggested for the token (application/subscriptions.ts nameFor); null for none. */
  nameFor(token: string): Promise<string | null>
  spawn?: SpawnTokenTerminal
  urlTimeoutMs?: number
  codeTimeoutMs?: number
  attemptTtlMs?: number
  /** How long a cancel waits for Claude Code to end before it kills it hard. */
  killWaitMs?: number
  /** Where a line per started and ended attempt goes; the host's stderr by default. */
  log?: SignInLog
}

// The link as a terminal hyperlink (OSC 8), else as text.
const OSC8_URL = /\x1b\]8;[^;]*;(https:\/\/[^\x07\x1b]+)(?:\x07|\x1b\\)/
const TEXT_URL = /(https:\/\/claude\.ai\/oauth\/authorize\S+)/
const TOKEN = /sk-ant-oat01-[A-Za-z0-9_-]{20,}/
// A token is whole only once something that is not part of it follows (it can come in several chunks), or Claude Code ended.
const WHOLE_TOKEN = /sk-ant-oat01-[A-Za-z0-9_-]{20,}(?=[^A-Za-z0-9_-])/
const ANSI = /\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
const CODE_SHAPE = /^[\x21-\x7e]{1,2048}$/
const URL_TIMEOUT_MS = 30_000
const CODE_TIMEOUT_MS = 60_000
const ATTEMPT_TTL_MS = 10 * 60_000
const EXPIRED = 'This sign-in was open for more than 10 minutes.'
// Whose sign-in it is, for the log: a subscription's, made for no agent.
const LOG_TARGET = 'subscription'
const KILL_WAIT_MS = 5_000

const require = createRequire(import.meta.url)

const ptySpawn: SpawnTokenTerminal = (bin, args, env) => {
  ensurePtyHelperExecutable()
  const pty = require('node-pty') as typeof import('node-pty')
  // Wide, so the token is printed on one line.
  return pty.spawn(bin, args, { name: 'xterm-256color', cols: 400, rows: 50, env })
}

/** What Claude Code says, without colours, cursor moves or the token. */
export const plainText = (raw: string): string => raw.replace(ANSI, '').replace(TOKEN, '…')

interface Running {
  attempt: SetupTokenAttempt
  terminal: TokenTerminal
  folder: string
  output: string
  exited: Promise<void>
  /** Ends the attempt left open too long; set once its link shows (until then the link's own timeout holds). */
  expiry: NodeJS.Timeout | null
  codeTimer: NodeJS.Timeout | null
  /** The name being found for the token, once Claude Code printed it. */
  saving: Promise<void> | null
  startedAt: number
  /** The pasted code, kept only to take it out of what Claude Code says (its prompt line echoes it). */
  code: string | null
  /** Why the host ended it (cancelled, expired, replaced); null while it ends by itself. */
  stopped: Extract<SignInOutcome, 'cancelled' | 'expired' | 'replaced'> | null
}

/** A token held for the page to name, by its attempt; dropped once it is a subscription, cancelled or old. */
interface Held {
  attemptId: string
  token: string
  expiry: NodeJS.Timeout
}

export class SetupTokenSignIn {
  private current: Running | null = null
  private finished: SetupTokenAttempt | null = null
  private held: Held | null = null
  private spawnTerminal: SpawnTokenTerminal
  private log: SignInLog

  constructor(private deps: SetupTokenDeps) {
    this.spawnTerminal = deps.spawn ?? ptySpawn
    this.log = deps.log ?? defaultSignInLog
  }

  async start(): Promise<SetupTokenAttempt> {
    // One sign-in at a time (it is for no agent's folder): a new one ends the one before, also while that one still waits for its link.
    if (this.current) await this.stop(this.current, 'replaced')
    this.finished = null
    this.drop()
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'eml-setup-token-'))
    fs.chmodSync(folder, 0o700)
    let terminal: TokenTerminal
    try {
      terminal = this.spawnTerminal(CLAUDE_BIN, ['setup-token'], { ...loginEnv(folder), TERM: 'xterm-256color' })
    } catch (err) {
      fs.rmSync(folder, { recursive: true, force: true })
      throw new Error(`Claude Code could not start: ${(err as Error).message}`)
    }
    let markExited: () => void = () => undefined
    const exited = new Promise<void>((resolve) => { markExited = resolve })
    const attempt: SetupTokenAttempt = { id: randomUUID(), state: 'waiting', url: '', userCode: null, takesCode: true, error: null, suggestedName: null }
    const running: Running = {
      attempt, terminal, folder, output: '', exited, codeTimer: null, saving: null, expiry: null, startedAt: Date.now(), stopped: null, code: null,
    }
    this.current = running
    let onUrl: ((url: string) => void) | null = null
    terminal.onData((chunk) => {
      running.output = (running.output + chunk).slice(-20_000)
      const url = OSC8_URL.exec(running.output)?.[1] ?? TEXT_URL.exec(running.output.replace(ANSI, ''))?.[1]
      if (url && onUrl) { onUrl(url); onUrl = null }
      const token = tokenIn(running.output, false)
      if (token && running.attempt.state === 'checking' && !running.saving) running.saving = this.took(running, token)
    })
    terminal.onExit(() => {
      const token = tokenIn(running.output, true)
      if (token && running.attempt.state === 'checking' && !running.saving) running.saving = this.took(running, token)
      markExited()
    })
    // Every way it ends (a failure, a timeout, the token, a cancel) ends here: the scratch folder goes with it.
    void exited.then(async () => { await running.saving; this.ended(running) })
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => { stop(terminal); reject(new Error('Claude Code did not show a sign-in link. Try again.')) }, this.deps.urlTimeoutMs ?? URL_TIMEOUT_MS)
      onUrl = (found) => { clearTimeout(timer); resolve(found) }
      void exited.then(() => {
        clearTimeout(timer)
        reject(new Error(running.attempt.state === 'cancelled'
          ? 'A new sign-in replaced this one.'
          : 'Claude Code ended before it showed a sign-in link. Is it set up (Settings › About)?'))
      })
    })
    attempt.url = url
    running.expiry = setTimeout(() => void this.stop(running, 'expired'), this.deps.attemptTtlMs ?? ATTEMPT_TTL_MS)
    this.log(signInLine(attempt.id, LOG_TARGET, 'started', running.startedAt))
    return { ...attempt }
  }

  read(id: string): SetupTokenAttempt | null {
    if (this.current?.attempt.id === id) return { ...this.current.attempt }
    return this.finished?.id === id ? { ...this.finished } : null
  }

  async submitCode(id: string, raw: string): Promise<SetupTokenAttempt> {
    const running = this.current
    if (!running || running.attempt.id !== id) {
      const over = this.read(id)
      if (over) return over
      throw new Error('This sign-in is no longer open. Start it again.')
    }
    if (running.attempt.state !== 'waiting') return { ...running.attempt }
    const code = raw.trim()
    if (!CODE_SHAPE.test(code)) throw new Error('Paste the code from the sign-in page, in one line.')
    running.attempt.state = 'checking'
    running.code = code
    // Typed, then Enter: the terminal UI takes a paste as keys.
    running.terminal.write(code)
    running.terminal.write('\r')
    running.codeTimer = setTimeout(() => stop(running.terminal), this.deps.codeTimeoutMs ?? CODE_TIMEOUT_MS)
    await running.exited
    await running.saving
    return this.read(id) ?? { ...running.attempt }
  }

  /** The token a finished attempt holds; null when there is none (made a subscription, cancelled, too old). */
  heldToken(id: string): string | null {
    return this.held?.attemptId === id ? this.held.token : null
  }

  /** Lets go of an attempt's token: it is a subscription now. */
  dropToken(id: string): void {
    if (this.held?.attemptId === id) this.drop()
  }

  async cancel(id: string): Promise<SetupTokenAttempt | null> {
    if (this.held?.attemptId === id) this.drop()
    const running = this.current
    if (!running || running.attempt.id !== id) return this.read(id)
    return this.stop(running, 'cancelled')
  }

  /** Ends the open attempt: the user cancelled it, it was open too long, or a new start replaced it. */
  private async stop(running: Running, outcome: Extract<SignInOutcome, 'cancelled' | 'expired' | 'replaced'>): Promise<SetupTokenAttempt> {
    running.attempt.state = 'cancelled'
    running.stopped = outcome
    if (outcome === 'expired') running.attempt.error = EXPIRED
    stop(running.terminal)
    // Bounded: a Claude Code that does not end on the signal is killed hard, and the sign-in ends all the same.
    let hard: NodeJS.Timeout | undefined
    await Promise.race([running.exited, new Promise<void>((resolve) => {
      hard = setTimeout(() => { stop(running.terminal, 'SIGKILL'); resolve() }, this.deps.killWaitMs ?? KILL_WAIT_MS)
    })])
    clearTimeout(hard)
    this.finish(running)
    return { ...running.attempt }
  }

  /** Claude Code printed the token: it is held with the name suggested for it, and Claude Code is ended. */
  private async took(running: Running, token: string): Promise<void> {
    const suggested = await this.deps.nameFor(token).catch(() => null)
    // Cancelled, or replaced by a new sign-in, while the name was being found: the token goes with it.
    if (this.current !== running || running.attempt.state !== 'checking') {
      stop(running.terminal)
      return
    }
    running.attempt.suggestedName = suggested
    this.drop()
    const attemptId = running.attempt.id
    this.held = { attemptId, token, expiry: setTimeout(() => { if (this.held?.attemptId === attemptId) this.drop() }, this.deps.attemptTtlMs ?? ATTEMPT_TTL_MS) }
    running.attempt.state = 'done'
    stop(running.terminal)
  }

  private drop(): void {
    if (this.held) clearTimeout(this.held.expiry)
    this.held = null
  }

  private ended(running: Running): void {
    const attempt = running.attempt
    if (this.current === running && (attempt.state === 'checking' || attempt.state === 'waiting')) {
      attempt.state = 'failed'
      attempt.error = lastLine(running.output, running.code) ?? 'Claude Code did not accept the sign-in. Start it again.'
    }
    this.finish(running)
  }

  private finish(running: Running): void {
    if (running.expiry) clearTimeout(running.expiry)
    if (running.codeTimer) clearTimeout(running.codeTimer)
    fs.rmSync(running.folder, { recursive: true, force: true })
    running.code = null
    if (this.current === running) {
      this.current = null
      this.finished = running.attempt
      const attempt = running.attempt
      const outcome: SignInOutcome = running.stopped ?? (!attempt.url ? 'no-link' : attempt.state === 'done' ? 'done' : 'failed')
      this.log(signInLine(attempt.id, LOG_TARGET, outcome, running.startedAt, attempt.error))
    }
  }
}

/** Ends Claude Code; one that already ended is left as it is. */
function stop(terminal: TokenTerminal, signal?: string): void {
  try {
    terminal.kill(signal)
  } catch {
    // It ended already.
  }
}

/** The token in what Claude Code said: whole once something follows it, or as it stands once Claude Code ended. */
function tokenIn(output: string, ended: boolean): string | null {
  const plain = output.replace(ANSI, '').replace(/\s+/g, ' ')
  return (ended ? TOKEN : WHOLE_TOKEN).exec(plain)?.[0] ?? null
}

/** The last line Claude Code said that reads as words (an error), without the token or the pasted code; null for none. */
function lastLine(output: string, code: string | null): string | null {
  const plain = plainText(output)
  const lines = (code ? plain.split(code).join('…') : plain).split(/\r?\n|\r/).map((l) => l.replace(/[│╭╮╰╯─]/g, '').trim()).filter((l) => /[a-z]{3}/i.test(l))
  const line = lines.pop()
  if (!line) return null
  return line.length > 300 ? `${line.slice(0, 300)}…` : line
}
