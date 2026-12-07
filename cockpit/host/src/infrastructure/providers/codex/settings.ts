import type { AgentSettings, SessionAgentRuntime } from '../../../domain/agent-provider.js'
import { DEFAULT_EFFORT, EFFORT_ID, type CodexChoices } from '../../../domain/agent-runtime.js'
import { readAgentSettings, writeAgentSettings } from '../../../provider-settings.js'

/**
 * How much a Codex session may do without asking (Settings › Agents, for an agent
 * without its own environment: Ask before risky actions), kept in agents.json. Applies to sessions started from now on.
 *
 *   permissionMode
 *     auto (default)  Codex's sandbox — writes stay in the project folder —
 *                     and a second model reviews every request to go beyond
 *                     it (Codex's Auto-review); what it does not allow comes
 *                     to the user. The counterpart of Claude Code's auto mode.
 *     ask             the sandbox, and every such request comes to the user.
 *     off             no sandbox and no questions.
 *   sandboxNetwork    off (default): shell commands in the sandbox have no
 *                     network. on: they do. Codex knows no narrower setting.
 *
 *   reasoningEffort   default (default): each model thinks as hard as it does
 *                     by default. Otherwise an effort id ("low", "high", …):
 *                     what a chat session starts with, unless it chose its own
 *                     (chat-runtime.ts). A model that does not take it runs
 *                     with its default.
 *
 * Unattended sessions (workers, task runs) ignore permissionMode and always
 * run in auto: nobody is watching them, and nobody chose to run them without
 * a sandbox.
 */

export const CODEX_PERMISSION_MODES = ['auto', 'ask', 'off'] as const
export type CodexPermissionMode = (typeof CODEX_PERMISSION_MODES)[number]

export interface CodexSettings {
  permissionMode: CodexPermissionMode
  sandboxNetwork: boolean
  reasoningEffort: string
}

export { DEFAULT_EFFORT }

const MODE_KEY = 'codexPermissionMode'
const NETWORK_KEY = 'codexSandboxNetwork'
const EFFORT_KEY = 'codexReasoningEffort'

const isMode = (value: unknown): value is CodexPermissionMode =>
  (CODEX_PERMISSION_MODES as readonly unknown[]).includes(value)

export function readCodexSettings(): CodexSettings {
  const stored = readAgentSettings()
  return {
    permissionMode: isMode(stored[MODE_KEY]) ? stored[MODE_KEY] : 'auto',
    sandboxNetwork: stored[NETWORK_KEY] === true,
    reasoningEffort: typeof stored[EFFORT_KEY] === 'string' && EFFORT_ID.test(stored[EFFORT_KEY]) ? stored[EFFORT_KEY] : DEFAULT_EFFORT,
  }
}

export const codexSettings: AgentSettings = {
  read: () => ({ ...readCodexSettings() }),
  write(patch) {
    const next: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'permissionMode') {
        if (!isMode(value)) return `permissionMode must be one of ${CODEX_PERMISSION_MODES.join(', ')}`
        next[MODE_KEY] = value
      } else if (key === 'sandboxNetwork') {
        if (typeof value !== 'boolean') return 'sandboxNetwork must be true or false'
        next[NETWORK_KEY] = value
      } else if (key === 'reasoningEffort') {
        if (typeof value !== 'string' || !EFFORT_ID.test(value)) return 'reasoningEffort must be "default" or an effort id such as "low" or "high"'
        next[EFFORT_KEY] = value
      } else {
        return `unknown setting "${key}"`
      }
    }
    writeAgentSettings(next)
    return null
  },
}

/**
 * The mode a session of an agent starts in: its record's "Ask before risky actions" (on: auto, the sandbox with the
 * reviewer; off: off, no sandbox and no questions); the cockpit-wide setting of before for a space whose agent has
 * no v2 record.
 */
export function codexModeOf(runtime: Pick<SessionAgentRuntime, 'ask'> | null | undefined): CodexPermissionMode {
  if (runtime?.ask === undefined) return readCodexSettings().permissionMode
  return runtime.ask ? 'auto' : 'off'
}

/**
 * The network and the reasoning effort a session of an agent runs with: its record's (Settings › Agents › How it works);
 * the cockpit-wide settings of before for a space whose agent has no v2 record.
 */
export function codexChoicesOf(runtime: Pick<SessionAgentRuntime, 'codex'> | null | undefined): CodexChoices {
  if (runtime?.codex) return runtime.codex
  const { sandboxNetwork, reasoningEffort } = readCodexSettings()
  return { sandboxNetwork, reasoningEffort }
}
