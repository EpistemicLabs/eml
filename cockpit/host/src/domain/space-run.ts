import { PROVIDER_IDS, type ProviderId } from './agent-provider.js'
import { DEFAULT_CODEX, parseCodexChoices, type AgentRecord, type CodexChoices } from './agent-runtime.js'

/**
 * What a space's sessions start with and may do, kept per space next to the subscriptions it runs on (the cockpit
 * config's `mainRun` and `spaces[].run`): the CLI its new sessions start with, Ask before risky actions, Chrome, and
 * Codex's network in the sandbox and reasoning effort. Unattended runs keep their own rules (always auto), sessions
 * started by another session always ask, and a running session keeps what it started with.
 *
 * Until 0.28.0-alpha.4 these were the agent's (its record keeps them, unread): a space without its own takes its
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
  /** The one-time carry of 0.28.0-alpha.4 is done: every space took its agent's values. */
  spaceRunsCarried?: true
}

/**
 * Every space without its own run. Until the one-time carry of 0.28.0-alpha.4 is done (spaceRunsCarried), it takes its
 * agent's values as its record holds them (`recordOf`; a space without an agent the defaults), and one whose record
 * can't be read keeps waiting: the carry is done, and marked, once no space waits. Once it is, a space without its own
 * (made since) takes those of its agent's other space, else the defaults; never the record's. The config with them and
 * how many spaces got one, or null when there is nothing to write.
 */
export function carriedRuns<C extends RunsOfSpaces>(config: C, recordOf: (agentId: string) => AgentRecord | null): { config: C; carried: number } | null {
  const spaces = config.spaces ?? []
  const done = config.spaceRunsCarried === true
  const others = [{ agent: config.agent, run: config.mainRun }, ...spaces]
  let carried = 0
  let waiting = false
  const runFor = (agent: string | undefined): SpaceRun | undefined => {
    if (done) return structuredClone(others.find((other) => other.run && other.agent === agent)?.run ?? DEFAULT_RUN)
    if (!agent) return runOfRecord(null)
    const record = recordOf(agent)
    if (!record) { waiting = true; return undefined }
    return runOfRecord(record)
  }
  const fill = (agent: string | undefined, run: SpaceRun | undefined): SpaceRun | undefined => {
    if (run) return run
    const next = runFor(agent)
    if (next) carried += 1
    return next
  }
  const mainRun = fill(config.agent, config.mainRun)
  const nextSpaces = spaces.map((space) => {
    const run = fill(space.agent, space.run)
    return run ? { ...space, run } : space
  })
  const mark = !done && !waiting
  if (carried === 0 && !mark) return null
  return {
    carried,
    config: {
      ...config,
      ...(mainRun ? { mainRun } : {}),
      ...(config.spaces ? { spaces: nextSpaces } : {}),
      ...(mark ? { spaceRunsCarried: true as const } : {}),
    },
  }
}
