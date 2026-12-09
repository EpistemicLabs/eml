// The project names of brain schemas before 28, as the brain still reads them (core src/aliases.ts). The MCP
// server lives without an @engramprotocol/core dependency (http-client.ts), so the two pure helpers it needs are
// here: a session started before 28 still names project.<id>, and a call that used an old name gets a hint.

const OLD_SCOPE = 'project.'
const NEW_SCOPE = 'mission.'

/** A scope with project.<id> rewritten to mission.<id>; every other value as it is. */
export function aliasScope<T>(scope: T): T {
  return (typeof scope === 'string' && scope.startsWith(OLD_SCOPE) ? `${NEW_SCOPE}${scope.slice(OLD_SCOPE.length)}` : scope) as T
}

/** The old names a call used ("project.x is now mission.x"); [] when none. */
export function legacyNamesIn(values: Record<string, unknown>): string[] {
  const found: string[] = []
  for (const [k, v] of Object.entries(values)) {
    if (typeof v === 'string' && v.startsWith(OLD_SCOPE)) found.push(`${v} is now ${aliasScope(v)}`)
    if (k === 'object' && v === 'project') found.push('object project is now object mission')
    if (k === 'parent_project') found.push('parent_project is now parent_mission')
  }
  return found
}
