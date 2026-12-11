import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { APP_DIR, HOST_ROOT } from './paths.js'
import { AccountApiError, fetchWithLogin } from './account.js'
import { platform } from './infrastructure/platform/index.js'
import { SERVICE_ENV } from './domain/autostart.js'
import { FS_RETRY, renameWithRetry } from './fs-retry.js'
import { FALLBACK_CHANNEL, compareVersions, inUpdateChannel, isAppVersion, isUpdateChannel, minorOf, offeredChannels, type UpdateChannel } from './domain/app-version.js'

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
 * pre-release; beta also the betas (v<X.Y.Z>-beta.<N>); alpha also the alpha
 * builds (v<X.Y.Z>-alpha.<N>). The account names the channels it may use
 * (/v1/me); a check on one the service refuses moves the cockpit to beta, with
 * a notice. Nothing installs on its own: the host only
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
  /** The channels the account may use, as /v1/me last named them; null until it did. */
  allowedChannels: UpdateChannel[] | null
  /** Why a check moved the channel; cleared when the user picks one. */
  notice: string | null
}

export interface AppUpdateStatus {
  /** This host runs from <home>/app/versions/<v> — only then can it update itself. */
  managed: boolean
  channel: UpdateChannel
  /** The channels the user may pick. */
  channels: UpdateChannel[]
  notice: string | null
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

const DEFAULT_STATE: UpdateState = { channel: 'stable', previous: null, skipVersion: null, lastCheckAt: null, latest: null, lastError: null, lastResult: null, allowedChannels: null, notice: null }

const MOVED_TO_BETA_NOTICE = 'Alpha is for internal accounts only. This cockpit now gets beta updates.'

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
    return {
      ...state,
      channel: isUpdateChannel(state.channel) ? state.channel : DEFAULT_STATE.channel,
      allowedChannels: Array.isArray(state.allowedChannels) ? state.allowedChannels.filter(isUpdateChannel) : null,
      notice: typeof state.notice === 'string' ? state.notice : null,
    }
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

/** The account service refused the channel's releases (403 channel_not_allowed): the account may not use it. */
class ChannelNotAllowedError extends Error {
  constructor(readonly channel: UpdateChannel) {
    super(`The ${channel} channel is not open to your account.`)
  }
}

async function refusesChannel(res: Response): Promise<boolean> {
  try {
    return ((await res.json()) as { error?: unknown }).error === 'channel_not_allowed'
  } catch {
    return false
  }
}

/** The channel's releases as the account service lists them; entries that are no release of the channel are left out. */
async function listReleases(channel: UpdateChannel): Promise<Release[]> {
  let res: Response
  try {
    res = await fetchWithLogin(`/v1/releases?channel=${channel}`, { timeoutMs: 30_000 })
  } catch (err) {
    throw updateError(err)
  }
  if (res.status === 403 && await refusesChannel(res)) throw new ChannelNotAllowedError(channel)
  if (!res.ok) throw new Error(`The account service answered ${res.status} for the releases.`)
  const body = await res.json() as { releases?: unknown }
  if (!Array.isArray(body.releases)) throw new Error('The account service sent no release list.')
  return body.releases.flatMap((raw: unknown) => {
    const r = raw as { version?: unknown; published_at?: unknown; assets?: unknown; body?: unknown }
    if (!isAppVersion(r.version)) return []
    if (!inUpdateChannel(r.version, channel)) return []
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
 * including `to`, newest first; only those the channel offers. Read on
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

export function readAppUpdateStatus(): AppUpdateStatus {
  const state = readState()
  const current = ownVersion()
  const managed = isManaged()
  // A check that was still running when the user switched channels may have stored a build of the other one.
  const latest = state.latest && !inUpdateChannel(state.latest.version, state.channel) ? null : state.latest
  const previousInstalled = !!state.previous && fs.existsSync(path.join(VERSIONS_DIR, state.previous, 'node_modules', 'eml-cockpit'))
  // What the guard refuses is said before the click, before the schema: it names the way back there is.
  let rollbackBlocked: string | null = previousInstalled && state.previous ? rollbackRefusal(state.previous) : null
  if (!rollbackBlocked && previousInstalled && state.previous && minorOf(state.previous) !== minorOf(current) && compareVersions(state.previous, current) < 0) {
    rollbackBlocked = `v${state.previous} uses an older brain schema — going back needs the brain backup from before the update.`
  }
  return {
    managed,
    channel: state.channel,
    channels: offeredChannels(state.allowedChannels, state.channel),
    notice: state.notice,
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

/** The channels the account may use, as /v1/me names them; null when the service did not say. */
async function readAllowedChannels(): Promise<UpdateChannel[] | null> {
  try {
    const res = await fetchWithLogin('/v1/me', { timeoutMs: 30_000 })
    if (res.status !== 200) return null
    const body = await res.json() as { channels?: unknown }
    return Array.isArray(body.channels) ? body.channels.filter(isUpdateChannel) : null
  } catch {
    return null
  }
}

/**
 * Ask the account service which channels the account may use and for the
 * newest release of the channel. Records the result; never installs. A channel
 * the account may not use moves the cockpit to beta, with a notice, and beta is
 * listed in the same check; a refused beta stays an error. A check whose channel
 * the user left while it ran records nothing: the result belongs to another channel.
 */
export async function checkForUpdate(): Promise<AppUpdateStatus> {
  if (!isManaged()) return readAppUpdateStatus()
  const allowed = await readAllowedChannels()
  if (allowed) writeState({ allowedChannels: allowed })
  let listed = readState().channel
  try {
    let release: Release
    try {
      release = await findLatestRelease(listed)
    } catch (err) {
      if (!(err instanceof ChannelNotAllowedError) || listed === FALLBACK_CHANNEL) throw err
      if (readState().channel !== listed) return readAppUpdateStatus()
      writeState({ channel: FALLBACK_CHANNEL, latest: null, notice: MOVED_TO_BETA_NOTICE })
      listed = FALLBACK_CHANNEL
      release = await findLatestRelease(listed)
    }
    if (readState().channel !== listed) return readAppUpdateStatus()
    writeState({
      lastCheckAt: new Date().toISOString(),
      latest: { version: release.version, publishedAt: release.publishedAt },
      lastError: null,
    })
  } catch (err) {
    if (readState().channel !== listed) return readAppUpdateStatus()
    writeState({ lastCheckAt: new Date().toISOString(), lastError: (err as Error).message })
  }
  return readAppUpdateStatus()
}

export interface ChannelRefusal {
  code: 'INVALID_INPUT' | 'CHANNEL_NOT_ALLOWED'
  message: string
}

/**
 * Switch the update channel, one of those offered to the account. The release
 * found on the other channel and the notice of a move are forgotten; the next
 * check finds this channel's.
 */
export function setUpdateChannel(channel: unknown): ChannelRefusal | null {
  if (!isUpdateChannel(channel)) return { code: 'INVALID_INPUT', message: 'The update channel is stable, beta or alpha.' }
  const state = readState()
  if (!offeredChannels(state.allowedChannels, state.channel).includes(channel)) {
    return { code: 'CHANNEL_NOT_ALLOWED', message: new ChannelNotAllowedError(channel).message }
  }
  writeState({ channel, latest: null, notice: null })
  return null
}

/** True when v<version> is another schema minor than the running one: installing it migrates the brains (brain schema N ↔ release v0.N). */
export function changesBrainSchema(version: unknown): boolean {
  return isAppVersion(version) && minorOf(version) !== minorOf(ownVersion())
}

/** The brain schema release v<version> runs (brain schema N ↔ release v0.N), or null for a version outside that line. */
export function brainSchemaOf(version: unknown): number | null {
  if (!isAppVersion(version)) return null
  const [major, minor] = version.split('.').map(Number)
  return major === 0 && Number.isInteger(minor) ? minor : null
}

/**
 * Install release v<version> and restart into it. `beforeSwitch` runs once the
 * release is downloaded, checked and unpacked, right before the cockpit switches
 * to it: what has to happen only when the update will run (the crossing of the
 * shared brains); when it throws, nothing is switched.
 */
export async function applyUpdate(version: unknown, beforeSwitch?: () => Promise<void>): Promise<{ restarting: boolean; status: AppUpdateStatus }> {
  if (!isManaged()) throw new Error('This cockpit runs from source — update it with git, not the updater.')
  if (!isAppVersion(version)) throw new Error('version must be X.Y.Z or X.Y.Z-pre')
  const current = ownVersion()
  if (compareVersions(version, current) <= 0) throw new Error(`v${version} is not newer than the running v${current}`)
  await withLock(async () => {
    try {
      await installRelease(await releaseFor(version))
      await beforeSwitch?.()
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

/**
 * The first version with one folder per subscription (0.28.0-alpha.2 and alpha.3 are releases without them): no version
 * before it runs on a home it laid out.
 */
const SUBSCRIPTION_FOLDERS_VERSION = '0.28.0-alpha.4'

/**
 * Why going back to v<previous> is refused; null when it may go. A version before 0.28.0-alpha.4 does not know the
 * subscriptions' folders this version runs every space on, and nothing takes them back: the way back is the backup
 * made before the update, the snapshot of this version's first run (tests/runtime-migration-way-back.test.ts).
 */
export function rollbackRefusal(previous: string): string | null {
  if (isAppVersion(previous) && compareVersions(previous, SUBSCRIPTION_FOLDERS_VERSION) >= 0) return null
  return `There is no way back to v${previous} in the app. Go back by the backup made before the update: stop the cockpit, copy the files of snapshot/ in this version's first run in backups/agent-runtime/ back to where its files.json says, move this version's runs, subscriptions/ and chats/ out of the home, then install v${previous} with the installer. The release notes of 0.28.0-alpha.4 have the steps.`
}

/** Switch back to the previous version (same schema minor only) and restart. */
export async function rollbackUpdate(): Promise<{ restarting: boolean; status: AppUpdateStatus }> {
  const status = readAppUpdateStatus()
  if (!status.managed) throw new Error('This cockpit runs from source — nothing to roll back.')
  if (!status.previous) throw new Error('No previous version to go back to.')
  if (status.rollbackBlocked) throw new Error(status.rollbackBlocked)
  const previous = status.previous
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
