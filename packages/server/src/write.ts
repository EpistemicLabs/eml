import { CommandError, aliasScope, knownAssignees, spacePeople, type CommandMap, type CommandName, type EML, type Env, type SpaceMember } from '@engramprotocol/core'
import type { Sync } from './sync/sync'
import { resolveCommandIds } from './id-prefix'

/**
 * The server's one write seam (v0.21, spec team-brain-sync-client-spec §4).
 * Every write route runs its command here. A private brain writes directly
 * (eml.apply). A shared brain is written through its relay (`sync`, a
 * confirmed write); without a live connection it is read-only. A brain whose
 * team file exists but cannot be used (`sync` an Error) is shared and
 * read-only until the user fixes it. A brain without a genesis — an empty
 * brain only /team/create or /team/join act on — takes no write either. A
 * brain a mission move holds (`moving`, move.ts) refuses the write at once,
 * before it would wait on the move's lock.
 */
export async function applyWrite<N extends CommandName>(eml: EML, given: { name: N, input: CommandMap[N][0] }, env: Env, sync: Sync | Error | undefined, moving = false): Promise<CommandMap[N][1]> {
  if (moving) throw busy()
  if (sync instanceof Error) throw readOnly(`it stopped: its team file cannot be used (${sync.message})`, true)
  // short ids become full ids before anything checks or logs the command (id-prefix.ts)
  const command = resolveCommandIds(eml, given)
  checkAssignees(eml, command, env, sync)
  settleTaskAgent(eml, command, env, sync)
  checkAgentTask(eml, command, env, sync)
  if (sync) return await sync.write(command, env) as CommandMap[N][1]
  // a brain with a sync is shared even before its genesis arrived from the relay
  if (eml.teamBrain() !== null) throw readOnly('it is not connected to its relay')
  if (!eml.hasGenesis()) throw readOnly('it is not created yet')
  return eml.apply(command, env)
}

/** The HTTP status a rejected command is answered with, by its code (core CommandError): not found, a topic that exists, else invalid. */
export function commandStatus(code: string): number {
  return code === 'NOT_FOUND' ? 404 : code === 'TOPIC_EXISTS' ? 409 : 400
}

/** A write the server did not do as asked — a shared brain's refusal, a brain held by a move: its HTTP status, code and the text the caller reads. */
export class SharedWriteError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
    this.name = 'SharedWriteError'
  }
}

/**
 * 503 SHARED_BRAIN_READ_ONLY: the shared brain takes no write right now; reads
 * still work. `lasting` when it does not clear up by itself and needs the user.
 */
export function readOnly(reason: string, lasting = false): SharedWriteError {
  const next = lasting ? 'this needs the user — tell them' : 'try the write again once it is back'
  return new SharedWriteError(503, 'SHARED_BRAIN_READ_ONLY', `This shared brain is read-only right now: ${reason}. Reads still work; ${next}.`)
}

/** 503 BRAIN_BUSY: a mission is being moved out of this brain (move.ts holds its lock); nothing was written. Text agreed by Dominik 2026-11-03. */
export function busy(): SharedWriteError {
  return new SharedWriteError(503, 'BRAIN_BUSY', 'This brain is busy right now: a mission is being moved out of it. Reads still work; try the write again in a moment.')
}

/**
 * The members a shared brain's reads see as its users (core spacePeople);
 * undefined for a private brain, none for a shared one whose team file
 * cannot be used.
 */
export function spaceMembers(sync: Sync | Error | undefined): SpaceMember[] | undefined {
  if (sync === undefined) return undefined
  return sync instanceof Error ? [] : sync.spaceMembers()
}

/**
 * A task's assignee_ids name who works in the brain: its users and agents as
 * eml_read_object lists them (core spacePeople), or the writer and its agent.
 * Checked here, where the write is authored, and never on replay: a shared
 * brain's member handles are readable only with its key, so replicas could
 * judge an op differently, and older ops keep what they assigned.
 */
function checkAssignees(eml: EML, command: { name: CommandName, input: unknown }, env: Env, sync: Sync | undefined): void {
  const input = command.input as Record<string, unknown> | null
  const handles = command.name === 'engram.create' ? (input?.properties as Record<string, unknown> | undefined)?.assignee_ids
    : command.name === 'task.track' ? input?.assignee_ids
    : undefined
  if (!Array.isArray(handles) || handles.length === 0) return
  const known = knownAssignees(eml, spaceMembers(sync))
  for (const own of [env.actor.handle, env.actor.agent]) if (own) known.add(own)
  const unknown = handles.filter(h => typeof h !== 'string' || !known.has(h))
  if (unknown.length === 0) return
  const list = [...known].sort().join(', ')
  throw new CommandError('INVALID', `Invalid engram: assignee_ids names ${unknown.map(h => `"${String(h)}"`).join(', ')}, who ${unknown.length > 1 ? 'do' : 'does'} not work in this brain. Known handles: ${list || 'none'} (eml_read_object object=user · agent).`)
}

