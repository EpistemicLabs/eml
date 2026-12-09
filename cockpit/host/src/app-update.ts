import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { AGENTS_DIR, APP_DIR, BACKUPS_DIR, CONFIG_FILE, HOST_ROOT } from './paths.js'
import { PROVIDER_IDS } from './domain/agent-provider.js'
import { accountFolderOf } from './domain/runtime-migration.js'
import { parseSpaceUse } from './domain/space-use.js'
import { readAgentRuntime } from './infrastructure/agent-records.js'
import { subscriptionStore } from './infrastructure/subscription-store.js'
import { AccountApiError, fetchWithLogin } from './account.js'
import { platform } from './infrastructure/platform/index.js'
import { SERVICE_ENV } from './domain/autostart.js'
import { FS_RETRY, renameWithRetry } from './fs-retry.js'
import { compareVersions, isAppVersion, isPrerelease, isUpdateChannel, minorOf, type UpdateChannel } from './domain/app-version.js'

/**
 * The cockpit's own updater (decisions app-update-flow, cockpit-update-source).
 * An installed cockpit lives in its home:
 *
 *   <home>/app/versions/<v>/node_modules/eml-cockpit   an installed release, never modified
 *   <home>/app/current -> versions/<v>                 what the service runs (a junction on Windows)
 *   <home>/app/update.json                             current/previous, last check, last result
 *
 * Releases come from the EML account service, with the account login in
 * <home>/account (account.ts): it lists them per channel and hands each asset
 * out (tag v<X.Y.Z>; assets: the eml-cockpit and mcp-server tarballs +
 * SHA256SUMS). Without an account login there are no updates. The channel
 * picks which: stable (the default) takes the highest release, never a
 * pre-release; alpha takes the highest of the releases and pre-releases
 * (v<X.Y.Z>-alpha.<N>). Nothing installs on its own: the host only
 * checks; the user clicks Update. An update downloads and verifies both
 * tarballs, installs them into their own version folder, switches `current` in
 * one rename and exits — the service starts the new version, whose brain server
 * migrates the brain through the safety pipeline. The previous version stays
 * for "go back" (refused across a schema minor: the brain has moved on).
 *
 * A dev cockpit (run from source) has no updater.
 */

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const FIRST_CHECK_DELAY_MS = 60 * 1000
const LOCK_STALE_MS = 15 * 60 * 1000

const VERSIONS_DIR = path.join(APP_DIR, 'versions')
const CURRENT_LINK = path.join(APP_DIR, 'current')
const STATE_FILE = path.join(APP_DIR, 'update.json')
const LOCK_FILE = path.join(APP_DIR, '.lock')
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000

/** Where the service runs the host from when this cockpit is an installed app. */
export const CURRENT_HOST_ROOT = path.join(CURRENT_LINK, 'node_modules', 'eml-cockpit')

export interface UpdateResult {
  at: string
  outcome: 'updated' | 'rolled_back' | 'failed'
  from?: string
  to?: string
  error?: string
}

interface UpdateState {
  channel: UpdateChannel
  previous: string | null
  /** A version the user went back from — not offered again; a newer release is. */
  skipVersion: string | null
  lastCheckAt: string | null
  latest: { version: string; publishedAt: string | null } | null
  lastError: string | null
  lastResult: UpdateResult | null
}

export interface AppUpdateStatus {
  /** This host runs from <home>/app/versions/<v> — only then can it update itself. */
  managed: boolean
  channel: UpdateChannel
  current: string
  previous: string | null
  latest: UpdateState['latest']
  available: boolean
  lastCheckAt: string | null
  error: string | null
  lastResult: UpdateResult | null
  canRollback: boolean
  rollbackBlocked: string | null
  busy: boolean
}

const DEFAULT_STATE: UpdateState = { channel: 'stable', previous: null, skipVersion: null, lastCheckAt: null, latest: null, lastError: null, lastResult: null }

// --- versions -----------------------------------------------------------------

/** This host's own version. */
export function ownVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(HOST_ROOT, 'package.json'), 'utf8')) as { version?: string }
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

