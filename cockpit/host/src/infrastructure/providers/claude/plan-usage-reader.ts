import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { tmpdir } from 'node:os'
import type { PlanUsageReading } from '../../../domain/plan-usage.js'
import { claudeReadWindows } from './plan-usage.js'
import { CLAUDE_BIN } from './runtime.js'

/**
 * The plan limits of a Claude Code sign-in while no session reports them: one Claude Code process in the
 * subscription's folder, asked for its usage and closed again. It sends no prompt, so it spends nothing of the plan.
 * It starts from the environment a session starts from (the host passes it in: pty-bridge.ts baseAgentEnv), never the
 * host's own: a key, token or endpoint in the host's shell would have it read another account than the folder's.
 *
 * The read is the SDK's experimental one: this is the only place that names it. A Claude Code without it, a refusal or
 * no answer in time is no reading (null), never an error.
 */

export const USAGE_METHOD = 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET'
const READ_TIMEOUT_MS = 15_000

/** What a usage read needs of a query: the read (absent in a Claude Code without it) and its end. */
export interface UsageQuery {
  [USAGE_METHOD]?: (opts: { skipBehaviors: boolean }) => Promise<unknown>
  close(): void
}

export interface UsageQueryOptions {
  configDir: string
  /** The whole environment of the process. */
  env: Record<string, string>
}

/** A Claude Code process in the folder with no prompt, no tools, no settings and no session kept. */
export function openUsageQuery({ env }: UsageQueryOptions): UsageQuery {
  let release = () => {}
  const released = new Promise<void>((resolve) => { release = resolve })
  // A prompt stream that says nothing and ends with the read.
  async function* nothing(): AsyncGenerator<SDKUserMessage> {
    await released
  }
  const running = query({
    prompt: nothing(),
    options: {
      cwd: tmpdir(),
      env,
      pathToClaudeCodeExecutable: CLAUDE_BIN,
      tools: [],
      persistSession: false,
      settingSources: [],
    },
  })
  const read: unknown = Reflect.get(running, USAGE_METHOD)
  return {
    ...(typeof read === 'function' ? { [USAGE_METHOD]: (opts: { skipBehaviors: boolean }) => (read as (o: typeof opts) => Promise<unknown>).call(running, opts) } : {}),
    close: () => {
      release()
      running.close()
    },
  }
}

/**
 * The plan limits of the sign-in in `configDir`, read by a process with `baseEnv` and the folder; null when Claude Code
 * has none to say or does not answer in time.
 */
export async function readClaudePlanUsage(configDir: string, baseEnv: Record<string, string>, timeoutMs = READ_TIMEOUT_MS, open: (options: UsageQueryOptions) => UsageQuery = openUsageQuery): Promise<PlanUsageReading | null> {
  let timer: NodeJS.Timeout | undefined
  let usage: UsageQuery | null = null
  try {
    usage = open({ configDir, env: { ...baseEnv, CLAUDE_CONFIG_DIR: configDir } })
    const read = usage[USAGE_METHOD]
    if (!read) return null
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs) })
    const answer = await Promise.race([read.call(usage, { skipBehaviors: true }), timeout])
    return claudeReadWindows(answer)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    usage?.close()
  }
}
