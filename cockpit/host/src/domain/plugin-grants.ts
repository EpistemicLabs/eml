/**
 * The host routes a plugin's own process may call back, by plugin: granted here by the cockpit, never by a
 * manifest. The process gets its plugin key and the cockpit's address only with a grant (infrastructure/plugins/
 * shared-mcp.ts sharedLaunchOf), and a route checks the key's plugin against this table on every call.
 *
 *   chats          POST /api/v1/chats/* (chats-api.ts): a session's WhatsApp tools
 *   session-files  POST /api/v1/session-files (session-files-api.ts): a file stored in the calling session's files folder
 */
export type HostRoutes = 'chats' | 'session-files'

/** The header a plugin's process sends its plugin key in. */
export const PLUGIN_KEY_HEADER = 'x-eml-plugin-key'

export const PLUGIN_HOST_ROUTES: Readonly<Record<string, HostRoutes>> = { whatsapp: 'chats', slack: 'session-files' }

/** The routes a plugin may call back, or null when it may call none. */
export function hostRoutesOf(pluginId: string): HostRoutes | null {
  return Object.hasOwn(PLUGIN_HOST_ROUTES, pluginId) ? PLUGIN_HOST_ROUTES[pluginId] : null
}
