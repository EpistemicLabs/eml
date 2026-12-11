import { spawn as spawnProcess, type ChildProcess } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { createInterface } from 'node:readline'
import { secretsOf, type PluginManifest } from '../../domain/plugin-manifest.js'
import { hostRoutesOf } from '../../domain/plugin-grants.js'
import { stdioLaunch, type Connection } from '../../domain/space-plugins.js'
import type { PluginKeys } from './plugin-keys.js'

/** The line a shared server writes once it listens (plugins/gmail/mcp/src/http.ts). */
const LISTENING = /^EML_MCP_LISTENING (\d+)\s*$/
const START_MS = 20_000

/** How a shared part's process starts for one target (domain/space-plugins.ts stdioLaunch). */
export interface SharedLaunch {
  command: string
  args: string[]
  env: Record<string, string>
}

/**
 * What one shared process serves: a sign-in of a plugin (`id` is the connection's id), or a plugin without secrets
 * that needs its caller (`id` is domain/space-plugins.ts pluginTargetId, no connection). The relay key, the running
 * process and its restarts are keyed by `id`.
 */
export interface SharedTarget {
  id: string
  plugin: string
  connection: Connection | null
}

/** A sign-in as the target of its shared server. */
export const connectionTarget = (connection: Connection): SharedTarget => ({ id: connection.id, plugin: connection.plugin, connection })

/** The variables a plugin's shared process gets from the cockpit, beside its manifest's. */
export const PLUGIN_ENV = { cockpitUrl: 'EML_COCKPIT_URL', pluginKey: 'EML_PLUGIN_KEY', publicKey: 'EML_CALLER_PUBLIC_KEY' } as const

/**
 * The host's environment as a shared process gets it: without any COCKPIT_ variable. A host started from inside a
 * cockpit session (a dev cockpit) carries that session's; one process serves every session, so it holds none.
 */
function hostEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('COCKPIT_')))
}

export interface SharedLaunchDeps {
  manifest(pluginId: string): Promise<PluginManifest | null>
  /** What a manifest's ${NAME} placeholders stand for. */
  vars: Record<string, string>
  keys: Pick<PluginKeys, 'keyFor'>
  /** The caller assertions' public key (caller-assertion.ts CallerSigner). */
  publicKey: string
  /** Where the process reaches the cockpit back. */
  cockpitUrl: string
}

/**
 * How a target's shared process starts: a sign-in's with its secrets filled in (none when one is missing), and one
 * that needs its caller, of a sign-in or of the plugin, also with the public key to verify the caller assertion and,
 * where the host grants the plugin routes (domain/plugin-grants.ts), the plugin's key and the cockpit's address. A
 * target has a sign-in exactly when its part takes secrets or does not need its caller. No session variable ever.
 */
export function sharedLaunchOf(deps: SharedLaunchDeps): (target: SharedTarget) => Promise<SharedLaunch | null> {
  return async (target) => {
    const part = (await deps.manifest(target.plugin))?.parts.mcp
    if (part?.transport !== 'stdio' || !part.shared) return null
    const perSignIn = secretsOf(part).length > 0 || !part.caller
    if ((target.connection !== null) !== perSignIn) return null
    const { missing, ...launch } = stdioLaunch(part, target.connection, deps.vars)
    if (missing.length > 0) return null
    if (!part.caller) return launch
    const granted: Record<string, string> = hostRoutesOf(target.plugin) ? { [PLUGIN_ENV.cockpitUrl]: deps.cockpitUrl, [PLUGIN_ENV.pluginKey]: deps.keys.keyFor(target.plugin) } : {}
    return { ...launch, env: { ...launch.env, ...granted, [PLUGIN_ENV.publicKey]: deps.publicKey } }
  }
}

export interface SharedMcpDeps {
  /** Owner-only file with the secret the relay keys derive from; written on first use. */
  keyFile: string
  /** How the target's server starts, or null when its plugin has no shared part (or lacks a secret). */
  launch(target: SharedTarget): Promise<SharedLaunch | null>
  spawn?: typeof spawnProcess
  log?: (line: string) => void
  startMs?: number
}

export interface SharedEndpoint {
  url: string
  /** The bearer key the process requires; only the relay knows it. */
  token: string
}

interface Running {
  fingerprint: string
  child: ChildProcess
  ready: Promise<SharedEndpoint>
}

