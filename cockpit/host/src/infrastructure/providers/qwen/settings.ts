import * as fs from 'node:fs'
import * as path from 'node:path'
import type { AgentSettings, SessionAgentRuntime } from '../../../domain/agent-provider.js'
import { HOME_LOGIN_ID, type SessionLogin } from '../../../domain/login.js'
import { LOGINS_DIR, loginQwenApiKeyFile } from '../../../paths.js'
import { readAgentSettings, writeAgentSettings } from '../../../provider-settings.js'
import { platform } from '../../platform/index.js'

/**
 * Qwen Code's settings (Settings › Models › Qwen Code): the model endpoint and
 * how much a session may do without asking. The endpoint is a login's
 * (domain/login.ts), its sign-in in effect: the home login keeps base URL and
 * model in agents.json and its key in
 * QWEN_API_KEY_FILE; another login keeps them in its own folder
 * (<logins>/<id>/qwen-endpoint.json, qwen-api-key). The permission mode is the
 * whole cockpit's, in agents.json. A key is in its own owner-only file, never
 * in agents.json, never back to the UI — `read` only says whether one is set.
 * Apply to sessions started from now on.
 *
 *   baseUrl, model   the OpenAI-compatible endpoint the sessions talk to:
 *                    OpenRouter, a vendor's API or a self-hosted server.
 *   apiKey           optional; a local Ollama or vLLM needs none. Reaches the
 *                    session as OPENAI_API_KEY in its environment — the model's
 *                    shell commands can read it there.
 *   permissionMode
 *     auto (default)  Qwen Code's classifier allows safe actions; risky ones
 *                     come to the user. On macOS in the sandbox too — writes
 *                     stay in the project folder and the cockpit's own folders.
 *     ask             every file edit or shell command comes to the user (on
 *                     macOS in the sandbox).
 *     off             no sandbox and no questions.
 *
 * The sandbox is Qwen Code's sandbox-exec profile, so macOS only. On Linux a
 * session runs as Claude Code's do: without one, its classifier deciding in
 * auto (decision qwen-linux-unattended-classifier-only). `read` says which
 * (`sandboxed`), for the settings' wording.
 *
 * Unattended sessions (workers, task runs) ignore permissionMode and always
 * run in auto: nobody is watching them.
 */

export const QWEN_PERMISSION_MODES = ['auto', 'ask', 'off'] as const
export type QwenPermissionMode = (typeof QWEN_PERMISSION_MODES)[number]

export interface QwenEndpoint {
  baseUrl: string
  model: string
}

export interface QwenSettings extends QwenEndpoint {
  permissionMode: QwenPermissionMode
}

const MODE_KEY = 'qwenPermissionMode'
const BASE_URL_KEY = 'qwenBaseUrl'
const MODEL_KEY = 'qwenModel'

/** Whether sessions run in Qwen Code's sandbox (sandbox-exec, macOS) when their mode is not off. */
export const qwenSandboxed = (os: string = platform.os): boolean => os === 'darwin'

const isMode = (value: unknown): value is QwenPermissionMode =>
  (QWEN_PERMISSION_MODES as readonly unknown[]).includes(value)

const loginId = (login?: SessionLogin) => login?.id ?? HOME_LOGIN_ID
const endpointFile = (id: string) => path.join(LOGINS_DIR, id, 'qwen-endpoint.json')

function readEndpoint(id: string, stored: Record<string, unknown>): QwenEndpoint {
  let endpoint: Record<string, unknown> = { baseUrl: stored[BASE_URL_KEY], model: stored[MODEL_KEY] }
  if (id !== HOME_LOGIN_ID) {
    try {
      const parsed = JSON.parse(fs.readFileSync(endpointFile(id), 'utf8')) as unknown
      endpoint = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
    } catch {
      endpoint = {}
    }
  }
  return {
    baseUrl: typeof endpoint.baseUrl === 'string' ? endpoint.baseUrl : '',
    model: typeof endpoint.model === 'string' ? endpoint.model : '',
  }
}

/** The settings as they stand for a login (absent: the home login). */
export function readQwenSettings(login?: SessionLogin): QwenSettings {
  const stored = readAgentSettings()
  return {
    permissionMode: isMode(stored[MODE_KEY]) ? stored[MODE_KEY] : 'auto',
    ...readEndpoint(loginId(login), stored),
  }
}