/** The version folder this host runs from, or null when it isn't an installed app of this home. */
function managedVersion(): string | null {
  try {
    const versions = fs.realpathSync(VERSIONS_DIR)
    const rel = path.relative(versions, fs.realpathSync(HOST_ROOT)).split(path.sep)
    if (rel.length === 3 && isAppVersion(rel[0]) && rel[1] === 'node_modules' && rel[2] === 'eml-cockpit') return rel[0]
  } catch { /* no app dir */ }
  return null
}

export function isManaged(): boolean {
  return process.env.EML_COCKPIT_DEV !== '1' && managedVersion() !== null
}

// --- state --------------------------------------------------------------------

function readState(): UpdateState {
  try {
    const state = { ...DEFAULT_STATE, ...(JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as Partial<UpdateState>) }
    return isUpdateChannel(state.channel) ? state : { ...state, channel: DEFAULT_STATE.channel }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

function writeState(patch: Partial<UpdateState>): UpdateState {
  const state = { ...readState(), ...patch }
  fs.mkdirSync(APP_DIR, { recursive: true })
  const tmp = `${STATE_FILE}.${randomBytes(4).toString('hex')}`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2))
  fs.renameSync(tmp, STATE_FILE)
  return state
}

// --- releases from the account service -------------------------------------------

