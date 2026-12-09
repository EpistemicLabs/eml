import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { COCKPIT_HOME, CONFIG_FILE } from './paths.js'
import { isSpaceColor, type SpaceColor } from './domain/space-color.js'
import { parseSpaceUse, type SpaceUse } from './domain/space-use.js'
import { HOME_LOGIN_ID, LOGIN_ID } from './domain/login.js'

/**
 * Cockpit-local config: the loopback brain tokens (on-disk, chmod 600, never
 * exposed to the browser), the home's human and agents, and whether the
 * first-run onboarding session is still to be opened. Distinct from
 * ~/.eml-app/config (the web app's hosted-brain token) so the two never
 * clobber each other. The loopback baseUrl is NOT stored — it is a fresh
 * dynamic port each run, computed at boot.
 *
 * v0.21 (decision cockpit-identity-agent-brain): every agent is its own brain
 * (agents.ts), a space holds work only and binds one agent (`agent` on the
 * main space, `agent` on each entry of `spaces`). A home from before agent
 * brains has no `handle` and no `agents` until the agent upgrade sets them.
 */

export interface CockpitConfig {
  /** Token of the main brain (the one the home was provisioned with). */
  token: string
  /**
   * 'pending' from the first-run setup until the getting-started session has
   * opened (onboarding.ts). Absent on homes made before it existed = done.
   */
  onboarding?: 'pending' | 'done'
  /** Display name of the main space (Settings › Spaces); absent = "Main". */
  mainName?: string
  /** Colour of the main space (Settings › Spaces); absent = grey. */
  mainColor?: SpaceColor
  /** The subscriptions selected for the main space. */
  mainUse?: SpaceUse
  /**
   * The home's human: the handle every brain token is issued under, so
   * ingested_by names them in every brain. Set by the first-run setup or the
   * agent upgrade; absent before the upgrade.
   */
  handle?: string
  /**
   * The home's human as people read it (Settings, an agent's profile of
   * them): set with the handle at first run; a home made before it existed
   * gets it once at host start (provision.ts fillHumanName). One home is one
   * human, so every space shows this one (decision person-lives-in-the-home).
   */
  name?: string
  /** The agent the main space binds (an id of `agents`); absent = none bound. */
  agent?: string
  /**
   * Further local brain spaces (brain-space.ts): token, display name, the
   * bound agent and the colour the user chose for this cockpit (absent = grey)
   * each; which brain a token belongs to comes from control.db at boot.
   * Absent = main only.
   */
  spaces?: Array<{ token: string; name?: string; agent?: string; color?: SpaceColor; login?: string; use?: SpaceUse }>
  /**
   * The logins the user added (domain/login.ts), each with its folders under
   * logins/<id>/. The home login is not listed: it is always there, with the
   * home's original folders. Absent = the home login alone.
   */
  logins?: Array<{ id: string; label: string }>
  /** The home login's name in Settings; absent = "My login". */
  homeLoginLabel?: string
  /** The login a space that names none runs on; absent = the home login. */
  defaultLogin?: string
  /**
   * The login the main space runs on (`login` on each entry of `spaces` for
   * the others); absent = the default. A name no login has is kept: the
   * space's sessions then stop with the reason instead of falling back.
   */
  mainLogin?: string
  /**
   * The order the user gave the spaces in the header (brain-space.ts
   * ordered): space ids, main included. A space it does not name follows in
   * the order of the config. Absent = the config's order, main first.
   */
  spaceOrder?: string[]
  /**
   * The home's agent brains (agents.ts): one brain per agent, named after the
   * agent id in control.db, with a token the host alone holds. `runtime`: the
   * agent runs in a runtime of its own (domain/agent-runtime.ts), set by `agent
   * create`; a record gone missing then stops its sessions. Absent = the home's.
   */
  agents?: Array<{ id: string; token: string; runtime?: true }>
  /** What brain hygiene has offered per brain (brain id → state; brain-hygiene.ts). */
  hygiene?: Record<string, HygieneState>
  /** The cockpit's own plugins the user switched on or off (plugins-api.ts); absent = the plugin's default. */
  plugins?: Record<string, boolean>
}

/** When the hygiene banner was last started for one brain. */
export interface HygieneState {
  /** The brain schema whose migration findings were offered. */
  offeredSchema?: number
  /** When due reviews were last offered (ISO). */
  reviewsOfferedAt?: string
}

/**
 * An agent id: the brain's name in control.db, the agent.<id> scope and, after
 * the release merge, the id of the agent's runtime layer — one rule for all.
 */
export const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,62}$/

/** A human handle: the token name and ingested_by, as the op log binds it (core HANDLE). */
export const HANDLE = /^[a-z0-9_-]{1,63}$/

/** What the home login is called until the user renames it. */
export const HOME_LOGIN_LABEL = 'My login'

const loginOf = <K extends string>(key: K, value: unknown): { [P in K]?: string } =>
  (typeof value === 'string' && LOGIN_ID.test(value) ? { [key]: value } : {}) as { [P in K]?: string }

const agentOf = (value: unknown): { agent: string } | Record<string, never> =>
  typeof value === 'string' && AGENT_ID.test(value) ? { agent: value } : {}