/**
 * A task an agent writes has a place and an owner: its scope is mission.<id>, or global for a task of the space, and its
 * assignee_ids name at least one person of the brain (spacePeople's users, or the writer's
 * own handle) and no agent — an agent works on a task as its agent, never as its owner
 * (decision task-assignee-owner-and-agent-delegate). Applies to a create, and to a track that
 * moves the task or replaces its owners. Checked where the write is authored, like
 * assignee_ids, never on replay: what older ops wrote stays, and a person's own writes are free.
 */
function checkAgentTask(eml: EML, command: { name: CommandName, input: unknown }, env: Env, sync: Sync | undefined): void {
  if (!env.actor.agent) return
  const input = command.input as Record<string, unknown> | null
  const create = command.name === 'engram.create' && input?.type === 'task'
  if (!create && command.name !== 'task.track') return
  // v0.28: project.<id> is mission.<id> (aliases.ts)
  const scope = aliasScope(input?.scope)
  // A task serves a mission, or no mission and belongs to the space: scope global (decision space-level-tasks-allowed).
  if ((create || scope !== undefined) && !(typeof scope === 'string' && (scope.startsWith('mission.') || scope === 'global'))) {
    throw new CommandError('INVALID', `Invalid engram: a task an agent ${create ? 'creates' : 'moves'} belongs to a mission — scope mission.<id> — or, when it serves no mission, to the space — scope global; not ${typeof scope === 'string' ? scope : 'none'}. Take the mission the work is for (the parent task's mission for a sub-task).`)
  }
  const owners = create ? (input?.properties as Record<string, unknown> | undefined)?.assignee_ids : input?.assignee_ids
  if (!create && owners === undefined) return
  const handles = Array.isArray(owners) ? owners.filter((h): h is string => typeof h === 'string') : []
  const { people, agentIds } = taskOwnerPeople(eml, env, sync, env.actor.handle)
  const asAgents = handles.filter(h => agentIds.has(h) && !people.has(h))
  if (asAgents.length > 0) {
    throw new CommandError('INVALID', `Invalid engram: assignee_ids names the agent ${asAgents.map(h => `"${h}"`).join(', ')} — assignee_ids is the task's owner, a person; the agent working on it is the task's agent (agent).`)
  }
  if (!handles.some(h => people.has(h))) {
    throw new CommandError('INVALID', `Invalid engram: a task an agent ${create ? 'creates' : 'changes'} has an owner — assignee_ids names at least one person (${[...people].sort().join(', ') || 'none'}). Take the parent task's owner for a sub-task, else ${env.actor.handle ?? 'the person you work for'}.`)
  }
}

/**
 * Who may own a task an agent writes: the people of the brain (spacePeople's users, and `self`, the person
 * writing) without its agents; and the agents, the writer's own among them. One set for the check
 * (checkAgentTask) and the default (defaultAgentTaskOwner), so an owner the default picks passes the check.
 */
function taskOwnerPeople(eml: EML, env: Env, sync: Sync | Error | undefined, self: string | null): { people: Set<string>, agentIds: Set<string> } {
  const { users, agents } = spacePeople(eml, spaceMembers(sync))
  const agentIds = new Set<string>([...agents.map(a => a.id as string), ...(env.actor.agent ? [env.actor.agent] : [])])
  const people = new Set(users.map(u => u.id as string))
  if (self) people.add(self)
  for (const id of agentIds) if (id !== self) people.delete(id)
  return { people, agentIds }
}

/** The owner the server set on a task an agent created without one, and where it came from. */
export interface OwnerSet {
  assignee_ids: string[]
  /** parent: the parent task's owners (a sub-task) · writer: the person the agent works for */
  from: 'parent' | 'writer'
}

/**
 * A task an agent creates without an owner gets one here, before the write is authored: the owners of
 * its parent task for a sub-task (those of them who are people of the brain), else the person the agent
 * writes for (a shared brain's own member, else the token's handle). The owner lands in the command's
 * input, so the logged op carries it and every replay derives the same task; checkAgentTask then finds
 * it set. Returns what was set, for the reply; null when the agent named an owner, a person writes
 * (a person's own writes are free), or there is nobody to name (checkAgentTask then refuses as before).
 */
export function defaultAgentTaskOwner(eml: EML, command: { name: CommandName, input: unknown }, env: Env, sync: Sync | Error | undefined): OwnerSet | null {
  if (!env.actor.agent || command.name !== 'engram.create') return null
  const input = command.input as Record<string, unknown> | null
  if (input?.type !== 'task') return null
  const props = (input.properties ?? {}) as Record<string, unknown>
  // only a missing owner is filled in: any other value goes on to be checked (and refused) as sent
  const given = props.assignee_ids
  if (given !== undefined && given !== null && !(Array.isArray(given) && given.length === 0)) return null
  const live = sync !== undefined && !(sync instanceof Error)
  const writer = (live ? sync.ownHandle() : null) ?? env.actor.handle ?? null
  const { people } = taskOwnerPeople(eml, env, sync, writer)
  let owners: string[] = []
  let from: OwnerSet['from'] = 'writer'
  if (typeof input.parent_id === 'string') {
    const parent = eml.engrams.getRaw(input.parent_id)
    const theirs = parent?.type === 'task' ? (parent.properties as { assignee_ids?: unknown } | null)?.assignee_ids : undefined
    owners = Array.isArray(theirs) ? theirs.filter((h): h is string => typeof h === 'string' && people.has(h)) : []
    if (owners.length > 0) from = 'parent'
  }
  if (owners.length === 0 && writer && people.has(writer)) owners = [writer]
  if (owners.length === 0) return null
  input.properties = { ...props, assignee_ids: owners }
  return { assignee_ids: owners, from }
}