function run(file: string, args: string[], opts: { cwd?: string; timeout?: number } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env = { ...process.env, PATH: [path.dirname(process.execPath), process.env.PATH, ...platform.toolDirs].filter(Boolean).join(path.delimiter) }
    execFile(file, args, { cwd: opts.cwd, env, timeout: opts.timeout ?? 30_000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = !err ? 0 : typeof err.code === 'number' ? err.code : 1
      resolve({ code, stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

interface ReleaseAsset { name: string; size: number }
export interface Release { version: string; publishedAt: string | null; assets: ReleaseAsset[]; body: string }

/** One release's "What's new" bullets, for the notes shown after an update. */
export interface ReleaseNotes { version: string; highlights: string[] }

/** The service's error as the updater shows it: without an account login there are no updates. */
function updateError(err: unknown): Error {
  if (err instanceof AccountApiError && err.code === 'NOT_SIGNED_IN') {
    return new Error('Sign in to your EML account (Settings › Account) to get updates.')
  }
  return err instanceof Error ? err : new Error(String(err))
}

/** The channel's releases as the account service lists them; entries that are no release are left out. */
async function listReleases(channel: UpdateChannel): Promise<Release[]> {
  let res: Response
  try {
    res = await fetchWithLogin(`/v1/releases?channel=${channel}`, { timeoutMs: 30_000 })
  } catch (err) {
    throw updateError(err)
  }
  if (!res.ok) throw new Error(`The account service answered ${res.status} for the releases.`)
  const body = await res.json() as { releases?: unknown }
  if (!Array.isArray(body.releases)) throw new Error('The account service sent no release list.')
  return body.releases.flatMap((raw: unknown) => {
    const r = raw as { version?: unknown; published_at?: unknown; assets?: unknown; body?: unknown }
    if (!isAppVersion(r.version)) return []
    if (channel === 'stable' && isPrerelease(r.version)) return []
    const assets = Array.isArray(r.assets) ? r.assets.flatMap((a: { name?: unknown; size?: unknown }) =>
      typeof a?.name === 'string' ? [{ name: a.name, size: typeof a.size === 'number' ? a.size : 0 }] : []) : []
    return [{ version: r.version, publishedAt: typeof r.published_at === 'string' ? r.published_at : null, assets, body: typeof r.body === 'string' ? r.body : '' }]
  })
}

/**
 * The bullets of a release body's "### What's new" section, as plain text.
 * scripts/check-release-notes.mjs requires that section with the same heading.
 */
export function extractReleaseHighlights(body: string): string[] {
  const lines = body.split(/\r?\n/)
  const start = lines.findIndex((line) => /^###\s+what['’]s new\s*$/i.test(line.trim()))
  if (start < 0) return []
  const end = lines.findIndex((line, i) => i > start && /^#{1,3}\s/.test(line.trim()))
  return lines.slice(start + 1, end < 0 ? undefined : end).flatMap((line) => {
    const bullet = line.match(/^\s*[-*+]\s+(.+)$/)
    // Markdown links and images keep their text; paired emphasis and code marks go, QWEN_HOME stays.
    const plain = bullet?.[1]
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/(\*\*|~~)(.+?)\1/g, '$2')
      .replace(/\*(\S(?:.*?\S)?)\*/g, '$1')
      .replace(/(?<!\w)__?(\S(?:.*?\S)?)__?(?!\w)/g, '$1')
      .trim()
    return plain ? [plain] : []
  })
}

/**
 * The notes of the releases an update went through: after `from`, up to and
 * including `to`, newest first; pre-releases only on the alpha channel. Read on
 * demand when the user opens them after an update; nothing is stored.
 */
export async function releaseNotesBetween(from: string, to: string): Promise<ReleaseNotes[]> {
  if (!isAppVersion(from) || !isAppVersion(to)) throw new Error('from and to must be X.Y.Z or X.Y.Z-pre')
  return (await listReleases(readState().channel))
    .filter((r) => compareVersions(r.version, from) > 0 && compareVersions(r.version, to) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version))
    .map((r) => ({ version: r.version, highlights: extractReleaseHighlights(r.body) }))
}

/** The newest release the channel offers: the highest version the account service lists for it. */
export async function findLatestRelease(channel: UpdateChannel): Promise<Release> {
  const releases = await listReleases(channel)
  if (releases.length === 0) throw new Error('No release found.')
  return releases.reduce((newest, r) => compareVersions(r.version, newest.version) > 0 ? r : newest)
}

/** Release v<version> as the channel lists it; an update installs nothing the channel does not list. */
export async function releaseFor(version: string): Promise<Release> {
  const channel = readState().channel
  const release = (await listReleases(channel)).find((r) => r.version === version)
  if (!release) throw new Error(`v${version} is not a release of the ${channel} channel.`)
  return release
}

/** One asset of release v<version> into `dest`, through the account service (a redirect to the file's short-lived link). */
async function download(version: string, asset: ReleaseAsset, dest: string): Promise<void> {
  let res: Response
  try {
    res = await fetchWithLogin(`/v1/releases/v${version}/assets/${encodeURIComponent(asset.name)}`, { timeoutMs: DOWNLOAD_TIMEOUT_MS })
  } catch (err) {
    throw updateError(err)
  }
  if (!res.ok || !res.body) throw new Error(`download ${asset.name} → HTTP ${res.status}`)
  await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(dest))
  const size = fs.statSync(dest).size
  if (asset.size && size !== asset.size) throw new Error(`${asset.name}: ${size} bytes, expected ${asset.size}`)
}

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(fs.createReadStream(file), hash)
  return hash.digest('hex')
}

// --- lock (one updater per home, also across processes) -----------------------------

function lockOwnerAlive(): boolean {
  const pid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim())
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function isBusy(): boolean {
  try {
    const age = Date.now() - fs.statSync(LOCK_FILE).mtimeMs
    return age <= LOCK_STALE_MS && lockOwnerAlive()
  } catch {
    return false
  }
}

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  fs.mkdirSync(APP_DIR, { recursive: true })
  if (!isBusy()) fs.rmSync(LOCK_FILE, { force: true })
  let fd: number
  try {
    fd = fs.openSync(LOCK_FILE, 'wx')
  } catch {
    return Promise.reject(new Error('an update of this cockpit is already running'))
  }
  fs.writeSync(fd, String(process.pid))
  fs.closeSync(fd)
  return fn().finally(() => fs.rmSync(LOCK_FILE, { force: true }))
}

// --- install ----------------------------------------------------------------------

/** Point `current` at versions/<v> (platform.switchDirLink: a symlink, a junction on Windows). */
function switchCurrent(version: string): void {
  platform.switchDirLink(path.join(VERSIONS_DIR, version), CURRENT_LINK)
}

/** Keep the running version and the one to go back to; drop older ones and stale staging dirs. */
function prune(keep: Array<string | null>): void {
  const names = new Set(keep.filter(Boolean) as string[])
  for (const name of fs.readdirSync(VERSIONS_DIR)) {
    if (!names.has(name)) fs.rmSync(path.join(VERSIONS_DIR, name), { recursive: true, force: true })
  }
  for (const name of fs.readdirSync(APP_DIR)) {
    if (name.startsWith('.staging-')) fs.rmSync(path.join(APP_DIR, name), { recursive: true, force: true })
  }
}

/**
 * Downloads the release's two tarballs and SHA256SUMS into `dir` and checks
 * the tarballs against their SHA256SUMS lines.
 */
export async function downloadVerified(release: Release, dir: string): Promise<void> {
  const v = release.version
  const want = [`eml-cockpit-${v}.tgz`, `engramprotocol-mcp-server-${v}.tgz`, 'SHA256SUMS']
  const assets = want.map((name) => {
    const asset = release.assets.find((a) => a.name === name)
    if (!asset) throw new Error(`release v${v} has no asset ${name}`)
    return asset
  })
  for (const asset of assets) await download(v, asset, path.join(dir, asset.name))
  const sums = new Map<string, string>()
  for (const line of fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').split('\n')) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/)
    if (m) sums.set(m[2], m[1])
  }
  for (const name of want.slice(0, 2)) {
    const expected = sums.get(name)
    if (!expected) throw new Error(`SHA256SUMS has no entry for ${name}`)
    if ((await sha256(path.join(dir, name))) !== expected) throw new Error(`${name}: checksum mismatch`)
  }
}

async function installRelease(release: Release): Promise<void> {
  const v = release.version
  const want = [`eml-cockpit-${v}.tgz`, `engramprotocol-mcp-server-${v}.tgz`]
  const staging = path.join(APP_DIR, `.staging-${v}-${randomBytes(4).toString('hex')}`)
  const tarballs = path.join(staging, 'tarballs')
  fs.mkdirSync(tarballs, { recursive: true })
  try {
    await downloadVerified(release, tarballs)

    fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify({ name: 'eml-cockpit-app', private: true }, null, 2) + '\n')
    const npm = platform.npm()
    const res = await run(npm.program, [...npm.args, 'install', '--no-fund', '--no-audit', '--omit=dev', `./tarballs/${want[1]}`, `./tarballs/${want[0]}`], { cwd: staging, timeout: 10 * 60_000 })
    if (res.code !== 0) throw new Error(`npm install failed: ${(res.stderr || res.stdout).trim().split('\n').slice(-3).join(' ')}`)

    const installed = JSON.parse(fs.readFileSync(path.join(staging, 'node_modules', 'eml-cockpit', 'package.json'), 'utf8')) as { version?: string }
    if (installed.version !== v) throw new Error(`installed eml-cockpit is ${installed.version}, expected ${v}`)
    if (!fs.existsSync(path.join(staging, 'node_modules', 'eml-cockpit', 'dist', 'index.js'))) throw new Error('installed eml-cockpit has no dist/index.js')

    const target = path.join(VERSIONS_DIR, v)
    fs.mkdirSync(VERSIONS_DIR, { recursive: true })
    fs.rmSync(target, { recursive: true, force: true, ...FS_RETRY })
    await renameWithRetry(staging, target)
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true, ...FS_RETRY })
    throw err
  }
}

