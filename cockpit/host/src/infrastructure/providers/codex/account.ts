import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import type { AgentSignIn, SignInTarget, SignInAttempt } from '../../../domain/agent-provider.js'
import { folderFor } from '../../../domain/folder-set.js'
import { defaultSignInLog, expiredText, signInLine, signInTargetName, type SignInLog, type SignInOutcome } from '../sign-in-log.js'
import type { PlanUsageReading } from '../../../domain/plan-usage.js'
import { AppServerClient, type AppServerProcess } from './app-server-client.js'
import { codexWindows, mergeSnapshot } from './plan-usage.js'
import { codexRuntime } from './runtime.js'

/**
 * Codex's sign-in through `codex app-server`, without a terminal: the account
 * it holds (`account/read`) and the ChatGPT device-code sign-in
 * (`account/login/start` with `chatgptDeviceCode`). The server answers with a
 * verification URL and a one-time code the user enters on that page; it signs
 * in by itself once the user has, and says so with `account/login/completed`.
 *
 * Each runs its own app-server process in the Codex home of one agent's
 * folder (an account folder, or its main one), with an environment of its own: no session,
 * so none of a session's variables. As in codex-cli 0.172.0 (the stable
 * protocol surface).
 */

// The messages used here, in the shape the CLI generates them (`codex app-server generate-ts`).
// Kept beside protocol.ts, which is the chat runtime's.
type Account =
  | { type: 'apiKey' }
  | { type: 'chatgpt'; email: string | null; planType: string | null }
  | { type: string }
interface GetAccountResponse { account: Account | null; requiresOpenaiAuth: boolean }
type LoginAccountResponse = { type: 'chatgptDeviceCode'; loginId: string; verificationUrl: string; userCode: string } | { type: string }
interface AccountLoginCompletedNotification { loginId: string | null; success: boolean; error: string | null }

export interface CodexAccount {
  /** Sessions can reach their model: an account, or a model provider that needs none. */
  signedIn: boolean
  browserSignedIn?: boolean
  email: string | null
  plan: string | null
}

export type SpawnAccountServer = () => AppServerProcess
/** An account server in the given Codex home. */
export type SpawnAccountServerIn = (codexHome: string) => AppServerProcess

const CLIENT = { name: 'eml_cockpit', title: 'EML Cockpit', version: '1' }
// About as long as OpenAI keeps a device code good.
const ATTEMPT_TTL_MS = 15 * 60_000
const READ_TIMEOUT_MS = 15_000

export const spawnAccountServer: SpawnAccountServerIn = (codexHome) => spawn(codexRuntime.bin, ['app-server'], {
  cwd: codexHome,
  env: {
    CODEX_HOME: codexHome,
    PATH: [codexRuntime.binDir, process.env.PATH].filter(Boolean).join(path.delimiter),
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    // Reaching OpenAI from behind a proxy.
    ...Object.fromEntries(['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR']
      .flatMap((key) => (process.env[key] !== undefined ? [[key, process.env[key] as string]] : []))),
  },
  stdio: ['pipe', 'pipe', 'pipe'],
})

/** An app-server of its own, initialized; the caller closes it. */
export async function openAccountServer(spawnServer: SpawnAccountServer): Promise<AppServerClient> {
  const client = new AppServerClient(spawnServer)
  try {
    await client.request('initialize', { clientInfo: CLIENT })
    client.notify('initialized')
    return client
  } catch (error) {
    await client.close()
    throw error
  }
}

/**
 * One read's worth of an account server of its own: opened, `use`d, closed. The timeout covers the start and `use`
 * together and rejects with `timeoutMessage`; a server that starts after it is closed once it does.
 */
async function withAccountServer<T>(spawnServer: SpawnAccountServer, timeoutMs: number, timeoutMessage: string, use: (client: AppServerClient) => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs)
  })
  const opening = openAccountServer(spawnServer)
  let client: Awaited<typeof opening>
  try {
    client = await Promise.race([opening, timeout])
  } catch (err) {
    clearTimeout(timer)
    void opening.then((late) => late.close(), () => {})
    throw err
  }
  try {
    return await Promise.race([use(client), timeout])
  } finally {
    clearTimeout(timer)
    await client.close()
  }
}

