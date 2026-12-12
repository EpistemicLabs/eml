import { appendJournal, noteInput, type Entry, type JournalObject } from '../entries'
import { CALL_KEYS, keyList, unknownFieldsText, unknownKeys } from '../contract/calls'
import { CommandError, inputObject, requireText, type CommandModule } from './types'

/** journal.append — a line in a mission's or a workspace's journal (v0.29). */
export interface JournalAppendInput {
  object: string
  id: string
  text: string
  kind?: string
  how?: string
  data?: Record<string, unknown>
}

/** The objects whose journal takes a line of its own; an engram's goes through its own command (task.track). */
const NOTED: readonly JournalObject[] = ['mission', 'workspace']

/**
 * journal.append — a note in the journal of a mission or a workspace: progress on the mission, or the handoff of a
 * session that works on no task (decision log-removal-ships-in-schema-29). The same rules as a task's note
 * (entries.ts noteInput): an agent names its kind and how it knows, the cockpit its own kind, a person neither.
 */
export const journalAppend: CommandModule<JournalAppendInput, Entry> = {
  name: 'journal.append',
  validate(input) {
    const o = inputObject('journal.append', input)
    const unknown = unknownKeys(o, CALL_KEYS['journal.append'])
    if (unknown.length > 0) throw new CommandError('INVALID', `Invalid command: ${unknownFieldsText(unknown)} — journal.append takes ${keyList(CALL_KEYS['journal.append'])}.`)
    if (!(NOTED as readonly unknown[]).includes(o.object)) throw new CommandError('INVALID', `Invalid command: journal.append writes to a ${NOTED.join(' or a ')}'s journal (a task's goes through eml_track_task).`)
    requireText(o, 'id', 'Invalid command: id is required (the mission or workspace).')
    requireText(o, 'text', 'Invalid engram: text is required — what the note says.')
    return o as unknown as JournalAppendInput
  },
  apply(ctx, input) {
    const object = input.object as JournalObject
    const exists = object === 'mission' ? ctx.eml.missions.exists(input.id) : ctx.eml.workspaces.exists(input.id)
    if (!exists) throw new CommandError('NOT_FOUND', `${object} "${input.id}" not found`)
    return appendJournal(ctx.db, { kind: object, id: input.id }, noteInput(ctx.stamp.actor.ingestion_method, input), ctx.stamp)
  },
}