/** Exit so the service (launchd, the Windows supervisor) starts the version `current` now points at. */
function restartSoon(): void {
  setTimeout(() => process.exit(0), 750).unref()
}

/**
 * Under the autostart service (service.ts) a plain exit restarts the host;
 * otherwise the user restarts it. Services installed before SERVICE_ENV are
 * known by their launchd label.
 */
function serviceManaged(): boolean {
  return process.env[SERVICE_ENV] === '1' || (process.env.XPC_SERVICE_NAME ?? '').startsWith('io.engramprotocol.cockpit.')
}

// --- public API -----------------------------------------------------------------

export function readAppUpdateStatus(guard?: MigrationRollbackGuard): AppUpdateStatus {
  const state = readState()
  const current = ownVersion()
  const managed = isManaged()
  // A check that was still running when the user switched to stable may have stored an alpha build.
  const latest = state.channel === 'stable' && state.latest && isPrerelease(state.latest.version) ? null : state.latest
  const previousInstalled = !!state.previous && fs.existsSync(path.join(VERSIONS_DIR, state.previous, 'node_modules', 'eml-cockpit'))
  // What a guard would refuse is said before the click, before the schema: it names the way back there is.
  let rollbackBlocked: string | null = previousInstalled && state.previous ? rollbackRefusal(state.previous, guard) : null
  if (!rollbackBlocked && previousInstalled && state.previous && minorOf(state.previous) !== minorOf(current) && compareVersions(state.previous, current) < 0) {
    rollbackBlocked = `v${state.previous} uses an older brain schema — going back needs the brain backup from before the update.`
  }
  return {
    managed,
    channel: state.channel,
    current,
    previous: previousInstalled ? state.previous : null,
    latest,
    available: managed && !!latest && compareVersions(latest.version, current) > 0 &&
      !(state.skipVersion && compareVersions(latest.version, state.skipVersion) <= 0),
    lastCheckAt: state.lastCheckAt,
    error: state.lastError,
    lastResult: state.lastResult,
    canRollback: managed && previousInstalled && !rollbackBlocked,
    rollbackBlocked,
    busy: isBusy(),
  }
}

