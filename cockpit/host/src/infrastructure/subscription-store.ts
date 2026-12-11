import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { PROVIDER_IDS, type ProviderId } from '../domain/agent-provider.js'
import { CLAUDE_SERVICES, CODEX_SERVICES, KIND_NAMES, SUBSCRIPTION_ID, nameOf, type ApiService, type Subscription, type SubscriptionSecret } from '../domain/subscription.js'
import type { SubscriptionStore } from '../application/subscriptions.js'
import { SUBSCRIPTIONS_FILE } from '../paths.js'

/**
 * The subscriptions and APIs agents run on (domain/subscription.ts), in one owner-only file in the home:
 *
 *   { "subscriptions": [{ id, cli, kind, name, label, who, endpoint?, fromLogin?, since, secret: { token? | apiKey? } }],
 *     "carried": ["<cli>:<login>", …] }   what was carried over from a login once, kept when the subscription is removed
 *
 * The secret stays in this file and in the environment of the sessions that run on it: `list` and `get` leave it out,
 * only `secretOf` hands it out, to a session's launch. Read on every call (it is small), so a subscription added or
 * removed applies to the next session without a restart. Writes are whole-file, through a temporary file and a rename.
 */

interface StoredSubscription extends Subscription {
  secret: SubscriptionSecret
}

const isCli = (value: unknown): value is ProviderId => (PROVIDER_IDS as readonly unknown[]).includes(value)
const isService = (value: unknown): value is ApiService => typeof value === 'string' && ([...CLAUDE_SERVICES, ...CODEX_SERVICES] as readonly string[]).includes(value)
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

function parseEntry(raw: unknown): StoredSubscription | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  if (typeof e.id !== 'string' || !SUBSCRIPTION_ID.test(e.id) || !isCli(e.cli) || (e.kind !== 'token' && e.kind !== 'api' && e.kind !== 'signin')) return null
  const secret = (e.secret && typeof e.secret === 'object' ? e.secret : {}) as Record<string, unknown>
  const endpoint = e.endpoint as Record<string, unknown> | undefined
  const label = text(e.label)
  const who = text(e.who)
  return {
    id: e.id,
    cli: e.cli,
    kind: e.kind,
    // One kept before names is named by its plan and who, else by what it is.
    name: text(e.name) ?? nameOf(label, who) ?? KIND_NAMES[e.kind],
    label,
    who,
    ...(endpoint && typeof endpoint.baseUrl === 'string' && typeof endpoint.model === 'string'
      ? { endpoint: { baseUrl: endpoint.baseUrl, model: endpoint.model, ...(isService(endpoint.service) ? { service: endpoint.service } : {}) } }
      : {}),
    ...(text(e.fromLogin) ? { fromLogin: e.fromLogin as string } : {}),
    since: text(e.since) ?? new Date(0).toISOString(),
    secret: { ...(text(secret.token) ? { token: secret.token as string } : {}), ...(text(secret.apiKey) ? { apiKey: secret.apiKey as string } : {}) },
  }
}

const withoutSecret = ({ secret: _secret, ...entry }: StoredSubscription): Subscription => entry

export function fileSubscriptionStore(file: string = SUBSCRIPTIONS_FILE): SubscriptionStore & { put(entry: Subscription): void } {
  // Only a missing file is empty; one that can't be read stops every read and write, so a write never drops what it holds.
  const readFile = (): { subscriptions: StoredSubscription[]; carried: string[] } => {
    let raw: string
    try {
      raw = fs.readFileSync(file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { subscriptions: [], carried: [] }
      throw new Error(`${file} can't be read: ${(err as Error).message}`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (err) {
      throw new Error(`${file} can't be read: ${(err as Error).message}`)
    }
    const { subscriptions: list, carried } = (parsed ?? {}) as { subscriptions?: unknown; carried?: unknown }
    return {
      subscriptions: Array.isArray(list) ? list.map(parseEntry).filter((e): e is StoredSubscription => e !== null) : [],
      carried: Array.isArray(carried) ? carried.filter((c): c is string => typeof c === 'string') : [],
    }
  }
  const read = (): StoredSubscription[] => readFile().subscriptions
  const write = (entries: StoredSubscription[], carried: string[] = readFile().carried): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ subscriptions: entries, ...(carried.length ? { carried } : {}) }, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, file)
    fs.chmodSync(file, 0o600)
  }
  return {
    list: () => read().map(withoutSecret),
    get(id) {
      const found = read().find((e) => e.id === id)
      return found && withoutSecret(found)
    },
    secretOf(id) {
      return read().find((e) => e.id === id)?.secret ?? null
    },
    put(entry) {
      const entries = read()
      if (entries.some((item) => item.id === entry.id)) return
      write([...entries, { ...entry, secret: {} }])
    },
    add(entry, secret) {
      const entries = read()
      let id: string
      do id = `sub-${randomBytes(6).toString('hex')}`; while (entries.some((e) => e.id === id))
      const made: StoredSubscription = { ...entry, id, since: new Date().toISOString(), secret }
      const { carried } = readFile()
      const mark = entry.fromLogin ? `${entry.cli}:${entry.fromLogin}` : null
      write([...entries, made], mark && !carried.includes(mark) ? [...carried, mark] : carried)
      return withoutSecret(made)
    },
    wasCarried(cli, login) {
      return readFile().carried.includes(`${cli}:${login}`)
    },
    rename(id, name) {
      const entries = read()
      const found = entries.find((e) => e.id === id)
      if (!found) return false
      write(entries.map((e) => (e === found ? { ...e, name } : e)))
      return true
    },
    describe(id, described) {
      const entries = read()
      const found = entries.find((e) => e.id === id)
      if (!found) return false
      write(entries.map((e) => (e === found ? { ...e, name: described.name, label: described.label, who: described.who } : e)))
      return true
    },
    remove(id) {
      const entries = read()
      if (!entries.some((e) => e.id === id)) return false
      write(entries.filter((e) => e.id !== id))
      return true
    },
  }
}

/** The store of this home. */
export const subscriptionStore = fileSubscriptionStore()
