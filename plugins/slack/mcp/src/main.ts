import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { HostClient } from './host-client'
import { LISTENING_PREFIX, serveShared, sharedSettingsFrom } from './http'
import { ConfigError, createSlackServer, slackApiFrom } from './server'

export { ConfigError, PLUGIN_ID, createSlackServer, slackApiFrom } from './server'
export { LISTENING_PREFIX, serveShared, sharedSettingsFrom, type SharedHttpOptions, type SharedHttpServer, type SharedSettings } from './http'
export { HostClient, type HostSettings, type SessionFiles, type StoreResult } from './host-client'
export { SlackWebApi, DownloadLate, DownloadStalled, DownloadTooLarge, refusalText, type ApiResult, type Budget, type Download, type Refusal, type SlackMethod } from './slack-web-api'
export { Workspace, type DownloadCaller, type DownloadOptions } from './tools'
export { decodeText, fileLine, formatMessage, mentionedUserIds, permalinkOf, type SlackFile, type SlackMessage } from './mrkdwn'

/**
 * Two ways to run: a session's own server on stdio, or, with EML_MCP_HTTP_KEY set, the one server
 * the cockpit runs per sign-in for every session (a shared MCP part that needs its caller): HTTP on the
 * loopback address, its port written to stdout. Shared, it needs the caller assertions' public key and
 * the way back to the cockpit (where downloads are stored), and refuses to start without them. A shared
 * server ends when the cockpit that started it does (its stdin closes).
 */
async function run(env: NodeJS.ProcessEnv): Promise<void> {
  const slack = slackApiFrom(env)
  if (!env.EML_MCP_HTTP_KEY) {
    await createSlackServer(env, slack).connect(new StdioServerTransport())
    return
  }
  const settings = sharedSettingsFrom(env)
  const files = new HostClient(settings.host)
  const shared = await serveShared({ key: settings.key, publicKey: settings.publicKey, newServer: () => createSlackServer(env, slack, { files, publicKey: settings.publicKey }) })
  process.stdout.write(`${LISTENING_PREFIX}${shared.port}\n`)
  const stop = () => { void shared.close().finally(() => process.exit(0)) }
  process.stdin.on('end', stop).on('error', stop).resume()
  process.on('SIGTERM', stop)
}

// Only fixed lines are logged: no token, no message text, no name.
if (require.main === module) {
  run(process.env).catch((err: unknown) => {
    process.stderr.write(`${err instanceof ConfigError ? err.message : 'The Slack MCP server could not start.'}\n`)
    process.exit(1)
  })
}
