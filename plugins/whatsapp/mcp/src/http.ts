import { hostSettingsFrom, serveSharedPlugin, sharedPluginSettingsFrom, type McpHttpServer, type PluginHostSettings, type SharedPluginServer, type SharedPluginSettings } from '@engramprotocol/mcp-server'

export { LISTENING_PREFIX } from '@engramprotocol/mcp-server'

/** This plugin's id: the audience a caller assertion must be made for. */
export const PLUGIN_ID = 'whatsapp'

/** What the cockpit gives the process at start: its bearer key, the caller assertions' public key, the way back. */
export type SharedSettings = SharedPluginSettings & { host: PluginHostSettings }

/** The settings from the environment the cockpit starts the process with; without one of them it does not start. */
export function sharedSettingsFrom(env: NodeJS.ProcessEnv): SharedSettings {
  const missing = (name: string) => new Error(`${name} must be set: the whatsapp tools run as the cockpit's shared server, which the cockpit starts`)
  return { ...sharedPluginSettingsFrom(env, missing), host: hostSettingsFrom(env, missing) }
}

export interface SharedHttpOptions {
  key: string
  publicKey: string
  /** The MCP server of a new MCP session; one per session that connects. */
  newServer: () => McpHttpServer
  /** An MCP session no request reached this long is closed; its client starts a new one. */
  idleMs?: number
  port?: number
}

export type SharedHttpServer = SharedPluginServer

/**
 * The server as the cockpit runs it once for every session (a shared mcp part that needs its caller): the shared
 * plugin server of @engramprotocol/mcp-server (plugin-http.ts) for this plugin's caller assertions.
 */
export function serveShared(options: SharedHttpOptions): Promise<SharedHttpServer> {
  return serveSharedPlugin({ ...options, pluginId: PLUGIN_ID })
}
