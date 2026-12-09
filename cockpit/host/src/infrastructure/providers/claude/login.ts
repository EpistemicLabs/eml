import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFile } from 'node:child_process'
import type { LoginTarget, SessionAgentRuntime } from '../../../domain/agent-provider.js'
import { HOME_LOGIN_ID, type LoginAccount, type SessionLogin } from '../../../domain/login.js'
import { folderFor } from '../../../domain/folder-set.js'
import { AGENTS_FILE, CLAUDE_LOGIN_FILE, COCKPIT_HOME, CONFIG_DIR, loginById } from '../../../paths.js'
import { ANTHROPIC_API_URL, type ApiService } from '../../../domain/subscription.js'
import { CLAUDE_BIN } from './runtime.js'

/**
 * How cockpit sessions sign in to Claude (Settings › Agents). Two modes:
 *
 *   - `login` (default): the regular Claude Code sign-in (/login), kept in the
 *     app's own CLAUDE_CONFIG_DIR — Claude Code stores it per config dir, so the
 *     user's own Claude login is untouched. Claude Code knows the plan (header,
 *     default model, /usage) and refreshes the login itself.
 *   - `token`: a long-lived setup-token (`claude setup-token`) injected as
 *     CLAUDE_CODE_OAUTH_TOKEN — for runtimes without a browser (servers, tests).
 *     Also bills the subscription, but carries no profile, so Claude Code shows
 *     "Claude API" and falls back to its default model.
 *
 * The token lives only in the app home (chmod 600); the browser can write or
 * remove it but never reads it back — status shows a short prefix. It signs in
 * the home login's sessions only: an added login and an agent's own runtime
 * always use the sign-in in their folder.
 *
 * Of the settings, the sign-in mode and the token belong to the home login,
 * the permission mode to the whole cockpit. Claude in Chrome is switched per
 * agent (its record), not here.
 */

export type LoginMode = 'login' | 'token'
/**
 * Claude Code permission mode for the user's sessions. `auto` (default): Claude
 * Code approves what it judges safe and asks before risky actions — the pane
 * shows as "waiting". `bypassPermissions`: never asks. Worker sessions (opened
 * by another session) always run in `auto`, whatever is set here.
 */
export type PermissionMode = 'auto' | 'bypassPermissions'

// setup-tokens are OAuth tokens (sk-ant-oat…). An API key (sk-ant-api…) would
// bill the API instead of the subscription, so it is refused explicitly.
const OAUTH_PREFIX = 'sk-ant-oat'
const API_KEY_PREFIX = 'sk-ant-api'
const SHAPE = /^[A-Za-z0-9_-]{20,512}$/

export interface ClaudeAccount {
  loggedIn: boolean
  authMethod: string | null
  subscriptionType: string | null
  email: string | null
}

export interface ClaudeLoginStatus {
  mode: LoginMode
  /** The setup-token mode does not reach these sessions: they run on an added login or the space's own agent. */
  ownLogin: boolean
  permissionMode: PermissionMode
  token: { set: boolean; prefix: string | null }
  account: ClaudeAccount | null
}

// --- token --------------------------------------------------------------------

export function readClaudeLogin(): string | null {
  try {
    const token = fs.readFileSync(CLAUDE_LOGIN_FILE, 'utf8').trim()
    return token || null
  } catch {
    return null
  }
}

/** Validate + store. Returns an error message for the UI, or null on success. */
export function writeClaudeLogin(raw: unknown): string | null {
  const token = typeof raw === 'string' ? raw.replace(/\s+/g, '') : ''
  if (!token) return 'Paste the token printed by `claude setup-token`.'
  if (token.startsWith(API_KEY_PREFIX)) {
    return 'This is an API key — it would bill the API, not your subscription. Use the token from `claude setup-token`.'
  }
  if (!token.startsWith(OAUTH_PREFIX) || !SHAPE.test(token)) {
    return 'That does not look like a token from `claude setup-token` (it starts with sk-ant-oat).'
  }
  fs.mkdirSync(COCKPIT_HOME, { recursive: true, mode: 0o700 })
  fs.writeFileSync(CLAUDE_LOGIN_FILE, token + '\n', { mode: 0o600 })
  fs.chmodSync(CLAUDE_LOGIN_FILE, 0o600)
  return null
}

export function clearClaudeLogin(): void {
  fs.rmSync(CLAUDE_LOGIN_FILE, { force: true })
  // Without a token the token mode has nothing to inject — fall back to login.
  if (readLoginMode() === 'token') writeLoginMode('login')
}

// --- agent settings (agents.json) ---------------------------------------------

