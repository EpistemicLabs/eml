import type { ProviderId, SessionAgentRuntime } from '../../src/domain/agent-provider.js'

/** The folders of a fake own runtime, one per agent CLI. */
export const TEST_DIRS: Record<ProviderId, string> = { claude: '/c', codex: '/x', qwen: '/q' }

/** Why a fake space without an agent of its own runtime starts nothing (agent-runtime.ts unboundSpaceRuntime's default reason). */
export const UNBOUND_REASON = 'Bind an agent with its own runtime in Settings › Spaces.'

/**
 * A fake own runtime of an agent (agent-runtime.ts kind 'own'): its sessions run in `configDirs` (TEST_DIRS unless
 * given) and nothing stops them unless `problem` says so. Fields given replace the defaults.
 */
export function fakeOwnRuntime(fields: Partial<SessionAgentRuntime> = {}): SessionAgentRuntime & { kind: 'own'; record: null } {
  return { kind: 'own', record: null, id: 'test-agent', configDirs: { ...TEST_DIRS }, tempDir: '', chrome: false, problem: () => null, setProblem: () => {}, ...fields }
}

/**
 * A fake unbound runtime (agent-runtime.ts unboundSpaceRuntime): no folders, every session refused with `reason`.
 * Built here rather than imported, since agent-runtime.ts reads the home at import time and a test sets the home
 * before it loads the modules.
 */
export function fakeUnboundRuntime(reason: string = UNBOUND_REASON): { kind: 'unbound'; configDirs: Partial<Record<ProviderId, string>>; problem(provider: ProviderId): string } {
  return { kind: 'unbound', configDirs: {}, problem: () => reason }
}

/**
 * A fake space with the runtime every space has (agent-runtime.ts): the own runtime given (fields over
 * fakeOwnRuntime's defaults), else an unbound one that starts nothing.
 */
export function withRuntime<S extends object>(space: S, own?: object | null): S & { runtime: object } {
  return Object.assign(space, { runtime: own ? { ...fakeOwnRuntime(), ...own } : fakeUnboundRuntime() })
}
