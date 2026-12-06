import { randomUUID } from 'crypto'
import type Database from 'better-sqlite3'
import type { ThreadMessage, ThreadRef } from '@engramprotocol/channel-bridge-sdk'
import { laterTs } from '../../domain/thread'
import type { AnswerRouting, ThreadLink } from '../../domain/thread'
import { CONTEXT_LIMIT, READ_LIMIT } from '../../ports/thread-store'
import { parseSenderKind } from './stored-shapes'
import type { Adopt, AnswerWake, ChatMessage, KnownChat, NewFile, PendingAnswers, StoredAnswer, StoredFile, ThreadStore, UnlinkedChat } from '../../ports/thread-store'

interface LinkRow { account_id: string; channel_id: string; thread_ts: string; task_id: string; space: string; session_id: string; last_seen_ts: string; url: string | null; linked_at: string; ended_at: string | null }
interface MessageRow { id: string; account_id: string; channel_id: string; thread_ts: string; ts: string; task_id: string; sender_kind: string; sender_name: string; body: string; routing: string; received_at: string; shown: number }
interface PendingRow { id: string; account_id: string; task_id: string; received_at: string; attempts: number; retry_at: string | null; space: string; session_id: string; linked_at: string }
interface FileRow { id: string; message_id: string; path: string; mime_type: string; bytes: number }
interface UnlinkedRow { account_id: string; channel_id: string; thread_ts: string; n: number; first_at: string; last_at: string; last_ts: string; name: string | null; earlier: string | null }
interface KnownRow { account_id: string; channel_id: string; thread_ts: string; last_at: string; name: string | null }

/** The task id of a chat message no task holds. */
const NO_TASK = ''

export class SqliteThreadStore implements ThreadStore {
  constructor(private readonly db: Database.Database) {}

  async link(link: Omit<ThreadLink, 'endedAt'>, adopt: Adopt): Promise<void> {
    this.db.transaction(() => {
      const held = this.row(link.accountId, link)
      this.db
        .prepare(
          `INSERT INTO thread_links (account_id, channel_id, thread_ts, task_id, space, session_id, last_seen_ts, url, linked_at, ended_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT (account_id, channel_id, thread_ts) DO UPDATE SET task_id = excluded.task_id, space = excluded.space,
             session_id = excluded.session_id, last_seen_ts = excluded.last_seen_ts, url = excluded.url, linked_at = excluded.linked_at, ended_at = NULL, absent_at = NULL`,
        )
        .run(link.accountId, link.channelId, link.threadTs, link.taskId, link.space, link.sessionId, held && held.task_id === link.taskId ? held.last_seen_ts : link.lastSeenTs, link.url, link.linkedAt)
      this.db
        .prepare(
          `UPDATE thread_messages SET task_id = ?, space = ?, session_id = ?, routing = 'wake', wake = ?
           WHERE account_id = ? AND channel_id = ? AND thread_ts = ? AND task_id = ? AND confirmed = 0`,
        )
        .run(link.taskId, link.space, link.sessionId, adopt === 'wake' ? 'pending' : null, link.accountId, link.channelId, link.threadTs, NO_TASK)
    })()
  }

  async linkOf(accountId: string, thread: ThreadRef): Promise<ThreadLink | null> {
    const row = this.row(accountId, thread)
    return row ? toLink(row) : null
  }

  async linksOfAccount(accountId: string): Promise<ThreadLink[]> {
    return (this.db.prepare('SELECT * FROM thread_links WHERE account_id = ? AND ended_at IS NULL ORDER BY linked_at').all(accountId) as LinkRow[]).map(toLink)
  }

  async openLinks(): Promise<ThreadLink[]> {
    return (this.db.prepare('SELECT * FROM thread_links WHERE ended_at IS NULL').all() as LinkRow[]).map(toLink)
  }

  async linksOfTask(taskId: string): Promise<ThreadLink[]> {
    return (this.db.prepare('SELECT * FROM thread_links WHERE task_id = ? ORDER BY linked_at').all(taskId) as LinkRow[]).map(toLink)
  }