/** Ask the account service for the newest release of the channel. Records the result; never installs. */
export async function checkForUpdate(): Promise<AppUpdateStatus> {
  if (!isManaged()) return readAppUpdateStatus()
  try {
    const release = await findLatestRelease(readState().channel)
    writeState({
      lastCheckAt: new Date().toISOString(),
      latest: { version: release.version, publishedAt: release.publishedAt },
      lastError: null,
    })
  } catch (err) {
    writeState({ lastCheckAt: new Date().toISOString(), lastError: (err as Error).message })
  }
  return readAppUpdateStatus()
}

/**
 * Switch the update channel. The release found on the other channel is
 * forgotten; the next check finds this channel's.
 */
export function setUpdateChannel(channel: unknown): string | null {
  if (!isUpdateChannel(channel)) return 'The update channel is stable or alpha.'
  writeState({ channel, latest: null })
  return null
}

/** True when v<version> is another schema minor than the running one: installing it migrates the brains (brain schema N ↔ release v0.N). */
export function changesBrainSchema(version: unknown): boolean {
  return isAppVersion(version) && minorOf(version) !== minorOf(ownVersion())
}

/** Install release v<version> and restart into it. */
export async function applyUpdate(version: unknown): Promise<{ restarting: boolean; status: AppUpdateStatus }> {
  if (!isManaged()) throw new Error('This cockpit runs from source — update it with git, not the updater.')
  if (!isAppVersion(version)) throw new Error('version must be X.Y.Z or X.Y.Z-pre')
  const current = ownVersion()
  if (compareVersions(version, current) <= 0) throw new Error(`v${version} is not newer than the running v${current}`)
  await withLock(async () => {
    try {
      await installRelease(await releaseFor(version))
      switchCurrent(version)
      writeState({ previous: current, skipVersion: null, lastError: null, lastResult: { at: new Date().toISOString(), outcome: 'updated', from: current, to: version } })
      prune([version, current])
    } catch (err) {
      writeState({ lastResult: { at: new Date().toISOString(), outcome: 'failed', from: current, to: version, error: (err as Error).message } })
      throw err
    }
  })
  const restarting = serviceManaged()
  if (restarting) restartSoon()
  return { restarting, status: readAppUpdateStatus() }
}

