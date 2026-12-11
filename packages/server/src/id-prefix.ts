import { CommandError, type CommandMap, type CommandName, type EML } from '@engramprotocol/core'

// --- Short ids ---------------------------------------------------------------
//
// Agents, lists and journal texts name an engram by the first 8 characters of
// its id ("task 4c569cc3"). Every id the API takes may be such a prefix: the
// server resolves it to the full id before a command is logged, so the log
// holds full ids only and a replay never looks anything up by prefix. A prefix
// that fits more than one engram is refused with the candidates; one that
// fits none is left as it is, and the command answers its own "not found".

/** The shortest prefix taken for an id (the length the brain shows and wikilinks resolve). */
export const MIN_ID_PREFIX = 8
const FULL_ID_LENGTH = 36
const PREFIX = /^[0-9a-f-]+$/

/** A lookup by id that found nothing: what the caller can give instead. */
export const NOT_FOUND_TEXT = `engram not found — give its full id, or the first ${MIN_ID_PREFIX} characters or more of it`

/** The full id `id` names: itself when it is no short id or no engram starts with it, else the one engram that does. */
export function resolveId(eml: EML, id: string): string {
  if (id.length < MIN_ID_PREFIX || id.length >= FULL_ID_LENGTH) return id
  const prefix = id.toLowerCase()
  if (!PREFIX.test(prefix) || eml.engrams.exists(id)) return id
  const found = eml.engrams.idsWithPrefix(prefix, 6)
  if (found.length === 1) return found[0]
  if (found.length > 1) {
    const shown = found.slice(0, 5).join(', ')
    throw new CommandError('INVALID', `Invalid engram: the short id "${id}" fits more than one engram (${shown}${found.length > 5 ? ', …' : ''}) — use the full id.`)
  }
  return id
}

function one(eml: EML, o: Record<string, unknown>, key: string): void {
  if (typeof o[key] === 'string') o[key] = resolveId(eml, o[key])
}

function list(eml: EML, o: Record<string, unknown>, key: string): void {
  const v = o[key]
  if (Array.isArray(v)) o[key] = v.map(x => typeof x === 'string' ? resolveId(eml, x) : x)
}

function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
}

/**
 * The command with every engram id it names resolved to the full id (see
 * above). A new input: the caller's object is not changed. Commands that take
 * no engram id of a caller (objects, moves, imports, restamps) pass as they are.
 */
export function resolveCommandIds<N extends CommandName>(eml: EML, command: { name: N, input: CommandMap[N][0] }): { name: N, input: CommandMap[N][0] } {
  const source = obj(command.input)
  if (!source) return command
  const input: Record<string, unknown> = { ...source }
  switch (command.name) {
    case 'engram.create': {
      one(eml, input, 'parent_id'); one(eml, input, 'task_id'); one(eml, input, 'from_learning'); list(eml, input, 'supersedes')
      const properties = obj(input.properties)
      if (properties) { input.properties = { ...properties }; list(eml, input.properties as Record<string, unknown>, 'depends_on') }
      const evidence = obj(input.evidence)
      if (evidence) { input.evidence = { ...evidence }; one(eml, input.evidence as Record<string, unknown>, 'rule_id') }
      break
    }
    case 'engram.update': {
      one(eml, input, 'id')
      const patch = obj(input.patch)
      if (patch) { input.patch = { ...patch }; list(eml, input.patch as Record<string, unknown>, 'supersedes') }
      break
    }
    case 'task.track':
      one(eml, input, 'id'); one(eml, input, 'parent_id')
      list(eml, input, 'supersedes'); list(eml, input, 'keep'); list(eml, input, 'depends_on')
      break
    case 'engram.rescope':
    case 'engram.retag':
      list(eml, input, 'ids')
      break
    case 'engram.confirm_review':
      one(eml, input, 'id')
      break
    case 'learning.add_evidence':
      one(eml, input, 'id'); one(eml, input, 'rule_id')
      break
    case 'relation.create':
      // an end in another brain (source_brain / target_brain) is not looked up here
      if (input.source_brain === undefined) one(eml, input, 'source_id')
      if (input.target_brain === undefined) one(eml, input, 'target_id')
      break
    default:
      return command
  }
  return { name: command.name, input: input as unknown as CommandMap[N][0] }
}
