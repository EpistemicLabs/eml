import type { RuntimeEvent } from './session-runtime.js'
import { UPLOAD_ID } from './chat-attachments.js'

/**
 * Rewinding a chat: going back to before a message the user sent, in the conversation, in the files the agent
 * changed since, or both. The message's text goes back into the message box; nothing is sent. A runtime with the
 * `rewind` feature does it (domain/session-runtime.ts); application/rewind-session.ts runs it.
 *
 * Domain layer: types and rules only, no I/O.
 */

/**
 * Where a conversation goes on from after a rewind. `at`: the entry of the stored conversation it is resumed at (the
 * one before the dropped message); null: before the first message, so a new conversation. `dropsTurn`: the message
 * whose turn the resume drops, for the agent CLI to check that nothing else is dropped with it.
 */
export interface RewindPoint {
  at: string | null
  dropsTurn?: string
}

/**
 * What restoring the files to before a message changes. `changes`: these files go back (`files` absolute paths;
 * a file made since is deleted); `none`: nothing changed since; `unavailable`: there is no checkpoint to go back to.
 */
export interface FileRestore {
  state: 'changes' | 'none' | 'unavailable'
  files: string[]
  insertions: number
  deletions: number
}

/** A rewind that a pending conversation still goes by: the message it went back to before, and where it resumes. */
export interface PendingRewind {
  messageId: string
  point: RewindPoint
}

/** Why a rewind or a withdrawal did not happen. */
export type RewindRefusal =
  | 'unsupported'
  | 'busy'
  | 'unknown_message'
  | 'answered'
  | 'refused'
  | 'no_checkpoint'
  | 'code_failed'
  | 'start_failed'
  | 'already_taken'
  | 'still_running'
  | 'withdraw_failed'
  | 'stopped'
  | 'failed'

/** A message the user sent, as the session's log holds it. */
export type SentMessage = Extract<RuntimeEvent, { kind: 'user_message' }>

/** What goes back into the message box: the text, the attached files by upload id, and how many images to paste again. */
export interface RestoredMessage {
  text: string
  files: Array<{ id: string; name: string; size: number }>
  images: number
}

/** A restore of the files with nothing to go back to. */
export const NO_FILE_RESTORE: FileRestore = { state: 'unavailable', files: [], insertions: 0, deletions: 0 }

/** The messages the user wrote, newest first, each once: what a rewind can go back to before. */
export function rewindTargets(events: readonly RuntimeEvent[]): SentMessage[] {
  const latest = new Map<string, SentMessage>()
  for (const event of events) {
    if (event.kind !== 'user_message' || event.origin) continue
    latest.delete(event.id)
    latest.set(event.id, event)
  }
  return [...latest.values()].reverse()
}

/**
 * The conversation without the message and everything after it; the end of a stored history stays, so what follows
 * is still live. A message it does not hold changes nothing.
 */
export function cutBefore(events: RuntimeEvent[], messageId: string): RuntimeEvent[] {
  const index = events.findIndex((event) => event.kind === 'user_message' && event.id === messageId)
  if (index < 0) return events
  const ended = events.slice(index).some((event) => event.kind === 'history_end')
  return [...events.slice(0, index), ...(ended ? [{ kind: 'history_end' } as const] : [])]
}

const ANSWERS = new Set<RuntimeEvent['kind']>(['text', 'text_delta', 'thinking', 'thinking_delta', 'tool_call'])

/** The agent wrote, thought or called a tool: it answers the message before. */
export const isAnswer = (event: RuntimeEvent): boolean => ANSWERS.has(event.kind)

/** The agent wrote, thought or called a tool after the message: taking it back would drop that too. */
export function answeredSince(events: readonly RuntimeEvent[], messageId: string): boolean {
  const index = events.findIndex((event) => event.kind === 'user_message' && event.id === messageId)
  return index >= 0 && events.slice(index + 1).some(isAnswer)
}

const files = (count: number): string => `${count} ${count === 1 ? 'file' : 'files'}`

/** What the agent is told with its next prompt after only the files went back. */
export function restoreNote(count: number): string {
  return `The user restored ${files(count)} to how ${count === 1 ? 'it was' : 'they were'} before an earlier message. Re-read files before relying on them.`
}

/** The upload id of an attached file: the name of the folder it was stored in. */
function uploadIdOf(path: string): string | null {
  const parts = path.split(/[\\/]/)
  const id = parts.at(-2) ?? ''
  return UPLOAD_ID.test(id) ? id : null
}

/** What goes back into the message box for these messages, in order: their texts a blank line apart. */
export function restoredOf(...messages: SentMessage[]): RestoredMessage {
  return {
    text: messages.map((message) => message.text).filter((text) => text.trim()).join('\n\n'),
    files: messages.flatMap((message) => (message.files ?? []).flatMap((file) => {
      const id = uploadIdOf(file.path)
      return id && file.size !== null ? [{ id, name: file.name, size: file.size }] : []
    })),
    images: messages.reduce((sum, message) => sum + (message.images?.length ?? 0), 0),
  }
}

/** A rewind's line in the chat, for everyone on it. `time`: when the message was sent, where known. */
export function rewoundNotice(time: string | null, conversation: boolean, restoredFiles: number): string {
  const before = time ? `before ${time}` : 'before your message'
  if (!conversation) return `Restored ${files(restoredFiles)} to ${before}`
  return `Rewound to ${before}${restoredFiles > 0 ? ` · ${files(restoredFiles)} restored` : ''}`
}

/** Whether trying the same again can work. */
export const retryable = (reason: RewindRefusal): boolean => reason === 'busy' || reason === 'start_failed' || reason === 'still_running' || reason === 'withdraw_failed'

const REFUSALS: Record<RewindRefusal, string> = {
  unsupported: 'This agent can\'t rewind its chat.',
  busy: 'A rewind of this chat is under way. Try again in a moment.',
  unknown_message: 'That message isn\'t in this conversation any more. Pick another one.',
  answered: 'The agent had already answered, so it was only stopped.',
  refused: 'Couldn\'t rewind: the agent took in another message during that turn. Nothing changed. Pick an earlier message.',
  no_checkpoint: 'The files can\'t be restored: this session started before rewind was switched on. Nothing changed. Restore the conversation only.',
  code_failed: 'Couldn\'t restore the files. Nothing changed. Try again, or restore the conversation only.',
  start_failed: 'The session didn\'t start again, so the conversation wasn\'t rewound. Try again.',
  already_taken: 'The agent has taken that message already, so it can\'t be taken back. Stop the agent, or rewind to before it.',
  still_running: 'The agent\'s turn didn\'t stop in time. Nothing changed. Try again in a moment.',
  failed: 'Something went wrong during the rewind. Check the chat before you try again.',
  stopped: 'The agent was stopped, but this message can\'t be taken back: it stays in the chat.',
  withdraw_failed: 'Couldn\'t take the message back. Try again; if it keeps failing, update Claude Code (Settings › About › Claude Code).',
}

/** What the user is told for a refusal: what happened and what to do. `codeRestored`: the files went back all the same. */
export function refusalMessage(reason: RewindRefusal, codeRestored = false): string {
  const text = REFUSALS[reason]
  return codeRestored ? `${text.replace(' Nothing changed.', '')} The files were restored.` : text
}