/** What Codex says of its sign-in, from a process of its own. */
export async function readCodexAccount(spawnServer: SpawnAccountServer, timeoutMs = READ_TIMEOUT_MS, browser = false): Promise<CodexAccount> {
  return withAccountServer(spawnServer, timeoutMs, 'Codex did not say whether it is signed in.', async (client) => {
    const answer = await client.request('account/read', { refreshToken: false }) as GetAccountResponse
    const account = answer?.account ?? null
    const chatgpt = account?.type === 'chatgpt' ? account as Extract<Account, { type: 'chatgpt' }> : null
    return {
      signedIn: account !== null || answer?.requiresOpenaiAuth === false,
      ...(browser ? { browserSignedIn: chatgpt !== null } : {}),
      email: chatgpt?.email ?? null,
      plan: chatgpt?.planType ?? null,
    }
  })
}

/**
 * The plan limits of the ChatGPT sign-in, from a process of its own (`account/rateLimits/read`); null when Codex has
 * none to say (a folder on an API key: "authentication required"), refuses or does not answer in time.
 */
export async function readCodexRateLimits(spawnServer: SpawnAccountServer, timeoutMs = READ_TIMEOUT_MS): Promise<PlanUsageReading | null> {
  try {
    return await withAccountServer(spawnServer, timeoutMs, 'Codex did not say its plan limits.', async (client) => {
      const answer = await client.request('account/rateLimits/read', { excludeResetCreditDetails: true }) as { rateLimits?: unknown } | null
      return { windows: codexWindows(mergeSnapshot(null, answer?.rateLimits, 'read')) }
    })
  } catch {
    return null
  }
}

interface Running {
  attempt: SignInAttempt
  codexHome: string
  /** Whose sign-in it is, for the log. */
  target: string
  startedAt: number
  loginId: string
  client: AppServerClient
  expiry: NodeJS.Timeout
}

export interface CodexSignInDeps {
  /** A sign-in was stored in this Codex home: cached answers about it are stale. */
  signedIn(codexHome: string): void
  spawn?: SpawnAccountServerIn
  attemptTtlMs?: number
  /** Where a line per started and ended attempt goes; the host's stderr by default. */
  log?: SignInLog
}

export class CodexSignIn implements AgentSignIn {
  // By Codex home: the attempt open there, and the last one that ended there (readable until the next start there).
  private open = new Map<string, Running>()
  private finished = new Map<string, SignInAttempt>()
  private log: SignInLog

  constructor(private deps: CodexSignInDeps) {
    this.log = deps.log ?? defaultSignInLog
  }

  /** Into the Codex home the target's sessions use; one sign-in open per home, so two accounts can sign in at once. */
  async start(target: SignInTarget): Promise<SignInAttempt> {
    const codexHome = folderFor(target, 'codex')
    if (!codexHome) {
      throw new Error(target.runtime
        ? 'This agent has no Codex folder of its own, so Codex cannot sign in for it.'
        : 'This space has no agent with its own runtime; bind one in Settings › Spaces.')
    }
    const before = this.open.get(codexHome)
    if (before) await this.stop(before, 'replaced')
    this.finished.delete(codexHome)
    const id = randomUUID()
    const name = signInTargetName(target)
    const startedAt = Date.now()
    const spawnIn = this.deps.spawn ?? spawnAccountServer
    let client: AppServerClient
    let device: Extract<LoginAccountResponse, { type: 'chatgptDeviceCode' }>
    try {
      ({ client, device } = await startDeviceLogin(() => spawnIn(codexHome)))
    } catch (error) {
      this.log(signInLine(id, name, 'no-link', startedAt))
      throw error
    }
    const attempt: SignInAttempt = { id, state: 'waiting', url: device.verificationUrl, userCode: device.userCode, takesCode: false, error: null }
    const running: Running = {
      attempt, codexHome, target: name, startedAt, loginId: device.loginId, client,
      expiry: setTimeout(() => void this.stop(running, 'expired'), this.deps.attemptTtlMs ?? ATTEMPT_TTL_MS),
    }
    this.open.set(codexHome, running)
    this.log(signInLine(id, name, 'started', startedAt))
    client.onNotification((method, params) => {
      // A cancel is answered with a completion too, unsuccessful: it stays cancelled.
      if (method !== 'account/login/completed' || attempt.state !== 'waiting') return
      const done = params as AccountLoginCompletedNotification
      if (done?.loginId !== null && done?.loginId !== running.loginId) return
      if (done.success) {
        attempt.state = 'done'
        this.deps.signedIn(codexHome)
      } else {
        attempt.state = 'failed'
        attempt.error = done.error || 'Codex did not finish the sign-in.'
      }
      void this.finish(running, attempt.state)
    })
    client.onExit(() => {
      if (attempt.state !== 'waiting') return
      attempt.state = 'failed'
      attempt.error = 'Codex stopped before the sign-in was finished. Start it again.'
      void this.finish(running, 'failed')
    })
    return { ...attempt }
  }