  async unlink(taskId: string, accountId: string, thread: ThreadRef): Promise<boolean> {
    return this.db.transaction(() => {
      const gone = this.db.prepare('DELETE FROM thread_links WHERE task_id = ? AND account_id = ? AND channel_id = ? AND thread_ts = ?').run(taskId, accountId, thread.channelId, thread.threadTs)
      if (gone.changes === 0) return false
      this.deleteMessages(accountId, thread)
      return true
    })()
  }

  async saveAnswer(link: ThreadLink, message: ThreadMessage, routing: AnswerRouting, receivedAt: string): Promise<boolean> {
    return this.db.transaction(() => {
      // The thread was unlinked since the link was read: nothing of it is kept.
      if (!this.row(link.accountId, link)) return false
      const id = randomUUID()
      const saved = this.db
        .prepare(
          `INSERT INTO thread_messages (id, account_id, channel_id, thread_ts, ts, task_id, sender_kind, sender_name, body, routing, received_at, wake, space, session_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (account_id, channel_id, ts) DO NOTHING`,
        )
        .run(id, link.accountId, link.channelId, link.threadTs, message.ts, link.taskId, message.sender.kind, routing === 'inbox' ? '' : message.sender.name, routing === 'inbox' ? '' : message.text, routing, receivedAt, routing === 'wake' ? 'pending' : null, link.space, link.sessionId)
      const seen = this.row(link.accountId, link)?.last_seen_ts ?? link.lastSeenTs
      this.db.prepare('UPDATE thread_links SET last_seen_ts = ? WHERE account_id = ? AND channel_id = ? AND thread_ts = ?').run(laterTs(seen, message.ts), link.accountId, link.channelId, link.threadTs)
      return saved.changes > 0
    })()
  }

  async saveUnlinked(accountId: string, message: ThreadMessage, receivedAt: string): Promise<boolean> {
    return this.db.transaction(() => {
      const id = randomUUID()
      const saved = this.db
        .prepare(
          `INSERT INTO thread_messages (id, account_id, channel_id, thread_ts, ts, task_id, sender_kind, sender_name, body, routing, received_at, wake, space, session_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unlinked', ?, NULL, '', '') ON CONFLICT (account_id, channel_id, ts) DO NOTHING`,
        )
        .run(id, accountId, message.thread.channelId, message.thread.threadTs, message.ts, NO_TASK, message.sender.kind, message.sender.name, message.text, receivedAt)
      return saved.changes > 0
    })()
  }

  async fileCount(accountId: string, thread: ThreadRef, ts: string): Promise<number | null> {
    const row = this.db.prepare('SELECT m.id, (SELECT COUNT(*) FROM thread_message_files f WHERE f.message_id = m.id) AS n FROM thread_messages m WHERE m.account_id = ? AND m.channel_id = ? AND m.ts = ?')
      .get(accountId, thread.channelId, ts) as { id: string; n: number } | undefined
    return row ? row.n : null
  }

  async attachFiles(accountId: string, thread: ThreadRef, ts: string, files: readonly NewFile[]): Promise<void> {
    const row = this.db.prepare('SELECT id FROM thread_messages WHERE account_id = ? AND channel_id = ? AND ts = ?').get(accountId, thread.channelId, ts) as { id: string } | undefined
    if (!row) throw new Error('the message is not stored')
    this.db.transaction(() => this.saveFiles(row.id, files))()
  }

  async unlinkedChats(accountIds: readonly string[]): Promise<UnlinkedChat[]> {
    if (accountIds.length === 0) return []
    const rows = this.db
      .prepare(
        `SELECT m.account_id, m.channel_id, m.thread_ts, COUNT(*) AS n, MIN(m.received_at) AS first_at, MAX(m.received_at) AS last_at, MAX(m.ts) AS last_ts,
           (SELECT x.sender_name FROM thread_messages x WHERE x.account_id = m.account_id AND x.channel_id = m.channel_id AND x.thread_ts = m.thread_ts
              AND x.task_id = '' AND x.confirmed = 0 ORDER BY x.ts DESC LIMIT 1) AS name,
           (SELECT l.task_id FROM thread_links l WHERE l.account_id = m.account_id AND l.channel_id = m.channel_id AND l.thread_ts = m.thread_ts) AS earlier
         FROM thread_messages m
         WHERE m.task_id = '' AND m.confirmed = 0 AND m.account_id IN (${accountIds.map(() => '?').join(', ')})
         GROUP BY m.account_id, m.channel_id, m.thread_ts ORDER BY last_at DESC, last_ts DESC`,
      )
      .all(...accountIds) as UnlinkedRow[]
    return rows.map((row) => ({
      accountId: row.account_id, thread: { channelId: row.channel_id, threadTs: row.thread_ts }, count: row.n, firstAt: row.first_at, lastAt: row.last_at,
      lastTs: row.last_ts, name: row.name ?? '', earlierTaskId: row.earlier,
    }))
  }

