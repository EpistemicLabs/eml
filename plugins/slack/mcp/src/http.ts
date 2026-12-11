import { hostSettingsFrom, serveSharedPlugin, sharedPluginSettingsFrom, type McpHttpServer, type PluginHostSettings, type SharedPluginServer, type SharedPluginSettings } from '@engramprotocol/mcp-server'
import { ConfigError, PLUGIN_ID } from './server'

export { LISTENING_PREFIX } from '@engramprotocol/mcp-server'

/** What the cockpit gives a shared process at start beside the token: its bearer key, the caller assertions' public key, the way back. */
export type SharedSettings = SharedPluginSettings & { host: PluginHostSettings }

/** The settings from the environment the cockpit starts the shared process with; without one of them it does not start. */
export function sharedSettingsFrom(env: NodeJS.ProcessEnv): SharedSettings {
  const missing = (name: string) => new ConfigError(`${name} must be set: the shared Slack tools run as the cockpit's shared server, which the cockpit starts`)
  return { ...sharedPluginSettingsFrom(env, missing), host: hostSettingsFrom(env, missing) }
}

export interface SharedHttpOptions {
  /** The bearer key every request must carry (the cockpit sets it; nothing else on the machine knows it). */
  key: string
  /** The public key the caller assertions are verified with. */
  publicKey: string
  /** A fresh MCP server for each session that connects; they may share one Slack user token. */
  newServer: () => McpHttpServer
  /** A session not heard from this long is closed; its client starts a new one. */
  idleMs?: number
  port?: number
}

export type SharedHttpServer = SharedPluginServer

/**
 * The server as the cockpit runs it once per sign-in for every session of the machine (a shared MCP part that needs
 * its caller): the shared plugin server of @engramprotocol/mcp-server (plugin-http.ts) for this plugin's caller
 * assertions; without a valid one, no tool answers.
 */
export function serveShared(options: SharedHttpOptions): Promise<SharedHttpServer> {
  return serveSharedPlugin({ ...options, pluginId: PLUGIN_ID })
}