function readSpaceUse<K extends string>(key: K, raw: unknown): Partial<Record<K, SpaceUse>> {
  const use = parseSpaceUse(raw)
  return use === undefined ? {} : { [key]: use } as Record<K, SpaceUse>
}

export async function readCockpitConfig(): Promise<CockpitConfig | null> {
  try {
    const raw = await fs.readFile(CONFIG_FILE, 'utf8')
    const parsed = JSON.parse(raw) as Partial<CockpitConfig>
    if (!parsed.token) return null
    const spaces = Array.isArray(parsed.spaces)
      ? parsed.spaces
          .filter((s): s is { token: string; name?: string; agent?: string; color?: SpaceColor; login?: string; use?: SpaceUse } => !!s && typeof s.token === 'string' && !!s.token)
          .map((s) => ({
            token: s.token,
            ...(typeof s.name === 'string' && s.name.trim() ? { name: s.name.trim() } : {}),
            ...agentOf(s.agent),
            ...(isSpaceColor(s.color) ? { color: s.color } : {}),
            ...loginOf('login', s.login),
            ...readSpaceUse('use', s.use),
          }))
      : []
    const spaceOrder = Array.isArray(parsed.spaceOrder) ? parsed.spaceOrder.filter((id): id is string => typeof id === 'string' && !!id) : []
    const agents = Array.isArray(parsed.agents)
      ? parsed.agents
          .filter((a): a is { id: string; token: string; runtime?: true } => !!a && typeof a.id === 'string' && AGENT_ID.test(a.id) && typeof a.token === 'string' && !!a.token)
          .map((a) => ({ id: a.id, token: a.token, ...(a.runtime === true ? { runtime: true as const } : {}) }))
      : []
    return {
      token: parsed.token,
      ...(parsed.onboarding === 'pending' || parsed.onboarding === 'done' ? { onboarding: parsed.onboarding } : {}),
      ...(typeof parsed.mainName === 'string' && parsed.mainName.trim() ? { mainName: parsed.mainName.trim() } : {}),
      ...(typeof parsed.handle === 'string' && HANDLE.test(parsed.handle) ? { handle: parsed.handle } : {}),
      ...(typeof parsed.name === 'string' && parsed.name.trim() ? { name: parsed.name.trim() } : {}),
      ...agentOf(parsed.agent),
      ...(isSpaceColor(parsed.mainColor) ? { mainColor: parsed.mainColor } : {}),
      ...readSpaceUse('mainUse', parsed.mainUse),
      ...(spaces.length ? { spaces } : {}),
      ...(spaceOrder.length ? { spaceOrder } : {}),
      ...(agents.length ? { agents } : {}),
      ...(readHygiene(parsed.hygiene) ?? {}),
      ...(readPlugins(parsed.plugins) ?? {}),
      ...(readLogins(parsed.logins) ?? {}),
      ...(typeof parsed.homeLoginLabel === 'string' && parsed.homeLoginLabel.trim() ? { homeLoginLabel: parsed.homeLoginLabel.trim() } : {}),
      ...loginOf('defaultLogin', parsed.defaultLogin),
      ...loginOf('mainLogin', parsed.mainLogin),
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

function readLogins(raw: unknown): { logins: Array<{ id: string; label: string }> } | null {
  if (!Array.isArray(raw)) return null
  const logins: Array<{ id: string; label: string }> = []
  for (const entry of raw as unknown[]) {
    if (!entry || typeof entry !== 'object') continue
    const { id, label } = entry as Record<string, unknown>
    if (typeof id !== 'string' || !LOGIN_ID.test(id) || id === HOME_LOGIN_ID || logins.some((l) => l.id === id)) continue
    if (typeof label !== 'string' || !label.trim()) continue
    logins.push({ id, label: label.trim() })
  }
  return logins.length ? { logins } : null
}

function readPlugins(raw: unknown): { plugins: Record<string, boolean> } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const plugins = Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, boolean] => typeof e[1] === 'boolean'))
  return Object.keys(plugins).length ? { plugins } : null
}

function readHygiene(raw: unknown): { hygiene: Record<string, HygieneState> } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, HygieneState> = {}
  for (const [brainId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const { offeredSchema, reviewsOfferedAt } = value as Record<string, unknown>
    out[brainId] = {
      ...(typeof offeredSchema === 'number' && Number.isInteger(offeredSchema) ? { offeredSchema } : {}),
      ...(typeof reviewsOfferedAt === 'string' ? { reviewsOfferedAt } : {}),
    }
  }
  return Object.keys(out).length ? { hygiene: out } : null
}

// Every write goes through one chain, so a read-modify-write (updateCockpitConfig)
// never interleaves with another write: two at once would each read the old file
// and the later write would drop the earlier change.
let writes: Promise<unknown> = Promise.resolve()

function serialised<T>(fn: () => Promise<T>): Promise<T> {
  const run = writes.then(fn, fn)
  writes = run.catch(() => {})
  return run
}

/** Replace the whole config (first-run provisioning, the agent upgrade); keys the type does not know stay in the file. */
export function writeCockpitConfig(config: CockpitConfig): Promise<void> {
  return serialised(() => writeConfigFile(config))
}

