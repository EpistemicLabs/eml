import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { McpServerSpec } from '../../domain/tool-profile.js'
import { BRAIN_WATCHDOG_JS, CHANNEL_BRIDGE_ACCOUNTS_FILE, CHANNEL_BRIDGE_HOME, CHANNEL_BRIDGE_JS, CHANNEL_BRIDGE_MCP_JS, JOB_TOKENS_DIR } from '../../paths.js'
import { getFreePort } from '../../ports.js'
import { defaultSpawn, superviseChannelBridge, type SuperviseDeps } from './channel-bridge-process.js'

/** The bridge's MCP server for one job's session: only paths and the job id, never a token. */
export function bridgeServerFor(jobId: string): Omit<McpServerSpec, 'type'> {
  return {
    command: process.execPath,
    args: [CHANNEL_BRIDGE_MCP_JS],
    env: {
      CHANNEL_BRIDGE_URL_FILE: path.join(CHANNEL_BRIDGE_HOME, 'url'),
      CHANNEL_BRIDGE_JOB_ID: jobId,
      CHANNEL_BRIDGE_TOOL_TOKEN_FILE: path.join(CHANNEL_BRIDGE_HOME, 'tool-token'),
    },
  }
}

/** Without an account the bridge stays off, so it is run once for what it would delete: the threads it still holds. */
export function forgetThreads(bridge: { script: string; home: string }, deps: SuperviseDeps): void {
  if (!existsSync(bridge.script) || !existsSync(path.join(bridge.home, 'bridge.db'))) return
  const child = deps.spawn([bridge.script, 'forget-threads'], { ...process.env, CHANNEL_BRIDGE_HOME: bridge.home })
  child.on('error', () => deps.log('[bridge] its threads were not forgotten'))
  child.on('exit', (code) => { if (code !== 0) deps.log('[bridge] its threads were not forgotten') })
}

const FORGET_EVERY_MS = 24 * 60 * 60_000

/** Now and once a day, for as long as no bridge runs that would do it: text is deleted in its time also then. */
export function keepForgetting(forget: () => void, everyMs: number = FORGET_EVERY_MS): { stop(): void } {
  forget()
  const timer = setInterval(forget, everyMs)
  timer.unref()
  return { stop: () => clearInterval(timer) }
}

/**
 * Starts the channel bridge next to the host, once its accounts file exists: without one there is
 * nothing to watch, and the bridge stays off.
 */
export async function startChannelBridge(cockpitUrl: string, log: (line: string) => void): Promise<{ stop(): void } | null> {
  if (!existsSync(CHANNEL_BRIDGE_ACCOUNTS_FILE)) {
    return keepForgetting(() => forgetThreads({ script: CHANNEL_BRIDGE_JS, home: CHANNEL_BRIDGE_HOME }, { spawn: defaultSpawn, log }))
  }
  if (!existsSync(CHANNEL_BRIDGE_JS)) {
    log(`[bridge] ${CHANNEL_BRIDGE_JS} missing — run the host build`)
    return null
  }
  const bridge = superviseChannelBridge(
    {
      script: CHANNEL_BRIDGE_JS,
      home: CHANNEL_BRIDGE_HOME,
      port: await getFreePort(),
      cockpitUrl,
      tokensDir: JOB_TOKENS_DIR,
      accountsFile: CHANNEL_BRIDGE_ACCOUNTS_FILE,
      ...(existsSync(BRAIN_WATCHDOG_JS) ? { watchdog: pathToFileURL(BRAIN_WATCHDOG_JS).href } : {}),
    },
    { spawn: defaultSpawn, log },
  )
  log(`[bridge] started at ${bridge.url}`)
  return bridge
}
