import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { HostClient, hostSettingsFrom } from './host-client'
import { createWhatsAppServer } from './server'

export { HostClient, hostSettingsFrom, type HostSettings, type ToolText } from './host-client'
export { createWhatsAppServer } from './server'

/** One session's server on stdio. It needs the session's way to the cockpit and refuses to start without it. */
async function run(env: NodeJS.ProcessEnv): Promise<void> {
  await createWhatsAppServer(new HostClient(hostSettingsFrom(env))).connect(new StdioServerTransport())
}

if (require.main === module) {
  run(process.env).catch((err: Error) => {
    process.stderr.write(`${err.message}\n`)
    process.exit(1)
  })
}
