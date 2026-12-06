import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes, randomUUID } from 'crypto'
import { openBridgeDatabase } from '../adapters/sqlite/bridge-database'
import { SqliteMessageStore } from '../adapters/sqlite/sqlite-message-store'
import { SqliteWakeQueue } from '../adapters/sqlite/sqlite-wake-queue'
import { SqliteOutboxStore } from '../adapters/sqlite/sqlite-outbox-store'
import { SqliteThreadStore } from '../adapters/sqlite/sqlite-thread-store'
import { SqliteJobIds } from '../adapters/sqlite/sqlite-job-ids'
import { SqliteAccountStateStore } from '../adapters/sqlite/sqlite-account-state'
import { SqliteChatStore } from '../adapters/sqlite/sqlite-chat-store'
import { FsMediaFiles } from '../adapters/fs/media-files'
import type { AccountStateStore } from '../ports/account-state-store'
import { CockpitHttpClient } from '../adapters/cockpit-http/cockpit-http-client'
import { z } from 'zod'
import type { ChannelAccount, ChannelAccounts } from '../ports/channel'
import type { ThreadAccount } from '@engramprotocol/channel-bridge-sdk'
import { adapterFor, threadAdapterFor } from './channel-adapters'
import { createBridgeApi } from './bridge-api'
import type { Log } from './bridge-api'
import { startBridgeLoop } from './bridge-loop'
import { listenToThreads, runThreadTick, TEXT_KEPT_MS } from './thread-loop'

const COLLECT_MS = 120_000
const EVERY_MS = 60_000

/**
 * Starts the bridge: its database and tokens in CHANNEL_BRIDGE_HOME, its API on loopback at
 * CHANNEL_BRIDGE_PORT, the cockpit at COCKPIT_URL with one token per space from
 * COCKPIT_JOB_TOKENS_DIR, the channel accounts from CHANNEL_BRIDGE_ACCOUNTS_FILE.
 */
export async function main(env: NodeJS.ProcessEnv = process.env): Promise<{ stop(): Promise<void> }> {
  const home = required(env, 'CHANNEL_BRIDGE_HOME')
  const port = Number(required(env, 'CHANNEL_BRIDGE_PORT'))
  const cockpitUrl = required(env, 'COCKPIT_URL')
  const tokensDir = required(env, 'COCKPIT_JOB_TOKENS_DIR')
  const accountsFile = required(env, 'CHANNEL_BRIDGE_ACCOUNTS_FILE')
  if (!Number.isInteger(port) || port <= 0) throw new Error('CHANNEL_BRIDGE_PORT must be a port number')

  const log: Log = (event, fields) => process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`)
  const spaces = spaceTokens(tokensDir)
  const listed = channelAccounts(accountsFile, spaces.map((entry) => entry.space), log)
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const db = openOwnerOnlyDatabase(home)
  const states = new SqliteAccountStateStore(db)
  const media = new FsMediaFiles(join(home, 'media'))
  const { mail: accounts, threads: threadAccounts, configured } = listed.create(states)
  // What an account that is gone kept (a chat channel's keys, its files) goes with it.
  await states.keepOnly(configured.map((entry) => entry.accountId))
  await media.keepOnly(configured.map((entry) => entry.accountId))
  const cockpit = new CockpitHttpClient({ url: cockpitUrl, spaces })
  const channels: ChannelAccounts = {
    account: (id) => accounts.find((account) => account.accountId === id) ?? null,
    inSpace: (space) => accounts.filter((account) => account.spaces.includes(space)),
  }
  const deps = {
    store: new SqliteMessageStore(db),
    wakes: new SqliteWakeQueue(db),
    outbox: new SqliteOutboxStore(db),
    jobIds: new SqliteJobIds(db),
    threads: new SqliteThreadStore(db),
    chats: new SqliteChatStore(db),
    media,
    threadAccounts,
    tasks: cockpit,
    jobs: cockpit,
    cockpit,
    channels,
    clock: { now: () => new Date().toISOString() },
    ids: { next: () => randomUUID() },
  }

  const api = createBridgeApi(deps, {
    toolToken: ownerOnlyToken(join(home, 'tool-token')),
    cockpitToken: ownerOnlyToken(join(home, 'cockpit-token')),
    log,
  })
  await new Promise<void>((resolve) => api.listen(port, '127.0.0.1', resolve))
  // Where the job tools find the bridge; it changes with the port.
  writeFileSync(join(home, 'url'), `http://127.0.0.1:${port}`, { mode: 0o600 })
  const loop = startBridgeLoop(deps, { accounts, collectMs: COLLECT_MS, everyMs: EVERY_MS, log })
  const threadOptions = { accounts: threadAccounts, collectMs: COLLECT_MS, log }
  await deps.threads.markPresent(configured, deps.clock.now())
  const listening = listenToThreads(deps, threadOptions)
  let ticking = false
  const threadTimer = setInterval(() => {
    if (ticking) return
    ticking = true
    void runThreadTick(deps, threadOptions).finally(() => { ticking = false })
  }, EVERY_MS)
  log('bridge.started', { accounts: accounts.length + threadAccounts.length })

  return {
    stop: async () => {
      loop.stop()
      clearInterval(threadTimer)
      listening.stop()
      await new Promise<void>((resolve) => api.close(() => resolve()))
      db.close()
    },
  }
}