/** The agent runtime migration as the way back sees it (application/runtime-migration.ts). */
export interface MigrationRollbackGuard {
  /** clean: nothing of it is in force; applied: it is; unfinished: a run or an undo was cut off. */
  state(): 'clean' | 'applied' | 'unfinished'
  undo(): Promise<unknown>
  /** A step (alpha.1's to account folders, or the layout run) is in force or cut off. */
  hasSpaceSubscriptions?(): boolean
  /** The layout run (one folder per subscription) is in force or cut off. */
  hasSubscriptionFolders?(): boolean
  /** The layout run's undo alone, for going back to a version with the account folders but not the subscription folders. */
  undoFolders?(): Promise<unknown>
}

/** The first minor with the agents' own runtimes, and the first with the account folders of subscriptions per space. */
const RUNTIME_MINOR = 26
const ACCOUNT_FOLDERS_MINOR = 28
const NO_WAY_BACK = 'There is no way back below 0.26; restore the home from a backup made before the update.'
/** The first version with one folder per subscription: one before it knows the account folders at most. */
const SUBSCRIPTION_FOLDERS_VERSION = '0.28.0-alpha.2'
const knowsSubscriptionFolders = (version: string): boolean => isAppVersion(version) && compareVersions(version, SUBSCRIPTION_FOLDERS_VERSION) >= 0

const minorNumber = (version: string): number => {
  const match = /^(\d+)\.(\d+)\./.exec(version)
  if (!match) return Infinity
  return Number(match[1]) > 0 ? Infinity : Number(match[2])
}

/**
 * Whether the spaces chose browser sign-ins and none of them has an account folder of alpha.1 (one its agent's record
 * names, or agents/<id>/accounts/<sub>/<cli>-config on disk): alpha.1 would run none of them.
 */
function lacksAccountFolders(): boolean {
  let config: { agent?: string; mainUse?: unknown; spaces?: Array<{ agent?: string; use?: unknown }> }
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) as typeof config
  } catch {
    return false
  }
  const chosen = [{ agent: config.agent, use: parseSpaceUse(config.mainUse) }, ...(config.spaces ?? []).map((space) => ({ agent: space.agent, use: parseSpaceUse(space.use) }))]
    .flatMap(({ agent, use }) => (agent && use ? PROVIDER_IDS.flatMap((cli) => {
      const id = use[cli]
      return id && subscriptionStore.get(id)?.kind === 'signin' ? [{ agent, cli, id }] : []
    }) : []))
  if (chosen.length === 0) return false
  return !chosen.some(({ agent, cli, id }) => {
    if (fs.existsSync(accountFolderOf(AGENTS_DIR, agent, id, cli))) return true
    try {
      const record = readAgentRuntime(agent)
      return record.version === 2 && Boolean(record.accounts?.[cli]?.[id])
    } catch {
      return false
    }
  })
}

/** Whether the main space chose its subscriptions (mainUse): a home on the model of subscriptions per space. */
function spacesChose(): boolean {
  try {
    return Boolean((JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) as { mainUse?: unknown }).mainUse)
  } catch {
    return false
  }
}

/**
 * Whether the home was set up on a version with the account folders: its main space picks per space (mainUse) and no
 * run of the runtime migration was ever made in it (backups/agent-runtime/<stamp>/plan.json), so there is nothing to
 * undo. A home that ran the migration and undid its step is not one, whatever choices its spaces made since keep.
 */
function setUpOnThisVersion(): boolean {
  if (!spacesChose()) return false
  const runs = path.join(BACKUPS_DIR, 'agent-runtime')
  let entries: string[] = []
  try { entries = fs.readdirSync(runs) } catch { /* none */ }
  return !entries.some((entry) => fs.existsSync(path.join(runs, entry, 'plan.json')))
}

/**
 * Why going back to v<previous> is refused on this home before anything is tried; null when it may go (after the
 * steps' undo, for 0.26/0.27 and alpha.1). Below 0.26 there is no way back at all. 0.26/0.27 do not know the account
 * folders, alpha.1 not the subscription folders: what they do not know is undone first, which cannot happen while a
 * run is cut off, and a home set up on this version (it picks per space, and no migration ever ran: nothing to undo)
 * cannot be taken back below 0.28.
 */
