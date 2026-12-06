import { HostClient } from './host-client'
import { LISTENING_PREFIX, serveShared, sharedSettingsFrom } from './http'
import { createWhatsAppServer } from './server'

export { HostClient, type HostSettings, type ToolText } from './host-client'
export { createWhatsAppServer } from './server'
export { LISTENING_PREFIX, serveShared, sharedSettingsFrom, type SharedHttpOptions, type SharedHttpServer, type SharedSettings } from './http'
export { verifyCaller, type Caller } from './caller'

/**
 * The one server the cockpit runs for every session (a shared mcp part that needs its caller): HTTP on the loopback
 * address, its port written to stdout. It needs what the cockpit starts it with and refuses to start without; it ends
 * when the cockpit that started it does (its stdin closes).
 */
async function run(env: NodeJS.ProcessEnv): Promise<void> {
  const settings = sharedSettingsFrom(env)
  const host = new HostClient(settings.host)
  const shared = await serveShared({ key: settings.key, publicKey: settings.publicKey, newServer: () => createWhatsAppServer(host) })
  process.stdout.write(`${LISTENING_PREFIX}${shared.port}\n`)
  const stop = () => { void shared.close().finally(() => process.exit(0)) }
  process.stdin.on('end', stop).on('error', stop).resume()
  process.on('SIGTERM', stop)
}

if (require.main === module) {
  run(process.env).catch((err: Error) => {
    process.stderr.write(`${err.message}\n`)
    process.exit(1)
  })
}
