import { serverNameOf, type PluginManifest } from './plugin-manifest.js'
import { connectionHealth, connectionsIn, isOn, partOn, type Connection, type SpacePlugins } from './space-plugins.js'
import type { Wait } from './task-waits.js'

/**
 * The sign-in check before a run (decision: one cockpit sign-in for every model). A task names the MCP servers its
 * runs need (its record's `needs`, domain/job.ts); before a run starts, each is looked up among the plugins of the
 * task's space, from the cockpit's own sign-in records, without a network call. A server whose sign-in the server
 * refused to renew, that has no sign-in picked in the space, or whose plugin is off there is a gap: the run does not
 * start and the task's owner is asked to sign in (an Inbox item of kind do). A name that is no cockpit plugin (a
 * claude.ai connector) has no record here and is not checked.
 */

export interface SignInGap {
  /** The name as the task gave it. */
  server: string
  /** The plugin's name as Settings › Plugins shows it. */
  plugin: string
  /** off: the plugin is off in the space; none: no sign-in picked there; refused: its sign-in has run out. */
  why: 'off' | 'none' | 'refused'
  /** The sign-in's label, for refused. */
  label?: string
}

/** The names a task may give: lower case letters, digits, dashes and underscores, as server names are. */
export const NEED_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/

/** A list of needed server names from a call, or null when it is no such list. Names are matched without case. */
export function readNeeds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 20) return null
  const names = value.map((name) => (typeof name === 'string' ? name.trim().toLowerCase() : ''))
  return names.every((name) => NEED_NAME.test(name)) ? [...new Set(names)] : null
}

/** The gaps between the servers a run needs and the sign-ins its space has now. */
export function signInGaps(
  needs: readonly string[],
  spaceId: string,
  state: SpacePlugins,
  manifests: readonly PluginManifest[],
  connections: readonly Connection[],
  now: number,
): SignInGap[] {
  const gaps: SignInGap[] = []
  for (const wanted of needs) {
    const name = wanted.toLowerCase()
    // The server as sessions name it (mixpanel, gmail-invoice for a second sign-in), or the plugin's id.
    const manifest = manifests.find((m) => m.parts.mcp && (m.id === name || serverNameOf(m)?.toLowerCase() === name))
      ?? manifests.find((m) => m.parts.mcp && name.startsWith(`${serverNameOf(m)?.toLowerCase()}-`))
    if (!manifest) continue
    const plugin = manifest.name
    if (!isOn(state, spaceId, manifest.id) || !partOn(state, manifest.id, 'mcp')) {
      gaps.push({ server: wanted, plugin, why: 'off' })
      continue
    }
    // A plugin without a sign-in (a local server) has nothing to run out.
    if (!manifest.auth) continue
    const base = serverNameOf(manifest)?.toLowerCase()
    const picked = connectionsIn(state, spaceId, manifest.id)
      .map((id) => connections.find((c) => c.id === id && c.plugin === manifest.id))
      .filter((c): c is Connection => c !== undefined)
      // A second sign-in's server (gmail-invoice) is that sign-in alone; the plugin's own name is all of them.
      .filter((c) => name === base || name === manifest.id || (c.slug !== undefined && name === `${base}-${c.slug}`))
    if (picked.length === 0) {
      gaps.push({ server: wanted, plugin, why: 'none' })
      continue
    }
    for (const connection of picked) {
      if (connectionHealth(connection, now, false) === 'refused') gaps.push({ server: wanted, plugin, why: 'refused', label: connection.label })
    }
  }
  return gaps
}

/** What the owner is asked to do, in one line per gap. */
export function signInAsk(gaps: readonly SignInGap[]): string {
  const lines = gaps.map((gap) => gap.why === 'refused'
    ? `sign in to ${gap.plugin} again (${gap.label ?? gap.server})`
    : gap.why === 'none'
      ? `pick a sign-in for ${gap.plugin} in this space`
      : `switch ${gap.plugin} on in this space`)
  return `A run of this task needs ${[...new Set(gaps.map((g) => g.plugin))].join(', ')}: ${lines.join('; ')} (Settings › Plugins), then mark this done. The run waits until then and does not start without it.`
}

/** The do wait the check puts on the task: one per task, whatever is missing, so a second check adds none. */
export function signInWait(gaps: readonly SignInGap[], who: string, now: string): Wait {
  return { id: SIGN_IN_WAIT, who, kind: 'do', why: signInAsk(gaps), since: now }
}

export const SIGN_IN_WAIT = 'sign-in'