  async ignore(accountId: string, thread: ThreadRef, messageIds: readonly string[]): Promise<number> {
    const statement = this.db.prepare("UPDATE thread_messages SET confirmed = 1 WHERE id = ? AND account_id = ? AND channel_id = ? AND thread_ts = ? AND task_id = '' AND confirmed = 0")
    return this.db.transaction(() => messageIds.reduce((count, id) => count + statement.run(id, accountId, thread.channelId, thread.threadTs).changes, 0))()
  }

  async chatMessages(accountId: string, thread: ThreadRef, space: string, limit: number): Promise<ChatMessage[]> {
    const rows = (this.db
      .prepare("SELECT * FROM thread_messages WHERE account_id = ? AND channel_id = ? AND thread_ts = ? AND routing != 'inbox' AND (task_id = '' OR space = ?) ORDER BY ts DESC LIMIT ?")
      .all(accountId, thread.channelId, thread.threadTs, space, limit) as MessageRow[]).reverse()
    return this.withFiles(rows)
  }

  private withFiles(rows: MessageRow[]): ChatMessage[] {
    const files = this.db.prepare('SELECT * FROM thread_message_files WHERE message_id = ? ORDER BY position')
    return rows.map((row) => ({ ...toAnswer(row), taskId: row.task_id === NO_TASK ? null : row.task_id, files: (files.all(row.id) as FileRow[]).map(toFile) }))
  }

  async waitingMessages(accountId: string, thread: ThreadRef, limit: number): Promise<ChatMessage[]> {
    const rows = this.db
      .prepare("SELECT * FROM thread_messages WHERE account_id = ? AND channel_id = ? AND thread_ts = ? AND task_id = '' AND confirmed = 0 ORDER BY ts ASC, rowid ASC LIMIT ?")
      .all(accountId, thread.channelId, thread.threadTs, limit) as MessageRow[]
    return this.withFiles(rows)
  }

  async knownChats(accountId: string): Promise<KnownChat[]> {
    const rows = this.db
      .prepare(
        `SELECT m.account_id, m.channel_id, m.thread_ts, MAX(m.received_at) AS last_at,
           (SELECT x.sender_name FROM thread_messages x WHERE x.account_id = m.account_id AND x.channel_id = m.channel_id AND x.thread_ts = m.thread_ts
              AND x.sender_kind = 'contact' ORDER BY x.ts DESC LIMIT 1) AS name
         FROM thread_messages m WHERE m.account_id = ? GROUP BY m.account_id, m.channel_id, m.thread_ts ORDER BY last_at DESC`,
      )
      .all(accountId) as KnownRow[]
    return rows.map((row) => ({ accountId: row.account_id, thread: { channelId: row.channel_id, threadTs: row.thread_ts }, name: row.name ?? '', lastAt: row.last_at }))
  }

  async release(ids: readonly string[]): Promise<void> {
    this.each([...ids], "UPDATE thread_messages SET task_id = '', routing = 'unlinked', wake = NULL, retry_at = NULL, space = '', session_id = '' WHERE id = ?", [])
  }

  async file(fileId: string): Promise<StoredFile | null> {
    const row = this.db.prepare('SELECT * FROM thread_message_files WHERE id = ?').get(fileId) as FileRow | undefined
    return row ? toFile(row) : null
  }

  async dropOrphanFiles(): Promise<string[]> {
    return this.db.transaction(() => {
      const rows = this.db.prepare('SELECT * FROM thread_message_files f WHERE NOT EXISTS (SELECT 1 FROM thread_messages m WHERE m.id = f.message_id)').all() as FileRow[]
      this.each(rows.map((row) => row.id), 'DELETE FROM thread_message_files WHERE id = ?', [])
      return rows.map((row) => row.path)
    })()
  }

