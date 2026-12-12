import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFile } from 'node:child_process'
import type { SessionAgentRuntime } from '../../../domain/agent-provider.js'
import { AGENTS_FILE, COCKPIT_HOME } from '../../../paths.js'
import { ANTHROPIC_API_URL, type ApiService, type SignedInAccount } from '../../../domain/subscription.js'
import { CLAUDE_BIN } from './runtime.js'

/**
 * How cockpit sessions sign in to Claude: the regular Claude Code sign-in (/login, or the sign-in from the page),
 * kept in the agent's own CLAUDE_CONFIG_DIR, one per account folder — Claude Code stores it per config dir, so the
 * user's own Claude login is untouched — or a subscription's setup-token or API key (Settings › Subscriptions &
 * APIs). This reads what Claude Code reports for a folder and a token, keeps the cockpit-wide permission mode of
 * before, and gives a session on an API its environment. Claude in Chrome is switched per agent (its record).
 */

/**
 * Claude Code permission mode for the user's sessions. `auto` (default): Claude
 * Code approves what it judges safe and asks before risky actions — the pane
 * shows as "waiting". `bypassPermissions`: never asks. Worker sessions (opened
 * by another session) always run in `auto`, whatever is set here.
 */
export type PermissionMode = 'auto' | 'bypassPermissions'

export interface ClaudeAccount {
  loggedIn: boolean
  authMethod: string | null
  subscriptionType: string | null
  email: string | null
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
export function writePermissionMode(raw: unknown): string | null {
  if (raw !== 'auto' && raw !== 'bypassPermissions') return 'Unknown permission mode.'
  writeAgentSettings({ permissionMode: raw })
  return null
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

// --- account (what Claude Code itself reports for a config dir) ---------------

// Per config dir: an agent's main folder or one of its account folders. Only definite answers are kept: "could not say"
// is asked again next time.
const accountCache = new Map<string, { at: number; value: ClaudeAccount }>()
const ACCOUNT_TTL_MS = 5000
// Claude Code rewrites a folder's .claude.json in place while its sessions run, and a status read that lands in the
// middle prints nothing and fails; a moment later it answers.
const ACCOUNT_RETRY_MS = 300

/** What `claude auth status` reports for a folder; null when Claude Code is missing or says something else. Never rejects. */
export async function readClaudeAccount(configDir: string): Promise<ClaudeAccount | null> {
  const cached = accountCache.get(configDir)
  if (cached && Date.now() - cached.at < ACCOUNT_TTL_MS) return cached.value
  const first = await askClaudeAccount(configDir)
  let value = first.value
  if (value === null && first.retry) {
    await new Promise((resolve) => setTimeout(resolve, ACCOUNT_RETRY_MS))
    value = (await askClaudeAccount(configDir)).value
  }
  if (value) accountCache.set(configDir, { at: Date.now(), value })
  return value
}

/**
 * One `claude auth status` for a folder: what it reported, or null when it did not say, with whether asking again may
 * help (not when Claude Code is missing or the run timed out).
 */
function askClaudeAccount(configDir: string): Promise<{ value: ClaudeAccount | null; retry: boolean }> {
  const env: Record<string, string> = { CLAUDE_CONFIG_DIR: configDir, DISABLE_AUTOUPDATER: '1' }
  for (const key of ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG']) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  return new Promise((resolve) => {
    execFile(CLAUDE_BIN, ['auth', 'status'], { env, timeout: 10_000 }, (err, stdout) => {
      try {
        const parsed = JSON.parse(stdout) as Record<string, unknown>
        const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
        resolve({
          value: {
            loggedIn: parsed.loggedIn === true,
            authMethod: str(parsed.authMethod),
            subscriptionType: str(parsed.subscriptionType),
            email: str(parsed.email),
          },
          retry: false,
        })
      } catch {
        // Claude Code missing, or output it does not understand: status unknown.
        resolve({ value: null, retry: err?.code !== 'ENOENT' && !err?.killed })
      }
    })
  })
}

/** Who a login's sign-in belongs to, as Claude Code reports it (the plan is its subscription type); null when it is not signed in. */
export function loginAccountOf(account: ClaudeAccount | null): SignedInAccount | null {
  return account?.loggedIn ? { email: account.email, plan: account.subscriptionType } : null
}

/** Forget what `claude auth status` said for a folder; absent: for every folder. */
export function invalidateAccountCache(configDir?: string): void {
  if (configDir) accountCache.delete(configDir)
  else accountCache.clear()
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
export async function tokenAuthStatus(token: string, run: RunClaude = runClaude, source: NodeJS.ProcessEnv = process.env): Promise<SignedInAccount | null> {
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
async function profileOf(token: string, fetcher: typeof fetch): Promise<SignedInAccount | null> {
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
  ways: { status?: (token: string) => Promise<SignedInAccount | null>; fetcher?: typeof fetch } = {},
): Promise<SignedInAccount | null> {
  const status = await (ways.status ?? tokenAuthStatus)(token).catch(() => null)
  return status ?? profileOf(token, ways.fetcher ?? fetch)
}
