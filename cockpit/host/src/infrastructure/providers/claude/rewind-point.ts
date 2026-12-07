import * as fs from 'node:fs'
import type { RewindPoint } from '../../../domain/rewind.js'

/**
 * Where a Claude Code conversation goes on from when a message of the user and everything after it are dropped: the
 * entry the message hangs on in the transcript (its `parentUuid`), which may be an attachment rather than the agent's
 * answer. A truncating resume (`resumeSessionAt`) goes on from there. The first message hangs on nothing: before it,
 * the conversation starts anew.
 */

/** The rewind point in a transcript's lines; null when they hold no message of the user under that id. */
export function rewindPointIn(transcript: string, messageId: string): RewindPoint | null {
  for (const line of transcript.split('\n')) {
    if (!line.includes(messageId)) continue
    let entry: { type?: unknown; uuid?: unknown; parentUuid?: unknown }
    try {
      entry = JSON.parse(line) as typeof entry
    } catch {
      continue
    }
    if (entry.type !== 'user' || entry.uuid !== messageId) continue
    return { at: typeof entry.parentUuid === 'string' && entry.parentUuid ? entry.parentUuid : null }
  }
  return null
}

/** The rewind point in the transcript at `file`; null when there is none or it does not hold the message. */
export async function readRewindPoint(file: string, messageId: string): Promise<RewindPoint | null> {
  let transcript: string
  try {
    transcript = await fs.promises.readFile(file, 'utf8')
  } catch {
    return null
  }
  return rewindPointIn(transcript, messageId)
}