/**
 * Change the config: `change` gets the current config (null when there is none)
 * and returns the new one, or null to leave the file as it is. Serialised with
 * every other write; resolves to what was written.
 */
export function updateCockpitConfig(
  change: (config: CockpitConfig | null) => CockpitConfig | null,
  beforeWrite?: () => () => void,
): Promise<CockpitConfig | null> {
  return serialised(async () => {
    const next = change(await readCockpitConfig())
    if (next) {
      const undo = beforeWrite?.()
      try {
        await writeConfigFile(next)
      } catch (err) {
        undo?.()
        throw err
      }
    }
    return next
  })
}

/**
 * The config file as it is, keys the type does not know included: only for the migration's readers of the login
 * model of 0.26/0.27 (infrastructure/runtime-migration-legacy.ts). Null when there is none or it can't be read.
 */
export async function readRawCockpitConfig(): Promise<Record<string, unknown> | null> {
  try {
    const raw = JSON.parse(await fs.readFile(CONFIG_FILE, 'utf8')) as unknown
    return isObject(raw) ? raw : null
  } catch {
    return null
  }
}

/**
 * Change the config file as it is, in the one write chain (updateCockpitConfig): only for the migration's take-back
 * of a run of 0.26/0.27 that added a login (infrastructure/runtime-migration-legacy.ts). `change` returns null to
 * leave the file as it is.
 */
export function updateRawCockpitConfig(change: (raw: Record<string, unknown> | null) => Record<string, unknown> | null): Promise<void> {
  return serialised(async () => {
    const next = change(await readRawCockpitConfig())
    if (next) await writeRawConfigFile(next)
  })
}

type SpaceEntry = NonNullable<CockpitConfig['spaces']>[number]

/** Every key the config's type knows, top level and per space entry: a write that leaves one out removes it. */
const CONFIG_KEYS: Record<keyof CockpitConfig, true> = {
  token: true, onboarding: true, mainName: true, mainColor: true, mainUse: true, handle: true, name: true, agent: true, spaces: true,
  logins: true, homeLoginLabel: true, defaultLogin: true, mainLogin: true,
  spaceOrder: true, agents: true, hygiene: true, plugins: true,
}
const SPACE_KEYS: Record<keyof SpaceEntry, true> = { token: true, name: true, agent: true, color: true, login: true, use: true }
/** Keys of earlier versions that are gone for good: a write drops them (the task system switch). */
const RETIRED_KEYS = new Set(['mainTaskSystem'])
const RETIRED_SPACE_KEYS = new Set(['taskSystem'])

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** What the file holds that the type does not know: kept as it is, top level and per space entry (by token). */
function unknownKeys(raw: unknown): { top: Record<string, unknown>; spaces: Map<string, Record<string, unknown>> } {
  const top: Record<string, unknown> = {}
  const spaces = new Map<string, Record<string, unknown>>()
  if (!isObject(raw)) return { top, spaces }
  for (const [key, value] of Object.entries(raw)) if (!(key in CONFIG_KEYS) && !RETIRED_KEYS.has(key)) top[key] = value
  for (const entry of Array.isArray(raw.spaces) ? raw.spaces : []) {
    if (!isObject(entry) || typeof entry.token !== 'string') continue
    const extra = Object.fromEntries(Object.entries(entry).filter(([key]) => !(key in SPACE_KEYS) && !RETIRED_SPACE_KEYS.has(key)))
    if (Object.keys(extra).length > 0) spaces.set(entry.token, extra)
  }
  return { top, spaces }
}

/**
 * The config as it is written: what the type knows from `config`, and every key it does not know from the file as it
 * is (a newer version's, or the login keys of 0.26/0.27 the migration and a rollback to them read).
 */
async function withUnknownKeys(config: CockpitConfig): Promise<Record<string, unknown>> {
  let raw: unknown = null
  try { raw = JSON.parse(await fs.readFile(CONFIG_FILE, 'utf8')) } catch { /* none yet, or unreadable: nothing to keep */ }
  const { top, spaces } = unknownKeys(raw)
  return {
    ...top,
    ...config,
    ...(config.spaces ? { spaces: config.spaces.map((space) => ({ ...spaces.get(space.token), ...space })) } : {}),
  }
}

async function writeConfigFile(config: CockpitConfig): Promise<void> {
  await writeRawConfigFile(await withUnknownKeys(config))
}

async function writeRawConfigFile(config: Record<string, unknown>): Promise<void> {
  await fs.mkdir(COCKPIT_HOME, { recursive: true, mode: 0o700 })
  // Write a temp file and rename it over the config: writeFile truncates first,
  // so a reader outside the write chain could otherwise see an empty file.
  const tmp = `${CONFIG_FILE}.${process.pid}.tmp`
  await fs.writeFile(tmp, JSON.stringify(config, null, 2), { mode: 0o600 })
  await fs.chmod(tmp, 0o600).catch(() => {})
  await fs.rename(tmp, CONFIG_FILE)
  await fs.chmod(COCKPIT_HOME, 0o700).catch(() => {})
}