  async filePaths(): Promise<string[]> {
    return (this.db.prepare('SELECT path FROM thread_message_files').all() as { path: string }[]).map((row) => row.path)
  }

  async pending(): Promise<PendingAnswers[]> {
    const rows = this.db
      .prepare(
        `SELECT m.id, m.account_id, m.task_id, m.received_at, m.attempts, m.retry_at, m.space, COALESCE(l.session_id, m.session_id) AS session_id, COALESCE(l.linked_at, '') AS linked_at FROM thread_messages m
         LEFT JOIN thread_links l ON l.account_id = m.account_id AND l.channel_id = m.channel_id AND l.thread_ts = m.thread_ts AND l.task_id = m.task_id
         WHERE m.wake = 'pending' ORDER BY m.rowid`,
      )
      .all() as PendingRow[]
    const byTask = new Map<string, PendingAnswers & { writtenAt: string }>()
    for (const row of rows) {
      const held = byTask.get(row.task_id)
      const last = !held || row.linked_at >= held.writtenAt ? row : null
      byTask.set(row.task_id, {
        taskId: row.task_id,
        space: last ? row.space : (held?.space ?? row.space),
        sessionId: last ? row.session_id : (held?.sessionId ?? row.session_id),
        writtenAt: last ? row.linked_at : (held?.writtenAt ?? row.linked_at),
        ids: [...(held?.ids ?? []), row.id],
        accountIds: [...(held?.accountIds ?? []), row.account_id],
        firstAt: held?.firstAt ?? row.received_at,
        // An answer that joins is tried in its own time, whatever the ones before it waited for.
        attempts: row.attempts,
        retryAt: row.retry_at,
      })
    }
    return [...byTask.values()].map(({ writtenAt: _writtenAt, ...pending }) => pending)
  }

  async markWake(ids: string[], wake: AnswerWake): Promise<void> {
    this.each(ids, 'UPDATE thread_messages SET wake = ?, retry_at = NULL WHERE id = ?', [wake])
  }

  async retryLater(ids: string[], attempts: number, retryAt: string): Promise<void> {
    this.each(ids, 'UPDATE thread_messages SET attempts = ?, retry_at = ? WHERE id = ?', [attempts, retryAt])
  }

  async unread(taskId: string, leaveOut: readonly string[] = []): Promise<StoredAnswer[]> {
    return this.db.transaction(() => {
      const others = leaveOut.length === 0 ? '' : `AND account_id NOT IN (${leaveOut.map(() => '?').join(', ')})`
      const of = (routing: AnswerRouting, order: string, limit: number) =>
        this.db.prepare(`SELECT *, rowid AS position FROM thread_messages WHERE task_id = ? AND confirmed = 0 AND routing = ? ${others} ORDER BY rowid ${order} LIMIT ?`).all(taskId, routing, ...leaveOut, limit) as (MessageRow & { position: number })[]
      const rows = [...of('wake', 'ASC', READ_LIMIT), ...of('context', 'DESC', CONTEXT_LIMIT)].sort((x, y) => x.position - y.position)
      this.each(rows.map((row) => row.id), 'UPDATE thread_messages SET shown = 1 WHERE id = ?', [])
      return rows.map(toAnswer)
    })()
  }

  async confirm(taskId: string, ids: string[]): Promise<void> {
    this.each(ids, 'UPDATE thread_messages SET confirmed = 1 WHERE task_id = ? AND id = ?', [taskId])
  }

  async endTask(taskId: string, at: string): Promise<void> {
    this.db.prepare('UPDATE thread_links SET ended_at = ? WHERE task_id = ? AND ended_at IS NULL').run(at, taskId)
  }

  async end(accountId: string, thread: ThreadRef, at: string): Promise<void> {
    this.db.prepare('UPDATE thread_links SET ended_at = ? WHERE account_id = ? AND channel_id = ? AND thread_ts = ? AND ended_at IS NULL').run(at, accountId, thread.channelId, thread.threadTs)
  }

