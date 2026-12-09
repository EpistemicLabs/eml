import { randomUUID } from 'node:crypto'
import type { PluginRegistry } from '../infrastructure/plugins/plugin-registry.js'
import { needsCockpitSignIn } from '../domain/space-plugins.js'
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
  registry: Pick<PluginRegistry, 'get' | 'addCustom' | 'setCustomAuth' | 'removeCustom'>
  service: Pick<SpacePluginService, 'saveConnection' | 'setPlugin' | 'recordAddedBy' | 'forget'>
}

const refused = (why: string): ToolAnswer => ({ text: `Not added: ${why.replace(/[.\s]+$/, '')}.`, isError: true })

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string')
const isStringMap = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((item) => typeof item === 'string')

/** A plugin id from a name: lower case, digits and dashes, starting with a letter; null when nothing of it is usable. */
function idOf(name: string): string | null {
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')
  return /^[a-z]/.test(id) ? id : null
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
  if ((await ports.registry.get(id)) !== null) return refused(`the id ${id} is taken; add it under another name`)
  const added = await ports.registry.addCustom({ id, name, ...(typeof input.description === 'string' ? { description: input.description.slice(0, 400) } : {}), parts: { mcp: part } })
  if (!added.ok) return refused(added.reason)
  try {
    // A remote server without a key of its own signs in through the cockpit, once for every model and space.
    const remoteSignIn = needsCockpitSignIn(added.manifest)
    if (remoteSignIn && !(await ports.registry.setCustomAuth(id, { kind: 'mcp-oauth', scopes: [] }))) throw new Error('the cockpit could not set up its sign-in for this server')
    const picked: string[] = []
    if (secrets.length > 0) {
      const connection = `${id}-${randomUUID().slice(0, 8)}`
      await ports.service.saveConnection({ id: connection, plugin: id, label: name, values: Object.fromEntries(secrets.map((secret) => [secret, values[secret] as string])) }, now())
      picked.push(connection)
    }
    const on = await ports.service.setPlugin(caller.spaceId, id, true, picked.length > 0 ? picked : undefined)
    if (!on.ok) throw new Error(on.reason)
    await ports.service.recordAddedBy(id, { agent: caller.agent, sessionId: caller.sessionId, at: now().toISOString() })
    const where = `Added and on in ${caller.spaceName ?? caller.spaceId}. It loads in sessions started from now on.`
    return { text: remoteSignIn ? `${where} It is a remote server: the user signs in under Settings › EML Plugins.` : where, isError: false }
  } catch (error: unknown) {
    await ports.registry.removeCustom(id)
    await ports.service.forget(id)
    return refused(error instanceof Error ? error.message : 'the cockpit could not keep it')
  }
}
