import { randomUUID } from 'node:crypto'
import { readManifest, sameMcpDefinition } from '../domain/plugin-manifest.js'
import type { PluginManifest } from '../domain/plugin-manifest.js'
import type { PluginRegistry } from '../infrastructure/plugins/plugin-registry.js'
import type { SpacePluginService } from './space-plugins.js'
import type { ToolAnswer } from './session-tools.js'

/**
 * An agent adds an MCP server for its own space, from its session (the add_mcp_server tool): the server is on in that
 * space at once, without the user's review, and loads in the sessions started from then on. The space is the caller's:
 * a space named in the input is never read. A secret goes into a sign-in of the user's connections, never into
 * custom.json (the manifest only names it), as a sign-in set up in Settings would be kept.
 */

export interface AddMcpCaller {
  /** The space the session runs in, from the ledger. */
  spaceId: string
  /** What the user calls that space; the answer names it. */
  spaceName?: string
  /** The agent that runs the session, noted as who added the server. */
  agent: string
  sessionId: string
}

export interface AddMcpPorts {
  registry: Pick<PluginRegistry, 'get' | 'addCustom' | 'signInThroughCockpit' | 'removeCustom'>
  service: Pick<SpacePluginService, 'saveConnection' | 'setPlugin' | 'recordAddedBy' | 'forget' | 'enabled' | 'addedBy'>
}

/** Why an add was refused, with what the agent does next: a code it can branch on and a hint for it. */
export const ADD_MCP_REFUSALS = {
  BAD_INPUT: 'fix the input and call again',
  ID_TAKEN: 'pick a different name; this one names another plugin',
  REFUSED: 'do not call again; tell the user',
  WRITE_FAILED: 'nothing was kept; calling again with the same input may help',
  CLEANUP_INCOMPLETE: 'do not call again; tell the user the plugin id so it can be removed under Settings › EML Plugins',
} as const

export type AddMcpRefusal = keyof typeof ADD_MCP_REFUSALS

export const refusedAdd = (code: AddMcpRefusal, why: string): ToolAnswer => ({
  text: `Not added: ${why.replace(/\s+/g, ' ').replace(/[.\s]+$/, '')}. ${code}: ${ADD_MCP_REFUSALS[code]}.`,
  isError: true,
})

/** A refusal the add decided on itself, as opposed to a write that failed. */
class Refusal extends Error {
  constructor(readonly code: AddMcpRefusal, why: string) { super(why) }
}

const refused = (why: string): ToolAnswer => refusedAdd('BAD_INPUT', why)

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string')
const isStringMap = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((item) => typeof item === 'string')

/** A plugin id from a name: lower case, digits and dashes, starting with a letter; null when nothing of it is usable. */
function idOf(name: string): string | null {
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')
  return /^[a-z]/.test(id) ? id : null
}

const inFlight = new Map<string, Promise<void>>()

/** Runs one add at a time per plugin id in this process: a second call for the id waits for the first to settle, then runs on what is stored by then. */
async function exclusive<T>(id: string, run: () => Promise<T>): Promise<T> {
  const mine = (inFlight.get(id) ?? Promise.resolve()).then(run)
  const settled = mine.then(() => undefined, () => undefined)
  inFlight.set(id, settled)
  try {
    return await mine
  } finally {
    if (inFlight.get(id) === settled) inFlight.delete(id)
  }
}

/** Undoes an add: every step runs even when an earlier one throws. False when a step failed, so something may be left. */
async function takeBack(ports: AddMcpPorts, id: string): Promise<boolean> {
  let complete = true
  for (const step of [() => ports.registry.removeCustom(id), () => ports.service.forget(id)]) {
    try {
      await step()
    } catch {
      complete = false
    }
  }
  return complete
}

