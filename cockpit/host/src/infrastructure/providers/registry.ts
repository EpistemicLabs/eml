import type { AgentProvider, ProviderId } from '../../domain/agent-provider.js'
import { createClaudeProvider } from './claude/index.js'
import { createCodexProvider } from './codex/index.js'
import { createQwenProvider } from './qwen/index.js'
import { platform } from '../platform/index.js'

/**
 * The providers a host on `os` runs sessions with, in their order. The host
 * passes its own Claude provider when it wraps it (the channel tools).
 */
export function defaultProviders(os: string, claude: AgentProvider = createClaudeProvider()): AgentProvider[] {
  return [
    claude,
    createCodexProvider(),
    // macOS (in Qwen Code's sandbox-exec sandbox) and Linux (without one, as Claude Code: qwen/index.ts).
    ...(os === 'darwin' || os === 'linux' ? [createQwenProvider()] : []),
  ]
}

export interface RegistryOptions {
  /** The provider a known session runs with (the ledger's record). */
  providerOf?: (sessionId: string) => ProviderId | undefined
  /**
   * The provider new sessions of a space start with: its agent's choice (Settings › Agents, "Starts with"), else the
   * cockpit-wide one of before. Absent space id: the main space.
   */
  preferred?: (spaceId?: string | null) => ProviderId | undefined
  providers?: AgentProvider[]
}

/**
 * The agent providers this host can run sessions with. A session keeps the
 * provider it was started with (the ledger records it); a new one starts with
 * the one it names, else the user's default.
 */
export class ProviderRegistry {
  private readonly providers: Map<ProviderId, AgentProvider>
  private readonly providerOf: (sessionId: string) => ProviderId | undefined
  private readonly preferred: (spaceId?: string | null) => ProviderId | undefined

  constructor(options: RegistryOptions = {}) {
    const providers = options.providers ?? defaultProviders(platform.os)
    this.providers = new Map(providers.map((provider) => [provider.id, provider]))
    this.providerOf = options.providerOf ?? (() => undefined)
    this.preferred = options.preferred ?? (() => undefined)
  }

  all(): AgentProvider[] {
    return [...this.providers.values()]
  }

  get(id: string): AgentProvider | undefined {
    return this.providers.get(id as ProviderId)
  }

  /**
   * The provider new sessions start with unless they name another: the user's
   * choice, else the first registered. A choice whose runtime cannot start
   * sessions right now (a failed update, a missing binary) falls back to the
   * first provider that can — a plain "New session" must not run into the
   * error of a CLI the user may not even be looking at.
   */
  default(spaceId?: string | null): AgentProvider {
    const preferred = this.preferred(spaceId)
    const chosen = (preferred && this.providers.get(preferred)) || this.all()[0]
    if (!chosen.runtime.problem()) return chosen
    return this.all().find((provider) => !provider.runtime.problem()) ?? chosen
  }

  /** The provider that runs — or ran — this session. */
  forSession(sessionId: string): AgentProvider {
    const id = this.providerOf(sessionId)
    return (id && this.providers.get(id)) || this.default()
  }
}
