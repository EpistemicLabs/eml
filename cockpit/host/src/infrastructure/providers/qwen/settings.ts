import type { AgentSettings, SessionAgentRuntime } from '../../../domain/agent-provider.js'
import { readAgentSettings, writeAgentSettings } from '../../../provider-settings.js'
import { platform } from '../../platform/index.js'

/**
 * Qwen Code's settings (Settings › Agents): how much a session may do without
 * asking, the whole cockpit's, in agents.json; it applies to sessions started
 * from now on. The model endpoint a session talks to is the API its space runs
 * on (Settings › Subscriptions & APIs; qwenEndpointOf): an OpenAI-compatible
 * endpoint with an optional key, which reaches the session as OPENAI_API_KEY in
 * its environment — the model's shell commands can read it there.
 *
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

export interface QwenSettings {
  permissionMode: QwenPermissionMode
}

const MODE_KEY = 'qwenPermissionMode'

/** Whether sessions run in Qwen Code's sandbox (sandbox-exec, macOS) when their mode is not off. */
export const qwenSandboxed = (os: string = platform.os): boolean => os === 'darwin'

const isMode = (value: unknown): value is QwenPermissionMode =>
  (QWEN_PERMISSION_MODES as readonly unknown[]).includes(value)

export function readQwenSettings(): QwenSettings {
  const stored = readAgentSettings()
  return { permissionMode: isMode(stored[MODE_KEY]) ? stored[MODE_KEY] : 'auto' }
}

/** Whether an endpoint is one sessions can talk to. */
export function qwenEndpointSet(settings: QwenEndpoint): boolean {
  return settings.baseUrl !== '' && settings.model !== ''
}

export const qwenSettings: AgentSettings = {
  read: () => ({ ...readQwenSettings(), sandboxed: qwenSandboxed() }),
  write(patch) {
    const next: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(patch)) {
      if (key !== 'permissionMode') return `unknown setting "${key}"`
      if (!isMode(value)) return `permissionMode must be one of ${QWEN_PERMISSION_MODES.join(', ')}`
      next[MODE_KEY] = value
    }
    if (Object.keys(next).length) writeAgentSettings(next)
    return null
  },
}

/**
 * The mode a session of an agent starts in: its record's "Ask before risky actions" (on: auto, the classifier; off:
 * off, no sandbox and no questions); the cockpit-wide setting of before for a runtime without a v2 record.
 */
export function qwenModeOf(runtime: Pick<SessionAgentRuntime, 'ask'> | null | undefined): QwenPermissionMode {
  if (runtime?.ask === undefined) return readQwenSettings().permissionMode
  return runtime.ask ? 'auto' : 'off'
}

/** The endpoint and key a session runs with: the API its space runs on (domain/subscription.ts); none without one. */
export function qwenEndpointOf(space: { runtime: Pick<SessionAgentRuntime, 'credential'> | null }): QwenEndpoint & { apiKey: string | null } {
  const credential = space.runtime?.credential?.('qwen')
  if (credential?.kind === 'api') return { baseUrl: credential.baseUrl, model: credential.model, apiKey: credential.apiKey }
  return { baseUrl: '', model: '', apiKey: null }
}
