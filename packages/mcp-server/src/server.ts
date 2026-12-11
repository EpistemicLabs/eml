import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createEmlMcpServer } from './factory'
import { HttpClient } from './http-client'
import { Provenance } from './provenance'

export { createEmlMcpServer, type EmlMcpServerOptions } from './factory'
export { HttpClient, EmlApiError, type EmlApi } from './http-client'
export { RoutedClient, type RoutedClientOptions } from './routed-client'
export { Provenance } from './provenance'
export { McpHttpEndpoint, type McpHttpCaller, type McpHttpEndpointOptions, type McpHttpServer } from './http-endpoint'
export { CALLER_HEADER, CALLER_JWT_HEADER, CALLER_TTL_S, verifyCaller, type CallerClaims, type VerifiedCaller } from './caller-assertion'
export {
  LISTENING_PREFIX, SHARED_PLUGIN_ENV, hostSettingsFrom, serveSharedPlugin, sharedPluginSettingsFrom,
  type PluginHostSettings, type SharedPluginOptions, type SharedPluginServer, type SharedPluginSettings,
} from './plugin-http'

/**
 * MCP server setup (v0.9-PROPOSAL §6).
 *
 * Single-mode HTTP client (no embedded SQLite). Self-host uses the same
 * invocation, just with `--url http://localhost:3117`.
 *
 * One factory (factory.ts), two transports: stdio, a local process spawned by
 * the agent CLI's MCP config (startMcpServer below), and Streamable HTTP, one
 * endpoint for many sessions (http-endpoint.ts, served by the EML cockpit's
 * host). Capabilities: tools only (static, listChanged=false).
 */

export interface McpServerOptions {
  url: string
  token: string
  clientName?: string
  serverVersion?: string
}

export async function startMcpServer(opts: McpServerOptions): Promise<void> {
  // v0.19: every write carries the session, harness and model (provenance.ts).
  const provenance = new Provenance()
  const client = new HttpClient({ url: opts.url, token: opts.token, writeHeaders: () => provenance.headers() })
  const server = createEmlMcpServer({ client, provenance, clientName: opts.clientName, serverVersion: opts.serverVersion })
  await server.connect(new StdioServerTransport())
}