function writeEndpoint(patch: Partial<QwenEndpoint>, id: string): void {
  if (id === HOME_LOGIN_ID) {
    writeAgentSettings({
      ...(patch.baseUrl !== undefined ? { [BASE_URL_KEY]: patch.baseUrl } : {}),
      ...(patch.model !== undefined ? { [MODEL_KEY]: patch.model } : {}),
    })
    return
  }
  writeOwnerOnly(endpointFile(id), JSON.stringify({ ...readEndpoint(id, {}), ...patch }, null, 2) + '\n')
}

/** A login's endpoint key (absent: the home login's), or null when none is set. */
export function readQwenApiKey(login?: SessionLogin): string | null {
  try {
    return fs.readFileSync(loginQwenApiKeyFile(loginId(login)), 'utf8').trim() || null
  } catch {
    return null
  }
}

function writeQwenApiKey(key: string, id: string): void {
  const file = loginQwenApiKeyFile(id)
  if (!key) {
    fs.rmSync(file, { force: true })
    return
  }
  writeOwnerOnly(file, key + '\n')
}

function writeOwnerOnly(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  fs.renameSync(tmp, file)
  fs.chmodSync(file, 0o600)
}

/** Whether sessions have an endpoint to talk to. */
export function qwenEndpointSet(settings: QwenEndpoint): boolean {
  return settings.baseUrl !== '' && settings.model !== ''
}

function urlProblem(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? null : 'baseUrl must be an http(s) URL'
  } catch {
    return 'baseUrl must be an http(s) URL'
  }
}

export const qwenSettings: AgentSettings = {
  read: (login) => ({ ...readQwenSettings(login), apiKeySet: readQwenApiKey(login) !== null, sandboxed: qwenSandboxed() }),
  write(patch, login) {
    const next: Record<string, unknown> = {}
    const endpoint: Partial<QwenEndpoint> = {}
    let apiKey: string | undefined
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'permissionMode') {
        if (!isMode(value)) return `permissionMode must be one of ${QWEN_PERMISSION_MODES.join(', ')}`
        next[MODE_KEY] = value
      } else if (key === 'baseUrl') {
        if (typeof value !== 'string') return 'baseUrl must be a string'
        const trimmed = value.trim()
        const problem = trimmed ? urlProblem(trimmed) : null
        if (problem) return problem
        endpoint.baseUrl = trimmed
      } else if (key === 'model') {
        if (typeof value !== 'string') return 'model must be a string'
        endpoint.model = value.trim()
      } else if (key === 'apiKey') {
        // An empty string removes the key.
        if (typeof value !== 'string' || /\s/.test(value.trim())) return 'apiKey must be a string without spaces'
        apiKey = value.trim()
      } else {
        return `unknown setting "${key}"`
      }
    }
    if (Object.keys(next).length) writeAgentSettings(next)
    if (Object.keys(endpoint).length) writeEndpoint(endpoint, loginId(login))
    if (apiKey !== undefined) writeQwenApiKey(apiKey, loginId(login))
    return null
  },
}

/**
 * The mode a session of an agent starts in: its record's "Ask before risky actions" (on: auto, the classifier; off:
 * off, no sandbox and no questions); the cockpit-wide setting of before for a space whose agent has no v2 record.
 */
export function qwenModeOf(runtime: Pick<SessionAgentRuntime, 'ask'> | null | undefined): QwenPermissionMode {
  if (runtime?.ask === undefined) return readQwenSettings().permissionMode
  return runtime.ask ? 'auto' : 'off'
}

/**
 * The endpoint and key a session runs with: the API its agent's record names (domain/subscription.ts), else, for a
 * space whose agent has no v2 record, its login's.
 */
export function qwenEndpointOf(space: { login: SessionLogin; runtime?: Pick<SessionAgentRuntime, 'credential'> | null }): QwenEndpoint & { apiKey: string | null } {
  const credential = space.runtime?.credential?.('qwen')
  if (credential?.kind === 'api') return { baseUrl: credential.baseUrl, model: credential.model, apiKey: credential.apiKey }
  const { baseUrl, model } = readQwenSettings(space.login)
  return { baseUrl, model, apiKey: readQwenApiKey(space.login) }
}
