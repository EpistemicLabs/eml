import { randomUUID } from 'crypto'
import type Database from 'better-sqlite3'
import type { SenderKind, ThreadMessage, ThreadRef } from '@engramprotocol/channel-bridge-sdk'
import { laterTs } from '../../domain/thread'
import type { AnswerRouting, ThreadLink } from '../../domain/thread'
import type { AnswerWake, PendingAnswers, StoredAnswer, ThreadStore } from '../../ports/thread-store'

interface LinkRow { account_id: string; channel_id: string; thread_ts: string; task_id: string; space: string; session_id: string; last_seen_ts: string; url: string | null; linked_at: string; ended_at: string | null }
interface MessageRow { id: string; account_id: string; channel_id: string; thread_ts: string; ts: string; task_id: string; sender_kind: string; sender_name: string; body: string; routing: string; received_at: string; shown: number }
interface PendingRow { id: string; task_id: string; received_at: string; attempts: number; retry_at: string | null; space: string; session_id: string; linked_at: string }

export class SqliteThreadStore implements ThreadStore {
  constructor(private readonly db: Database.Database) {}

  async link(link: Omit<ThreadLink, 'endedAt'>): Promise<void> {
    this.db.transaction(() => {
      const held = this.row(link.accountId, link)
      this.db
        .prepare(
          `INSERT INTO thread_links (account_id, channel_id, thread_ts, task_id, space, session_id, last_seen_ts, url, linked_at, ended_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT (account_id, channel_id, thread_ts) DO UPDATE SET task_id = excluded.task_id, space = excluded.space,
             session_id = excluded.session_id, last_seen_ts = excluded.last_seen_ts, url = excluded.url, linked_at = excluded.linked_at, ended_at = NULL`,
        )
        .run(link.accountId, link.channelId, link.threadTs, link.taskId, link.space, link.sessionId, held && held.task_id === link.taskId ? held.last_seen_ts : link.lastSeenTs, link.url, link.linkedAt)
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
      this.deleteMessages(accountId, thread, taskId)
      return true
    })()
  }

  async saveAnswer(link: ThreadLink, message: ThreadMessage, routing: AnswerRouting, receivedAt: string): Promise<boolean> {
    return this.db.transaction(() => {
      const saved = this.db
        .prepare(
          `INSERT INTO thread_messages (id, account_id, channel_id, thread_ts, ts, task_id, sender_kind, sender_name, body, routing, received_at, wake, space, session_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (account_id, channel_id, ts) DO NOTHING`,
        )
        .run(randomUUID(), link.accountId, link.channelId, link.threadTs, message.ts, link.taskId, message.sender.kind, message.sender.name, message.text, routing, receivedAt, routing === 'wake' ? 'pending' : null, link.space, link.sessionId)
      const seen = this.row(link.accountId, link)?.last_seen_ts ?? link.lastSeenTs
      this.db.prepare('UPDATE thread_links SET last_seen_ts = ? WHERE account_id = ? AND channel_id = ? AND thread_ts = ?').run(laterTs(seen, message.ts), link.accountId, link.channelId, link.threadTs)
      return saved.changes > 0
    })()
  }

  async pending(): Promise<PendingAnswers[]> {
    const rows = this.db
      .prepare(
        `SELECT m.id, m.task_id, m.received_at, m.attempts, m.retry_at, m.space, COALESCE(l.session_id, m.session_id) AS session_id, COALESCE(l.linked_at, '') AS linked_at FROM thread_messages m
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
        firstAt: held?.firstAt ?? row.received_at,
        attempts: Math.max(held?.attempts ?? 0, row.attempts),
        retryAt: held?.retryAt ?? row.retry_at,
      })
    }
    return [...byTask.values()].map(({ writtenAt: _writtenAt, ...pending }) => pending)
  }

  async markWake(ids: string[], wake: AnswerWake): Promise<void> {
    this.each(ids, "UPDATE thread_messages SET wake = ?, retry_at = NULL, routing = CASE WHEN ? = 'dead' THEN 'inbox' ELSE routing END WHERE id = ?", [wake, wake])
  }

  async retryLater(ids: string[], attempts: number, retryAt: string): Promise<void> {
    this.each(ids, 'UPDATE thread_messages SET attempts = ?, retry_at = ? WHERE id = ?', [attempts, retryAt])
  }

  async unread(taskId: string): Promise<StoredAnswer[]> {
    return this.db.transaction(() => {
      const rows = this.db.prepare("SELECT * FROM thread_messages WHERE task_id = ? AND confirmed = 0 AND routing IN ('wake', 'context') ORDER BY rowid").all(taskId) as MessageRow[]
      this.db.prepare("UPDATE thread_messages SET shown = 1 WHERE task_id = ? AND confirmed = 0 AND routing IN ('wake', 'context')").run(taskId)
      return rows.map(toAnswer)
    })()
  }

  async confirm(taskId: string, ids: string[]): Promise<void> {
    this.each(ids, 'UPDATE thread_messages SET confirmed = 1 WHERE task_id = ? AND id = ?', [taskId])
  }

  async endTask(taskId: string, at: string): Promise<void> {
    this.db.prepare('UPDATE thread_links SET ended_at = ? WHERE task_id = ? AND ended_at IS NULL').run(at, taskId)
  }

  async deleteEndedBefore(at: string): Promise<number> {
    return this.db.transaction(() => {
      let messages = 0
      for (const row of this.db.prepare('SELECT * FROM thread_links WHERE ended_at < ?').all(at) as LinkRow[]) {
        messages += this.deleteMessages(row.account_id, toLink(row), row.task_id)
        this.db.prepare('DELETE FROM thread_links WHERE account_id = ? AND channel_id = ? AND thread_ts = ?').run(row.account_id, row.channel_id, row.thread_ts)
      }
      return messages
    })()
  }

  async inbox(accountIds: string[], limit: number): Promise<StoredAnswer[]> {
    if (accountIds.length === 0) return []
    const rows = this.db.prepare(`SELECT * FROM thread_messages WHERE account_id IN (${accountIds.map(() => '?').join(', ')}) AND routing = 'inbox' ORDER BY rowid DESC LIMIT ?`).all(...accountIds, limit) as MessageRow[]
    return rows.map(toAnswer)
  }

  private row(accountId: string, thread: ThreadRef): LinkRow | undefined {
    return this.db.prepare('SELECT * FROM thread_links WHERE account_id = ? AND channel_id = ? AND thread_ts = ?').get(accountId, thread.channelId, thread.threadTs) as LinkRow | undefined
  }

  private deleteMessages(accountId: string, thread: ThreadRef, taskId: string): number {
    return this.db.prepare('DELETE FROM thread_messages WHERE account_id = ? AND channel_id = ? AND thread_ts = ? AND task_id = ?').run(accountId, thread.channelId, thread.threadTs, taskId).changes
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

function toAnswer(row: MessageRow): StoredAnswer {
  return {
    id: row.id, accountId: row.account_id, thread: { channelId: row.channel_id, threadTs: row.thread_ts }, ts: row.ts, taskId: row.task_id,
    sender: { kind: row.sender_kind as SenderKind, name: row.sender_name }, text: row.body, routing: row.routing as AnswerRouting, receivedAt: row.received_at, shown: row.shown === 1,
  }
}