/**
 * The cockpit's shared MCP servers (a stdio part with `shared`): one process per sign-in for every
 * session of the machine, instead of one per session. A process starts on the first request that needs
 * it, starts again after it ended, and restarts when the sign-in's values change. It ends with the
 * cockpit: its stdin closes. Sessions reach it through the relay with a key per sign-in that stays the
 * same across restarts, so the session files written before keep working.
 */
export class SharedMcpHost {
  private readonly running = new Map<string, Running>()
  private secret: Buffer | null = null

  constructor(private readonly deps: SharedMcpDeps) {
    process.once('exit', () => this.stopAll())
  }

  /** The key a session presents to the relay for this target (by its id). */
  keyFor(targetId: string): string {
    return createHmac('sha256', this.loadSecret()).update(`shared-mcp:${targetId}`).digest('base64url')
  }

  /** Whether a target's plugin runs a shared server. */
  async isShared(target: SharedTarget): Promise<boolean> {
    return (await this.deps.launch(target)) !== null
  }

  /** Where the target's server listens, started if it isn't; null when the target has none. */
  async endpoint(target: SharedTarget): Promise<SharedEndpoint | null> {
    const launch = await this.deps.launch(target)
    if (!launch) return null
    const fingerprint = JSON.stringify(launch)
    const current = this.running.get(target.id)
    if (current && current.fingerprint === fingerprint && current.child.exitCode === null && current.child.signalCode === null) return current.ready
    if (current) this.stop(target.id)
    const started = this.start(target.id, launch, fingerprint)
    this.running.set(target.id, started)
    return started.ready
  }

  /** Ends a target's server that stopped answering; the next request starts a new one. */
  discard(targetId: string): void {
    this.stop(targetId)
  }

  /** Ends the servers of targets no longer among these (removed, or their plugin gone). */
  retain(targetIds: Iterable<string>): void {
    const keep = new Set(targetIds)
    for (const id of [...this.running.keys()]) if (!keep.has(id)) this.stop(id)
  }

  /** How many shared servers run now. */
  count(): number {
    return this.running.size
  }

  stopAll(): void {
    for (const id of [...this.running.keys()]) this.stop(id)
  }

  private stop(id: string): void {
    const entry = this.running.get(id)
    if (!entry) return
    this.running.delete(id)
    entry.ready.catch(() => undefined)
    if (entry.child.exitCode === null) entry.child.kill('SIGTERM')
  }

  private start(id: string, launch: SharedLaunch, fingerprint: string): Running {
    const token = randomBytes(24).toString('base64url')
    const child = (this.deps.spawn ?? spawnProcess)(launch.command, launch.args, {
      env: { ...hostEnv(), ...launch.env, EML_MCP_HTTP_KEY: token },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const log = this.deps.log ?? (() => undefined)
    const ready = new Promise<SharedEndpoint>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('the shared server did not start in time'))
        child.kill('SIGTERM')
      }, this.deps.startMs ?? START_MS)
      createInterface({ input: child.stdout! }).on('line', (line) => {
        const port = LISTENING.exec(line)?.[1]
        if (!port) return
        clearTimeout(timer)
        resolve({ url: `http://127.0.0.1:${port}/mcp`, token })
      })
      createInterface({ input: child.stderr! }).on('line', (line) => log(`[shared-mcp ${id}] ${line.slice(0, 300)}`))
      child.once('error', (err) => { clearTimeout(timer); reject(err) })
      child.once('exit', (code, signal) => {
        clearTimeout(timer)
        reject(new Error(`the shared server ended (${signal ?? code})`))
        if (this.running.get(id)?.child === child) this.running.delete(id)
        log(`[shared-mcp] the server of ${id} ended (${signal ?? code})`)
      })
    })
    ready.then(() => log(`[shared-mcp] started the server of ${id}`), () => undefined)
    // The child ends when its stdin closes: with the cockpit, even when the cockpit is killed.
    child.stdin?.on('error', () => undefined)
    return { fingerprint, child, ready }
  }

  private loadSecret(): Buffer {
    if (this.secret) return this.secret
    try {
      this.secret = Buffer.from(readFileSync(this.deps.keyFile, 'utf8').trim(), 'base64url')
    } catch {
      this.secret = Buffer.alloc(0)
    }
    if (this.secret.length < 32) {
      this.secret = randomBytes(32)
      mkdirSync(path.dirname(this.deps.keyFile), { recursive: true, mode: 0o700 })
      writeFileSync(this.deps.keyFile, `${this.secret.toString('base64url')}\n`, { mode: 0o600 })
    }
    return this.secret
  }
}
