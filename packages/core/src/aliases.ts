// --- The project names as aliases (v0.28) -------------------------------------------
//
// Schema 28 renames the project to the mission (decision
// missions-replace-projects-with-workspaces): scope project.<id> is
// mission.<id> with the same id, object project is object mission, its field
// parent_project is parent_mission and description is intent. For a
// transition the old names still work on the way in — an agent or a session
// that learned them keeps writing — and every answer names the new ones.
//
// The aliases are rewritten before a command validates its input (runCommand),
// so the op log stores what the caller sent and every replica and rebuild
// rewrites it the same way within schema 28. Reads (a scope filter, eml_show,
// eml_read_object) rewrite through the same functions. A later schema drops
// them.

const OLD_SCOPE = 'project.'
const NEW_SCOPE = 'mission.'

/** A scope with project.<id> rewritten to mission.<id>; every other scope as it is. */
export function aliasScope<T>(scope: T): T {
  return (typeof scope === 'string' && scope.startsWith(OLD_SCOPE) ? `${NEW_SCOPE}${scope.slice(OLD_SCOPE.length)}` : scope) as T
}

/** An object kind with project rewritten to mission. */
export function aliasObject<T>(object: T): T {
  return (object === 'project' ? 'mission' : object) as T
}

/** A mission's fields with the project's names rewritten: parent_project → parent_mission, description → intent. */
function aliasMissionFields(fields: unknown): unknown {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return fields
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(fields as Record<string, unknown>)) {
    const key = k === 'parent_project' ? 'parent_mission' : k === 'description' ? 'intent' : k
    if (!(key in out) || k === key) out[key] = v
  }
  return out
}

/**
 * A command's input with the project names rewritten (a copy; the input is
 * not changed). Commands without a scope or an object pass through as they are.
 */
export function aliasCommandInput(name: string, input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input
  const o = input as Record<string, unknown>
  switch (name) {
    case 'engram.create':
    case 'engram.rescope':
    case 'task.track':
      return typeof o.scope === 'string' && o.scope.startsWith(OLD_SCOPE) ? { ...o, scope: aliasScope(o.scope) } : input
    case 'engram.update': {
      const patch = o.patch as Record<string, unknown> | undefined
      return patch && typeof patch === 'object' && typeof patch.scope === 'string' && patch.scope.startsWith(OLD_SCOPE)
        ? { ...o, patch: { ...patch, scope: aliasScope(patch.scope) } }
        : input
    }
    case 'object.create':
    case 'object.update': {
      const object = aliasObject(o.object)
      if (object !== 'mission') return input
      const key = name === 'object.create' ? 'fields' : 'patch'
      return { ...o, object, [key]: aliasMissionFields(o[key]) }
    }
    default:
      return input
  }
}

/** The old names a call used, for the hint an answer carries ("project.x is now mission.x"); [] when none. */
export function legacyNamesIn(values: Record<string, unknown>): string[] {
  const found: string[] = []
  for (const [k, v] of Object.entries(values)) {
    if (typeof v === 'string' && v.startsWith(OLD_SCOPE)) found.push(`${v} is now ${aliasScope(v)}`)
    if (k === 'object' && v === 'project') found.push('object project is now object mission')
    if (k === 'parent_project') found.push('parent_project is now parent_mission')
  }
  return found
}