export function rollbackRefusal(previous: string, guard: MigrationRollbackGuard | undefined): string | null {
  const minor = minorNumber(previous)
  if (minor >= ACCOUNT_FOLDERS_MINOR) {
    if (knowsSubscriptionFolders(previous)) return null
    if (guard?.state() === 'unfinished') return `v${previous} does not know one folder per subscription, and the runtime migration is in the middle of a run; start the cockpit once so it finishes, then go back.`
    // Neither its own step nor the layout run to undo, and no account folder for any browser sign-in a space chose.
    if (guard && !guard.hasSubscriptionFolders?.() && !guard.hasSpaceSubscriptions?.() && lacksAccountFolders()) {
      return `v${previous} keeps each space's sign-in in account folders this home does not have, and there is nothing to undo; restore the home from a backup made before the update.`
    }
    return null
  }
  if (minor < RUNTIME_MINOR) return NO_WAY_BACK
  if (guard?.state() === 'unfinished') return `v${previous} does not know the account folders, and the runtime migration is in the middle of a run; start the cockpit once so it finishes, then go back.`
  if (setUpOnThisVersion()) {
    return `v${previous} does not know the account folders this home was set up with, and there is nothing to undo; restore the home from a backup made before the update.`
  }
  return null
}

/**
 * Before going back to v<previous>: a version without the account folders would run the spaces on folders that are
 * gone. The steps are undone first (for the way back: the next start of a version with the model applies them again),
 * the layout run before alpha.1's step; for alpha.1, which knows the account folders, the layout run alone. Anything
 * rollbackRefusal names refuses.
 */
export async function beforeRollback(previous: string, guard: MigrationRollbackGuard | undefined): Promise<void> {
  const refusal = rollbackRefusal(previous, guard)
  if (refusal) throw new Error(refusal)
  if (minorNumber(previous) >= ACCOUNT_FOLDERS_MINOR) {
    // A version with the account folders but not the subscription folders: the layout run alone is undone.
    if (knowsSubscriptionFolders(previous) || !guard?.hasSubscriptionFolders?.() || !guard.undoFolders) return
    try {
      await guard.undoFolders()
    } catch (err) {
      throw new Error(`v${previous} does not know one folder per subscription, and that move could not be undone: ${(err as Error).message}`)
    }
    if (guard.hasSubscriptionFolders()) throw new Error('The move to one folder per subscription could not be undone completely; start the cockpit once, then try again.')
    return
  }
  if (!guard?.hasSpaceSubscriptions?.()) return
  try {
    await guard.undo()
  } catch (err) {
    throw new Error(`v${previous} does not know the account folders, and subscriptions per space could not be undone: ${(err as Error).message}`)
  }
  if (guard.hasSpaceSubscriptions()) throw new Error('The subscription migration could not be undone completely; start the cockpit once, then try again.')
}

/** Switch back to the previous version (same schema minor only) and restart; the runtime migration is undone first where it must be. */
export async function rollbackUpdate(guard?: MigrationRollbackGuard): Promise<{ restarting: boolean; status: AppUpdateStatus }> {
  const status = readAppUpdateStatus(guard)
  if (!status.managed) throw new Error('This cockpit runs from source — nothing to roll back.')
  if (!status.previous) throw new Error('No previous version to go back to.')
  if (status.rollbackBlocked) throw new Error(status.rollbackBlocked)
  const previous = status.previous
  await beforeRollback(previous, guard)
  await withLock(async () => {
    switchCurrent(previous)
    writeState({ previous: status.current, skipVersion: status.current, lastResult: { at: new Date().toISOString(), outcome: 'rolled_back', from: status.current, to: previous } })
  })
  const restarting = serviceManaged()
  if (restarting) restartSoon()
  return { restarting, status: readAppUpdateStatus() }
}

/** Background checks for an installed app: a minute after start, then every 6 hours. */
export function scheduleUpdateChecks(): void {
  if (!isManaged()) return
  const tick = () => { void checkForUpdate() }
  setTimeout(tick, FIRST_CHECK_DELAY_MS).unref()
  setInterval(tick, CHECK_INTERVAL_MS).unref()
}
