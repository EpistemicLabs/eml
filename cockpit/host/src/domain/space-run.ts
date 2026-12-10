import { PROVIDER_IDS, type ProviderId } from './agent-provider.js'
import { DEFAULT_CODEX, parseCodexChoices, type AgentRecord, type CodexChoices } from './agent-runtime.js'

/**
 * What a space's sessions start with and may do, kept per space next to the subscriptions it runs on (the cockpit
 * config's `mainRun` and `spaces[].run`): the CLI its new sessions start with, Ask before risky actions, Chrome, and
 * Codex's network in the sandbox and reasoning effort. Unattended runs keep their own rules (always auto), sessions
 * started by another session always ask, and a running session keeps what it started with.
 *
 * Until 0.28.0-alpha.3 these were the agent's (its record keeps them, unread): a space without its own takes its
 * agent's values once (runOfRecord).
 */
export interface SpaceRun {
  start: ProviderId
  ask: boolean
  chrome: boolean
  codex: CodexChoices
}

export const DEFAULT_RUN: SpaceRun = Object.freeze({ start: 'claude', ask: true, chrome: true, codex: Object.freeze({ ...DEFAULT_CODEX }) }) as SpaceRun

const isProvider = (value: unknown): value is ProviderId => (PROVIDER_IDS as readonly unknown[]).includes(value)

/** A stored one as read from the config: a part missing or wrong takes its default; undefined when there is none. */
export function parseSpaceRun(raw: unknown): SpaceRun | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const given = raw as Record<string, unknown>
  const codex = given.codex === undefined ? null : parseCodexChoices(given.codex, DEFAULT_CODEX, 'codex', false)
  return {
    start: isProvider(given.start) ? given.start : DEFAULT_RUN.start,
    ask: typeof given.ask === 'boolean' ? given.ask : DEFAULT_RUN.ask,
    chrome: typeof given.chrome === 'boolean' ? given.chrome : DEFAULT_RUN.chrome,
    codex: codex && 'codex' in codex ? codex.codex : { ...DEFAULT_RUN.codex },
  }
}

const KEYS = new Set(['start', 'ask', 'chrome', 'codex'])

/** A change asked for (Settings › Spaces): a part of it over `current`, or what is wrong with it. */
export function changeSpaceRun(current: SpaceRun, change: unknown): { run: SpaceRun } | { problem: string } {
  if (!change || typeof change !== 'object' || Array.isArray(change)) return { problem: 'run must be an object' }
  const given = change as Record<string, unknown>
  const unknown = Object.keys(given).find((key) => !KEYS.has(key))
  if (unknown) return { problem: `${unknown} is not a session setting of a space` }
  if (given.start !== undefined && !isProvider(given.start)) return { problem: `start must be one of ${PROVIDER_IDS.join(', ')}` }
  for (const key of ['ask', 'chrome'] as const) {
    if (given[key] !== undefined && typeof given[key] !== 'boolean') return { problem: `${key} must be true or false` }
  }
  let codex = current.codex
  if (given.codex !== undefined) {
    const read = parseCodexChoices(given.codex, current.codex)
    if ('problem' in read) return read
    codex = read.codex
  }
  return {
    run: {
      start: (given.start as ProviderId | undefined) ?? current.start,
      ask: (given.ask as boolean | undefined) ?? current.ask,
      chrome: (given.chrome as boolean | undefined) ?? current.chrome,
      codex,
    },
  }
}

/** What a space without its own takes from its agent's record as it is (the defaults without one). */
export function runOfRecord(record: AgentRecord | null): SpaceRun {
  if (!record) return { ...DEFAULT_RUN, codex: { ...DEFAULT_RUN.codex } }
  if (record.version !== 2) return { ...DEFAULT_RUN, chrome: record.chrome, codex: { ...DEFAULT_RUN.codex } }
  return { start: record.start, ask: record.ask, chrome: record.chrome, codex: { ...record.codex } }
}

/** The part of the cockpit config the carry reads and writes: the main space's agent and run, and the other spaces. */
interface RunsOfSpaces {
  agent?: string
  mainRun?: SpaceRun
  spaces?: Array<{ agent?: string; run?: SpaceRun }>
}

/**
 * The one-time carry of 0.28.0-alpha.3: every space without its own run takes its agent's values as they are now (the
 * defaults without a readable record); a space with its own keeps it. The config with them, or null when every space
 * has its own already (nothing to write).
 */
export function carriedRuns<C extends RunsOfSpaces>(config: C, recordOf: (agentId: string) => AgentRecord | null): C | null {
  const of = (agent: string | undefined) => runOfRecord(agent ? recordOf(agent) : null)
  const spaces = config.spaces ?? []
  if (config.mainRun && spaces.every((space) => space.run)) return null
  return {
    ...config,
    mainRun: config.mainRun ?? of(config.agent),
    ...(config.spaces ? { spaces: spaces.map((space) => (space.run ? space : { ...space, run: of(space.agent) })) } : {}),
  }
}
