import { randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * The keys a plugin's own process calls the cockpit back with (domain/plugin-grants.ts): one per plugin, made per
 * boot and kept in memory only. A key names its plugin and nothing more; what it opens is the host's to grant.
 */
export class PluginKeys {
  private readonly keys = new Map<string, Buffer>()

  keyFor(pluginId: string): string {
    let key = this.keys.get(pluginId)
    if (!key) {
      key = randomBytes(32)
      this.keys.set(pluginId, key)
    }
    return key.toString('base64url')
  }

  /** The plugin a key belongs to, or null for a missing or unknown one. */
  pluginOf(given: string | undefined): string | null {
    const candidate = Buffer.from(given ?? '', 'base64url')
    if (candidate.length === 0 || candidate.toString('base64url') !== given) return null
    for (const [pluginId, key] of this.keys) {
      if (key.length === candidate.length && timingSafeEqual(key, candidate)) return pluginId
    }
    return null
  }
}
