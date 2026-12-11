import { NEWS_HEADER, newsLines, newsOf, type JournalEntry } from '../domain/journal-news.js'
import type { JournalSeen } from '../session-ledger.js'

/**
 * What a session has seen of its task's journal, and the news it has not (domain/journal-news.ts). The news goes with
 * its next prompt (application/task-reads.ts, chat-bridge.ts), and a hand-over while there is some is refused once
 * (application/record-end-turn.ts).
 *
 * Seen is kept by entry id: entries come ordered by their time, and one synced late sorts into the middle. The first
 * sight of a task (a new session, or one that moved to another task) counts its whole journal as seen, so a session
 * is told only what came after it started there. The ledger keeps the newest MAX_IDS ids and a floor: the time of the
 * newest id that made way; an entry at or before it counts as seen. The ids make way at a read of the journal, which
 * has their times: between two reads the ledger holds the ids seen meanwhile beyond MAX_IDS. Nothing is held but the
 * ledger's data, and what a session has seen survives a restart of the host, so a restart, like a compaction or a
 * stopped turn, sends nothing again.
 */

const MAX_IDS = 200

export interface JournalNewsDeps {
  /** What the session has seen (session-ledger.ts journalSeen). */
  seenOf(sessionId: string): JournalSeen | undefined
  setSeen(sessionId: string, seen: JournalSeen): void
  /** A time as the user reads it, in their zone. */
  zoned(at: string): string
}

/** The news for a session: the text it reads, its lines, and the ids of the entries it names. */
export interface News {
  text: string
  lines: string[]
  ids: string[]
}

export interface JournalNews {
  /** The news in these entries of the task's journal; null: none. The first sight of the task counts them all as seen. */
  unseen(sessionId: string, taskId: string, entries: readonly JournalEntry[]): News | null
  /** The session has these entries now. */
  seen(sessionId: string, taskId: string, ids: readonly string[]): void
  /** The session never got these after all (a prompt dropped before the agent read it): they are news again. */
  takeBack(sessionId: string, taskId: string, ids: readonly string[]): void
}

/**
 * The ids, the newest MAX_IDS of them by the journal's times; those that make way move the floor. An id the journal
 * does not have is gone from it and makes way first.
 */
function kept(taskId: string, ids: readonly string[], floor: string | undefined, entries: readonly JournalEntry[]): JournalSeen {
  const times = new Map(entries.map((e) => [e.id, e.at ?? '']))
  const time = (id: string) => times.get(id) ?? ''
  const ordered = [...new Set(ids)].sort((a, b) => (time(a) < time(b) ? -1 : time(a) > time(b) ? 1 : 0))
  const out = ordered.slice(0, Math.max(0, ordered.length - MAX_IDS))
  const moved = out.map(time).reduce((a, b) => (b > a ? b : a), floor ?? '')
  return { taskId, ids: ordered.slice(out.length), ...(moved ? { floor: moved } : {}) }
}

export function createJournalNews(deps: JournalNewsDeps): JournalNews {
  const stored = (sessionId: string, taskId: string): JournalSeen | null => {
    const seen = deps.seenOf(sessionId)
    return seen?.taskId === taskId ? seen : null
  }

  return {
    unseen(sessionId, taskId, entries) {
      const found = stored(sessionId, taskId)
      if (!found) {
        deps.setSeen(sessionId, kept(taskId, entries.map((e) => e.id), undefined, entries))
        return null
      }
      const seen = found.ids.length > MAX_IDS ? kept(taskId, found.ids, found.floor, entries) : found
      if (seen !== found) deps.setSeen(sessionId, seen)
      const ids = new Set(seen.ids)
      const fresh = entries.filter((e) => !ids.has(e.id) && !(seen.floor && (e.at ?? '') <= seen.floor))
      const news = newsOf(fresh, sessionId)
      if (news.length === 0) return null
      const lines = newsLines(news, taskId, deps.zoned)
      return { text: [NEWS_HEADER, ...lines].join('\n'), lines, ids: news.map((e) => e.id) }
    },

    seen(sessionId, taskId, ids) {
      const seen = stored(sessionId, taskId)
      if (!seen || ids.length === 0) return
      deps.setSeen(sessionId, { ...seen, ids: [...new Set([...seen.ids, ...ids])] })
    },

    takeBack(sessionId, taskId, ids) {
      const seen = stored(sessionId, taskId)
      if (!seen || ids.length === 0) return
      const back = new Set(ids)
      deps.setSeen(sessionId, { ...seen, ids: seen.ids.filter((id) => !back.has(id)) })
    },
  }
}