/**
 * No account is left, so the bridge does not start: its threads count as gone, and what is kept no longer goes. What
 * the accounts kept (a chat channel's keys, its files) goes at once.
 */
export async function forgetThreads(home: string, now = new Date().toISOString()): Promise<void> {
  if (!existsSync(join(home, 'bridge.db'))) return
  const db = openOwnerOnlyDatabase(home)
  const threads = new SqliteThreadStore(db)
  await threads.markPresent([], now)
  await threads.deleteBefore(new Date(Date.parse(now) - TEXT_KEPT_MS).toISOString())
  await new SqliteAccountStateStore(db).keepOnly([])
  await new FsMediaFiles(join(home, 'media')).keepOnly([])
  db.close()
}

/** The bridge's database, readable by its owner only: it holds messages and a chat channel's keys. */
function openOwnerOnlyDatabase(home: string): ReturnType<typeof openBridgeDatabase> {
  const file = join(home, 'bridge.db')
  const db = openBridgeDatabase(file)
  for (const path of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(path)) chmodSync(path, 0o600)
  return db
}

/**
 * What every entry of the accounts file has; the rest belongs to the adapter its `type` names. An
 * account lists the spaces where its plugin is on (`spaces`); a file written before that names one
 * (`space`), which still reads.
 */
const accountsSchema = z.array(
  z.looseObject({
    type: z.string().min(1),
    accountId: z.string().min(1),
    space: z.string().min(1).optional(),
    // A chat account is listed on in no space while it is being linked: it keeps nothing then.
    spaces: z.array(z.string().min(1)).optional(),
  }).refine((entry) => (entry.space === undefined) !== (entry.spaces === undefined), 'an account names its spaces, or one space'),
)

interface ListedAccounts {
  /** Makes the accounts, each with its own state. */
  create(states: AccountStateStore): { mail: ChannelAccount[]; threads: ThreadAccount[]; configured: { accountId: string; spaces: string[] }[] }
}

/** The accounts the bridge watches. Each lists spaces the bridge has a token for, under a unique id. */
function channelAccounts(file: string, spaces: string[], log: Log): ListedAccounts {
  type Made = { mail: ChannelAccount[]; threads: ThreadAccount[] }
  let entries: { accountId: string; spaces: string[]; add(to: Made, states: AccountStateStore): void }[]
  try {
    entries = accountsSchema.parse(JSON.parse(readFileSync(file, 'utf8'))).map(({ type, accountId, space, spaces: listed, ...rest }) => {
      const accountSpaces = [...new Set(listed ?? [space as string])]
      const named = { accountId, spaces: accountSpaces }
      const contextWith = (states: AccountStateStore) => ({ ...named, state: states.forAccount(accountId) })
      const adapter = adapterFor(type)
      const threadAdapter = threadAdapterFor(type)
      if (adapter) {
        const config = adapter.configSchema.parse({ type, ...named, ...rest })
        return { ...named, add: (to, states) => { to.mail.push(adapter.create(config, contextWith(states))) } }
      }
      if (!threadAdapter) throw new Error('no plugin serves this account type')
      // A sign-in with values its channel cannot use stops its own account and no other.
      const config = threadAdapter.configSchema.safeParse({ type, ...named, ...rest })
      if (!config.success) log('account.unusable', { accountId })
      return { ...named, add: (to, states) => { if (config.success) to.threads.push(threadAdapter.createThreads(config.data, contextWith(states))) } }
    })
  } catch {
    throw new Error('CHANNEL_BRIDGE_ACCOUNTS_FILE is not a valid list of accounts')
  }
  const ids = entries.map((entry) => entry.accountId)
  if (new Set(ids).size !== ids.length) throw new Error('every account needs its own accountId')
  for (const entry of entries) {
    if (entry.spaces.some((space) => !spaces.includes(space))) throw new Error(`account ${entry.accountId} names a space without a token`)
  }
  return {
    create: (states) => {
      const accounts: Made = { mail: [], threads: [] }
      for (const entry of entries) entry.add(accounts, states)
      return { ...accounts, configured: entries }
    },
  }
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]
  if (!value) throw new Error(`${name} must be set`)
  return value
}

/** A token file readable by its owner only, created on first start. */
function ownerOnlyToken(path: string): string {
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600 })
  chmodSync(path, 0o600)
  return readFileSync(path, 'utf8').trim()
}

/** One file per space, named after the space, holding that space's token. None, or an empty one, refuses the start. */
function spaceTokens(dir: string): { space: string; token: string }[] {
  const spaces = existsSync(dir) ? readdirSync(dir) : []
  if (spaces.length === 0) throw new Error('COCKPIT_JOB_TOKENS_DIR must hold a token file for at least one space')
  return spaces.map((space) => {
    const token = readFileSync(join(dir, space), 'utf8').trim()
    if (!token) throw new Error(`the token file for space ${space} is empty`)
    return { space, token }
  })
}

if (require.main === module) {
  const run = process.argv[2] === 'forget-threads' ? forgetThreads(required(process.env, 'CHANNEL_BRIDGE_HOME')) : main()
  run.catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : 'failed to start'}\n`)
    process.exit(1)
  })
}