/**
 * v0.27 (decision task-agent-and-mode-fields): a task's agent is one of its owner's agents, and only its owner — or
 * their agent — sets it autonomous, so no agent works on its own for someone who did not say so. Checked where the
 * write is authored, like assignee_ids, never on replay. The agent a write leaves out is filled in here, into the
 * command's input, so the logged op carries it: on a new task, on a task that has none yet, and when the owner
 * changes to someone their agent does not work for — the writer's own agent when they own the task, else the one
 * agent that works for the owner, else in a private brain its one agent (none when there are several: then the
 * write names it).
 *
 * Whom an agent works for: the handles it has written for (spacePeople's works_for), and an agent that has written
 * nothing yet counts for the owner who names it. A private brain has one person, so there the agent is only checked
 * to be an agent of the brain and the owner check does not apply (its tasks may name an owner that is not its
 * token's handle).
 */
function settleTaskAgent(eml: EML, command: { name: CommandName, input: unknown }, env: Env, sync: Sync | undefined): void {
  const input = command.input as Record<string, unknown> | null
  if (!input) return
  const create = command.name === 'engram.create' && input.type === 'task'
  if (!create && command.name !== 'task.track') return
  const old = create ? null : eml.engrams.getRaw(String(input.id ?? ''))
  if (!create && old?.type !== 'task') return
  const oldProps = (old?.properties ?? {}) as Record<string, unknown>
  if (create && (input.properties === undefined || input.properties === null)) input.properties = {}
  const fields = (create ? input.properties : input) as Record<string, unknown>

  const shared = sync !== undefined
  const writer = (shared ? sync.ownHandle() : null) ?? env.actor.handle ?? null
  const named = (v: unknown) => (Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined)
  const oldOwner = old ? named(oldProps.assignee_ids) ?? old.ingested_by ?? null : null
  const owner = named(fields.assignee_ids) ?? (create ? writer : oldOwner)
  const ownerChanged = !create && fields.assignee_ids !== undefined && owner !== oldOwner

  const { agents } = spacePeople(eml, spaceMembers(sync))
  const all = new Set(agents.map(a => a.id))
  if (env.actor.agent) all.add(env.actor.agent)
  const ownersAgents = new Set(agents.filter(a => owner !== null && a.works_for.includes(owner)).map(a => a.id))
  if (env.actor.agent && writer !== null && writer === owner) ownersAgents.add(env.actor.agent)
  const newAgents = new Set(agents.filter(a => a.works_for.length === 0).map(a => a.id))
  const works = (agent: string) => !shared ? all.has(agent) : ownersAgents.has(agent) || (writer === owner && newAgents.has(agent))

  if (typeof fields.agent === 'string') {
    if (!all.has(fields.agent)) {
      throw new CommandError('INVALID', `Invalid engram: agent names "${fields.agent}", who is not an agent of this brain. Agents: ${[...all].sort().join(', ') || 'none'} (eml_read_object object=agent).`)
    }
    if (!works(fields.agent)) {
      throw new CommandError('INVALID', `Invalid engram: agent "${fields.agent}" does not work for the task's owner ${owner ?? '(none)'} — a task's agent is one of its owner's agents (${[...ownersAgents].sort().join(', ') || 'none yet'}). To have another member's agent do it, make that member the owner.`)
    }
  } else if (fields.agent === undefined) {
    const current = typeof oldProps.agent === 'string' ? oldProps.agent : undefined
    if (create || current === undefined || (ownerChanged && !works(current))) {
      const own = env.actor.agent && (!shared || writer === owner) ? env.actor.agent : undefined
      const one = (set: Set<string>) => (set.size === 1 ? [...set][0] : undefined)
      const pick = own ?? one(ownersAgents) ?? (!shared ? one(all) : undefined)
      if (pick !== undefined) fields.agent = pick
    }
  }

  const autonomous = fields.mode === 'autonomous' || fields.start === true || typeof fields.requested_at === 'string'
  if (shared && autonomous && owner !== writer) {
    throw new CommandError('INVALID', `Invalid engram: only the task's owner (${owner ?? 'none'}) or their agent sets it autonomous — their agent then works on it on its own. Leave it with_you; ${owner ?? 'the owner'} switches it when they want.`)
  }
}
