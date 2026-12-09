import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { LISTENING_PREFIX, serveShared } from './http'
import { ConfigError, createSlackServer, slackApiFrom } from './server'

export { ConfigError, createSlackServer, slackApiFrom } from './server'
export { LISTENING_PREFIX, serveShared, type SharedHttpOptions, type SharedHttpServer } from './http'
export { SlackWebApi, refusalText, type ApiResult, type Refusal, type SlackMethod } from './slack-web-api'
export { Workspace } from './tools'
export { decodeText, formatMessage, mentionedUserIds, permalinkOf, type SlackMessage } from './mrkdwn'

/**
 * Two ways to run: a session's own server on stdio, or, with EML_MCP_HTTP_KEY set, the one server
 * the cockpit runs for every session (a shared MCP part): HTTP on the loopback address, its port
 * written to stdout. A shared server ends when the cockpit that started it does (its stdin closes).
 */
async function run(env: NodeJS.ProcessEnv): Promise<void> {
  const key = env.EML_MCP_HTTP_KEY
  const slack = slackApiFrom(env)
  if (!key) {
    await createSlackServer(env, slack).connect(new StdioServerTransport())
    return
  }
  const shared = await serveShared({ key, newServer: () => createSlackServer(env, slack) })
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
