import type { Clock } from '../ports/clock'
import type { MediaFiles } from '../ports/media-files'
import type { ThreadStore } from '../ports/thread-store'

export interface SweepMediaDeps {
  threads: ThreadStore
  media: MediaFiles
  clock: Clock
}

/** A file is saved before its message is stored: one younger than this may still be on its way. */
const SAVING_MS = 60 * 60_000

/** Removes the files no message holds any more: of messages that went, and any left over. How many. */
export async function sweepMedia(deps: SweepMediaDeps): Promise<number> {
  let removed = 0
  for (const path of await deps.threads.dropOrphanFiles()) {
    await deps.media.remove(path)
    removed += 1
  }
  const held = new Set(await deps.threads.filePaths())
  for (const path of await deps.media.list(new Date(Date.parse(deps.clock.now()) - SAVING_MS).toISOString())) {
    if (held.has(path)) continue
    await deps.media.remove(path)
    removed += 1
  }
  return removed
}