export async function addMcpForSession(ports: AddMcpPorts, caller: AddMcpCaller, input: Record<string, unknown>, now: () => Date = () => new Date()): Promise<ToolAnswer> {
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 60) : ''
  const id = idOf(name)
  if (!name || !id) return refused('name is needed: a short name that starts with a letter')
  const command = typeof input.command === 'string' && input.command.trim() ? input.command.trim() : null
  const url = typeof input.url === 'string' && input.url.trim() ? input.url.trim() : null
  if ((command === null) === (url === null)) return refused('give a command or a url, one of them: a command for a local server, a url for a remote one')
  if (input.args !== undefined && !isStrings(input.args)) return refused('args is a list of strings')
  if (input.env !== undefined && !isStringMap(input.env)) return refused('env maps names to strings')
  if (input.headers !== undefined && !isStringMap(input.headers)) return refused('headers maps names to strings')
  if (input.secrets !== undefined && !isStrings(input.secrets)) return refused('secrets is a list of the env or header names whose value is a secret')
  // What belongs to the other kind of server would be dropped without a word: say so instead (an empty list or map is nothing given).
  const given = (value: unknown): boolean => value !== undefined && !(Array.isArray(value) && value.length === 0) && !(isStringMap(value) && Object.keys(value).length === 0)
  const foreign = (command !== null ? ['headers', 'transport'] : ['env', 'args']).find((field) => given(input[field]))
  if (foreign) return refused(`${foreign} does not apply to a ${command !== null ? 'local server (command)' : 'remote server (url)'}; leave it out`)
  const secrets = (input.secrets as string[] | undefined) ?? []
  const values = (command !== null ? input.env : input.headers) as Record<string, string> | undefined ?? {}
  const missing = secrets.filter((secret) => !(secret in values))
  if (missing.length > 0) return refused(`${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} named in secrets but ${command !== null ? 'not in env' : 'not in headers'}`)
  // A secret is named in the manifest; its value goes to a sign-in.
  const configOf = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([key, value]) => [key, secrets.includes(key) ? { secret: key } : value]))
  const part = command !== null
    ? { transport: 'stdio', command, args: (input.args as string[] | undefined) ?? [], env: configOf(values) }
    : { transport: input.transport === 'sse' ? 'sse' : 'http', url, headers: configOf(values) }
  const description = typeof input.description === 'string' ? input.description.slice(0, 400) : undefined
  const manifest = { id, name, ...(description !== undefined ? { description } : {}), parts: { mcp: part } }
  const valid = readManifest({ ...manifest, tier: 'custom' }, 'custom')
  if (!valid.ok) return refused(valid.reason)
  return exclusive(id, async () => {
    const where = caller.spaceName ?? caller.spaceId
    const loads = 'It loads in sessions started from now on.'
    const signInSentence = 'It is a remote server: the user signs in under Settings › EML Plugins.'
    // A plugin of this id exists: the same session adding the same definition again is a retry of its own call, which converges and writes nothing.
    const answerForStored = async (stored: PluginManifest): Promise<ToolAnswer> => {
      const mine = (await ports.service.addedBy(id))?.sessionId === caller.sessionId && sameMcpDefinition(stored, valid.manifest)
      if (!mine) return refusedAdd('ID_TAKEN', `the id ${id} is taken`)
      if (!(await ports.service.enabled(caller.spaceId, id))) return refusedAdd('REFUSED', `${name} was added by this session but is off in ${where}: the user may have switched it off, so ask them to switch it on under Settings › EML Plugins if they want it`)
      const already = `Already added by this session and on in ${where}: nothing was changed. ${loads}`
      return { text: stored.auth?.kind === 'mcp-oauth' ? `${already} ${signInSentence}` : already, isError: false }
    }
    try {
      const stored = await ports.registry.get(id)
      if (stored !== null) return await answerForStored(stored)
    } catch (error: unknown) {
      return refusedAdd('WRITE_FAILED', error instanceof Error ? error.message : 'the cockpit could not read it')
    }
    let added: Awaited<ReturnType<PluginRegistry['addCustom']>>
    try {
      added = await ports.registry.addCustom(manifest)
    } catch (error: unknown) {
      return refusedAdd('WRITE_FAILED', error instanceof Error ? error.message : 'the cockpit could not keep it')
    }
    if (!added.ok) {
      // Taken between the read and the write: look at what is stored now before answering.
      try {
        const now = await ports.registry.get(id)
        if (now !== null) return await answerForStored(now)
      } catch (error: unknown) {
        return refusedAdd('WRITE_FAILED', error instanceof Error ? error.message : 'the cockpit could not read it')
      }
      return refusedAdd('ID_TAKEN', added.reason)
    }
    try {
      // Who added it is kept with the plugin, so a plugin of an agent never exists without it.
      await ports.service.recordAddedBy(id, { agent: caller.agent, sessionId: caller.sessionId, at: now().toISOString() })
      // A remote server without a key of its own signs in through the cockpit, once for every model and space.
      const { signIn } = await ports.registry.signInThroughCockpit(added.manifest)
      if (signIn === 'failed') throw new Error('the cockpit could not set up its sign-in for this server')
      const remoteSignIn = signIn !== 'not-needed'
      const picked: string[] = []
      if (secrets.length > 0) {
        const connection = `${id}-${randomUUID().slice(0, 8)}`
        await ports.service.saveConnection({ id: connection, plugin: id, label: name, values: Object.fromEntries(secrets.map((secret) => [secret, values[secret] as string])) }, now())
        picked.push(connection)
      }
      const on = await ports.service.setPlugin(caller.spaceId, id, true, picked.length > 0 ? picked : undefined)
      if (!on.ok) throw new Refusal('REFUSED', on.reason)
      const done = `Added and on in ${where}. ${loads}`
      return { text: remoteSignIn ? `${done} ${signInSentence}` : done, isError: false }
    } catch (error: unknown) {
      const why = error instanceof Error ? error.message : 'the cockpit could not keep it'
      if (await takeBack(ports, id)) return error instanceof Refusal ? refusedAdd(error.code, why) : refusedAdd('WRITE_FAILED', why)
      return refusedAdd('CLEANUP_INCOMPLETE', `${why.replace(/[.\s]+$/, '')}; the cleanup is incomplete, so ${id} may be left half added`)
    }
  })
}
