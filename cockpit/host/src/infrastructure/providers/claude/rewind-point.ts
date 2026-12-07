import * as fs from 'node:fs'
import type { RewindPoint } from '../../../domain/rewind.js'

/**
 * Where a Claude Code conversation goes on from when a message of the user and everything after it are dropped: the
 * entry the message hangs on in the transcript (its `parentUuid`), which may be an attachment rather than the agent's
 * answer. A truncating resume (`resumeSessionAt`) goes on from there. A message with no message of the user or the
 * agent before it is the first: before it, the conversation starts anew.
 */

interface Entry {
  type?: unknown
  uuid?: unknown
  parentUuid?: unknown
}

/** The rewind point in a transcript's lines; null when they hold no message of the user under that id. */
export function rewindPointIn(transcript: string, messageId: string): RewindPoint | null {
  const entries = new Map<string, Entry>()
  for (const line of transcript.split('\n')) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line) as Entry
      if (typeof entry.uuid === 'string') entries.set(entry.uuid, entry)
    } catch {
      // A line cut off mid-write.
    }
  }
  const message = entries.get(messageId)
  if (message?.type !== 'user') return null
  const at = typeof message.parentUuid === 'string' && message.parentUuid ? message.parentUuid : null
  // What the CLI wrote at the start (attachments) before the first message goes with it.
  for (let walk = at, seen = 0; walk && seen < entries.size; seen += 1) {
    const entry = entries.get(walk)
    // A chain this transcript does not hold all of: something came before.
    if (!entry) return { at }
    if (entry.type === 'user' || entry.type === 'assistant') return { at }
    walk = typeof entry.parentUuid === 'string' ? entry.parentUuid : null
  }
  return { at: null }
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