  async deleteBefore(at: string): Promise<number> {
    return this.db.transaction(() => {
      let messages = 0
      for (const row of this.db.prepare('SELECT * FROM thread_links WHERE ended_at < ? OR absent_at < ?').all(at, at) as LinkRow[]) {
        // Only what the link held: a chat's messages no task holds since are kept for their own time.
        messages += this.db.prepare("DELETE FROM thread_messages WHERE account_id = ? AND channel_id = ? AND thread_ts = ? AND task_id != ''")
          .run(row.account_id, row.channel_id, row.thread_ts).changes
        this.db.prepare('DELETE FROM thread_links WHERE account_id = ? AND channel_id = ? AND thread_ts = ?').run(row.account_id, row.channel_id, row.thread_ts)
      }
      return messages + this.db.prepare(
        `DELETE FROM thread_messages WHERE received_at < ? AND (confirmed = 1 OR routing = 'context' OR NOT EXISTS (
           SELECT 1 FROM thread_links l WHERE l.account_id = thread_messages.account_id AND l.channel_id = thread_messages.channel_id
             AND l.thread_ts = thread_messages.thread_ts AND l.task_id = thread_messages.task_id))`,
      ).run(at).changes
    })()
  }

  async markPresent(accounts: readonly { accountId: string; spaces: readonly string[] }[], at: string): Promise<void> {
    this.db.transaction(() => {
      for (const row of this.db.prepare('SELECT * FROM thread_links').all() as LinkRow[]) {
        const present = accounts.some((account) => account.accountId === row.account_id && account.spaces.includes(row.space))
        this.db.prepare('UPDATE thread_links SET absent_at = CASE WHEN ? THEN NULL ELSE COALESCE(absent_at, ?) END WHERE account_id = ? AND channel_id = ? AND thread_ts = ?')
          .run(present ? 1 : 0, at, row.account_id, row.channel_id, row.thread_ts)
      }
    })()
  }

  async waiting(link: ThreadLink): Promise<number> {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM thread_messages WHERE account_id = ? AND channel_id = ? AND thread_ts = ? AND task_id = ? AND routing = 'inbox'").get(link.accountId, link.channelId, link.threadTs, link.taskId) as { n: number }
    return row.n
  }

  private saveFiles(messageId: string, files: readonly NewFile[]): void {
    const statement = this.db.prepare('INSERT INTO thread_message_files (id, message_id, position, path, mime_type, bytes) VALUES (?, ?, ?, ?, ?, ?)')
    files.forEach((file, position) => statement.run(randomUUID(), messageId, position, file.path, file.mimeType, file.bytes))
  }

  private row(accountId: string, thread: ThreadRef): LinkRow | undefined {
    return this.db.prepare('SELECT * FROM thread_links WHERE account_id = ? AND channel_id = ? AND thread_ts = ?').get(accountId, thread.channelId, thread.threadTs) as LinkRow | undefined
  }

  private deleteMessages(accountId: string, thread: ThreadRef): number {
    return this.db.prepare('DELETE FROM thread_messages WHERE account_id = ? AND channel_id = ? AND thread_ts = ?').run(accountId, thread.channelId, thread.threadTs).changes
  }

  private each(ids: string[], sql: string, before: unknown[]): void {
    const statement = this.db.prepare(sql)
    this.db.transaction(() => {
      for (const id of ids) statement.run(...before, id)
    })()
  }
}

function toLink(row: LinkRow): ThreadLink {
  return { accountId: row.account_id, channelId: row.channel_id, threadTs: row.thread_ts, taskId: row.task_id, space: row.space, sessionId: row.session_id, lastSeenTs: row.last_seen_ts, url: row.url, linkedAt: row.linked_at, endedAt: row.ended_at }
}

function toFile(row: FileRow): StoredFile {
  return { id: row.id, path: row.path, mimeType: row.mime_type, bytes: row.bytes }
}

function toAnswer(row: MessageRow): StoredAnswer {
  return {
    id: row.id, ts: row.ts, sender: { kind: parseSenderKind(row.sender_kind), name: row.sender_name }, text: row.body, receivedAt: row.received_at, shown: row.shown === 1,
  }
}