function readAgentSettings(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function writeAgentSettings(patch: Record<string, unknown>): void {
  fs.mkdirSync(COCKPIT_HOME, { recursive: true, mode: 0o700 })
  const next = { ...readAgentSettings(), ...patch }
  fs.writeFileSync(AGENTS_FILE, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
}

export function readLoginMode(): LoginMode {
  return readAgentSettings().loginMode === 'token' ? 'token' : 'login'
}

export function readPermissionMode(): PermissionMode {
  return readAgentSettings().permissionMode === 'bypassPermissions' ? 'bypassPermissions' : 'auto'
}

/**
 * The mode a session of an agent starts in: its record's "Ask before risky actions" (on: auto, off: bypassPermissions);
 * the cockpit-wide setting of before for a space whose agent has no v2 record.
 */
export function permissionModeOf(runtime: Pick<SessionAgentRuntime, 'ask'> | null | undefined): PermissionMode {
  if (runtime?.ask === undefined) return readPermissionMode()
  return runtime.ask ? 'auto' : 'bypassPermissions'
}

/** Whether the one-time switch of Claude Code's theme to `auto` has run (isolation.ts). */
export function claudeThemeMigrated(): boolean {
  return readAgentSettings().claudeThemeAuto === true
}

export function markClaudeThemeMigrated(): void {
  writeAgentSettings({ claudeThemeAuto: true })
}

/** Returns an error message for the UI, or null on success. */
export function writeLoginMode(raw: unknown): string | null {
  if (raw !== 'login' && raw !== 'token') return 'Unknown sign-in mode.'
  if (raw === 'token' && !readClaudeLogin()) return 'Save a setup-token first.'
  writeAgentSettings({ loginMode: raw })
  return null
}

/** Returns an error message for the UI, or null on success. */
export function writePermissionMode(raw: unknown): string | null {
  if (raw !== 'auto' && raw !== 'bypassPermissions') return 'Unknown permission mode.'
  writeAgentSettings({ permissionMode: raw })
  return null
}

export interface AgentPatch { mode?: unknown; permissionMode?: unknown }

/**
 * PATCH body of /api/agents/login: { mode?, permissionMode? }, for a login (absent: the home login).
 * Stored keys of settings that are gone (chatView, renderer, remoteControl) are ignored, and so is a
 * chrome an older browser still sends: Claude in Chrome is switched per agent.
 */
export function writeAgentPatch(body: AgentPatch | null, login: SessionLogin = loginById(HOME_LOGIN_ID)): string | null {
  if (body?.mode === undefined && body?.permissionMode === undefined) return 'Nothing to change.'
  if (body.mode !== undefined && login.configDirs.claude !== CONFIG_DIR) return 'The sign-in mode belongs to the home login; this login always uses its own sign-in.'
  if (body.mode !== undefined) {
    const error = writeLoginMode(body.mode)
    if (error) return error
  }
  return body.permissionMode !== undefined ? writePermissionMode(body.permissionMode) : null
}

/**
 * The environment a session on a Claude Code API gets (Settings › Subscriptions & APIs): on Microsoft Foundry,
 * CLAUDE_CODE_USE_FOUNDRY with the endpoint and, when one is kept, the key (without one Claude Code signs in with
 * Azure's default credentials, such as `az login`); on the Anthropic API, the key and a base URL other than the API's
 * own (a gateway). A model, when one is set, is what its sessions start with (on Foundry: the deployment's name).
 */
export function claudeApiEnv(api: { service?: ApiService; baseUrl: string; model: string; apiKey: string | null }): Record<string, string> {
  const model: Record<string, string> = api.model ? { ANTHROPIC_MODEL: api.model } : {}
  if (api.service === 'foundry') {
    return {
      CLAUDE_CODE_USE_FOUNDRY: '1',
      ANTHROPIC_FOUNDRY_BASE_URL: api.baseUrl,
      ...(api.apiKey ? { ANTHROPIC_FOUNDRY_API_KEY: api.apiKey } : {}),
      ...model,
    }
  }
  return {
    ...(api.apiKey ? { ANTHROPIC_API_KEY: api.apiKey } : {}),
    ...(api.baseUrl && api.baseUrl !== ANTHROPIC_API_URL ? { ANTHROPIC_BASE_URL: api.baseUrl } : {}),
    ...model,
  }
}

/** The token a session in this folder gets injected: only in token mode, only in the home login's folder. */
export function sessionToken(configDir: string): string | null {
  return configDir === CONFIG_DIR && readLoginMode() === 'token' ? readClaudeLogin() : null
}

// --- account (what Claude Code itself reports for a config dir) ---------------

// Per config dir: a login's, or the folder of a space's own agent.
const accountCache = new Map<string, { at: number; value: ClaudeAccount | null }>()
const ACCOUNT_TTL_MS = 5000

/** What `claude auth status` reports for a folder; null when Claude Code is missing or says something else. Never rejects. */
export function readClaudeAccount(configDir: string): Promise<ClaudeAccount | null> {
  const cached = accountCache.get(configDir)
  if (cached && Date.now() - cached.at < ACCOUNT_TTL_MS) return Promise.resolve(cached.value)
  const env: Record<string, string> = { CLAUDE_CONFIG_DIR: configDir, DISABLE_AUTOUPDATER: '1' }
  for (const key of ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG']) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  const token = sessionToken(configDir)
  if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token
  return new Promise((resolve) => {
    execFile(CLAUDE_BIN, ['auth', 'status'], { env, timeout: 10_000 }, (_err, stdout) => {
      let value: ClaudeAccount | null = null
      try {
        const parsed = JSON.parse(stdout) as Record<string, unknown>
        const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
        value = {
          loggedIn: parsed.loggedIn === true,
          authMethod: str(parsed.authMethod),
          subscriptionType: str(parsed.subscriptionType),
          email: str(parsed.email),
        }
      } catch { /* claude missing or unexpected output — status unknown */ }
      accountCache.set(configDir, { at: Date.now(), value })
      resolve(value)
    })
  })
}

/** Who a login's sign-in belongs to, as Claude Code reports it (the plan is its subscription type); null when it is not signed in. */
export function loginAccountOf(account: ClaudeAccount | null): LoginAccount | null {
  return account?.loggedIn ? { email: account.email, plan: account.subscriptionType } : null
}

/** Forget what `claude auth status` said for a folder; absent: for every folder. */
export function invalidateAccountCache(configDir?: string): void {
  if (configDir) accountCache.delete(configDir)
  else accountCache.clear()
}

/**
 * Settings › Agents Claude sign-in for a login or a space (absent: the home
 * login). The account is the one in the folder its sessions use, the space's
 * own agent's when it has one (null for an agent without a Claude Code folder).
 */
export async function claudeLoginStatus(target: LoginTarget = { login: loginById(HOME_LOGIN_ID) }): Promise<ClaudeLoginStatus> {
  const configDir = folderFor(target, 'claude')
  const token = readClaudeLogin()
  return {
    mode: readLoginMode(),
    ownLogin: configDir !== CONFIG_DIR,
    permissionMode: readPermissionMode(),
    token: { set: token !== null, prefix: token ? `${token.slice(0, 16)}…` : null },
    account: configDir ? await readClaudeAccount(configDir) : null,
  }
}

// --- a subscription's token (Settings › Subscriptions & APIs) -----------------

const PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile'

/** Runs Claude Code with these arguments and environment; its standard output (rejects when it can't run). */
export type RunClaude = (args: string[], env: Record<string, string>) => Promise<string>

const runClaude: RunClaude = (args, env) => new Promise((resolve, reject) => {
  execFile(CLAUDE_BIN, args, { env, timeout: 10_000 }, (err, stdout) => (stdout ? resolve(stdout) : reject(err ?? new Error('no output'))))
})

/**
 * Who a Claude Code token belongs to as Claude Code itself says (`claude auth status --json`), run in a scratch config
 * folder made for the question and removed after it, with the token and a bare environment only (PATH, HOME): nothing
 * of this process, its sessions or a sign-in of the user's. Null when it names neither plan nor email (Claude Code
 * 2.1 says neither for a setup-token), or can't run. Never rejects.
 */
export async function tokenAuthStatus(token: string, run: RunClaude = runClaude, source: NodeJS.ProcessEnv = process.env): Promise<LoginAccount | null> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'eml-token-status-'))
  try {
    const env: Record<string, string> = { CLAUDE_CONFIG_DIR: folder, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_OAUTH_TOKEN: token }
    for (const key of ['PATH', 'HOME']) {
      const value = source[key]
      if (value !== undefined) env[key] = value
    }
    const parsed = JSON.parse(await run(['auth', 'status', '--json'], env)) as Record<string, unknown>
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
    const email = str(parsed.email)
    const plan = str(parsed.subscriptionType)
    return email || plan ? { email, plan } : null
  } catch {
    return null
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

/** Who a token belongs to as Anthropic's profile endpoint says (the token goes to Anthropic only, in the header); null when it can't say. */
async function profileOf(token: string, fetcher: typeof fetch): Promise<LoginAccount | null> {
  try {
    const res = await fetcher(PROFILE_URL, {
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', Accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    })
    if (!res.ok) return null
    const body = await res.json() as { account?: Record<string, unknown>; organization?: Record<string, unknown> }
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
    const email = str(body.account?.email_address) ?? str(body.account?.email)
    const plan = str(body.organization?.organization_type) ?? (body.account?.has_claude_max === true ? 'max' : body.account?.has_claude_pro === true ? 'pro' : null)
    return email || plan ? { email, plan } : null
  } catch {
    return null
  }
}

/**
 * Who a Claude Code token belongs to and on which plan: Claude Code's own word first (tokenAuthStatus), else
 * Anthropic's profile endpoint (a setup-token without the profile scope is refused there); null when neither says.
 * Best effort, never rejects.
 */
export async function claudeTokenProfile(
  token: string,
  ways: { status?: (token: string) => Promise<LoginAccount | null>; fetcher?: typeof fetch } = {},
): Promise<LoginAccount | null> {
  const status = await (ways.status ?? tokenAuthStatus)(token).catch(() => null)
  return status ?? profileOf(token, ways.fetcher ?? fetch)
}