  read(id: string, target: SignInTarget): SignInAttempt | null {
    const running = this.openAttempt(id, target)
    if (running) return { ...running.attempt }
    const codexHome = folderFor(target, 'codex')
    const over = codexHome ? this.finished.get(codexHome) : undefined
    return over?.id === id ? { ...over } : null
  }

  /** The device-code flow takes no code here: the user enters it on OpenAI's page. */
  async submitCode(id: string, _code: string, target: SignInTarget): Promise<SignInAttempt> {
    const attempt = this.read(id, target)
    if (!attempt) throw new Error('This sign-in is no longer open. Start it again.')
    if (attempt.state === 'waiting') throw new Error('Enter the code on the sign-in page; Codex signs in by itself once you have.')
    return attempt
  }

  async cancel(id: string, target: SignInTarget): Promise<SignInAttempt | null> {
    const running = this.openAttempt(id, target)
    if (!running) return this.read(id, target)
    return this.stop(running, 'cancelled')
  }

  /** The attempt open in the target's Codex home, when it is this one. */
  private openAttempt(id: string, target: SignInTarget): Running | null {
    const codexHome = folderFor(target, 'codex')
    const running = codexHome ? this.open.get(codexHome) : undefined
    return running?.attempt.id === id ? running : null
  }

  /** Ends an open attempt: the user cancelled it, it was open too long, or a new start in its home replaced it. */
  private async stop(running: Running, outcome: Extract<SignInOutcome, 'cancelled' | 'expired' | 'replaced'>): Promise<SignInAttempt> {
    running.attempt.state = 'cancelled'
    if (outcome === 'expired') running.attempt.error = expiredText(ATTEMPT_TTL_MS)
    await running.client.request('account/login/cancel', { loginId: running.loginId }).catch(() => { /* over already */ })
    await this.finish(running, outcome)
    return { ...running.attempt }
  }

  private async finish(running: Running, outcome: SignInOutcome): Promise<void> {
    clearTimeout(running.expiry)
    if (this.open.get(running.codexHome) === running) {
      this.open.delete(running.codexHome)
      this.finished.set(running.codexHome, running.attempt)
      this.log(signInLine(running.attempt.id, running.target, outcome, running.startedAt, running.attempt.error))
    }
    await running.client.close()
  }
}

/** An account server with a device-code sign-in started; the caller closes it. Rejects with a message for the UI. */
async function startDeviceLogin(spawnServer: SpawnAccountServer): Promise<{ client: AppServerClient; device: Extract<LoginAccountResponse, { type: 'chatgptDeviceCode' }> }> {
  const client = await openAccountServer(spawnServer)
  let started: LoginAccountResponse
  try {
    started = await client.request('account/login/start', { type: 'chatgptDeviceCode' }) as LoginAccountResponse
  } catch (error) {
    await client.close()
    throw new Error(`Codex could not start its sign-in: ${(error as Error).message}`)
  }
  const device = started?.type === 'chatgptDeviceCode' ? started as Extract<LoginAccountResponse, { type: 'chatgptDeviceCode' }> : null
  if (!device || !/^https:\/\//.test(device.verificationUrl ?? '') || !device.userCode || !device.loginId) {
    await client.close()
    throw new Error('Codex answered the sign-in with something the cockpit does not know.')
  }
  return { client, device }
}
