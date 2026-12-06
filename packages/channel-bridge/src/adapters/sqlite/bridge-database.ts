import Database from 'better-sqlite3'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  account_id TEXT NOT NULL,
  channel_message_id TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  sender TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  sender_verified INTEGER NOT NULL,
  automated INTEGER NOT NULL,
  received_at TEXT NOT NULL,
  subject TEXT,
  body TEXT NOT NULL,
  routing TEXT NOT NULL,
  job_id TEXT,
  read INTEGER NOT NULL DEFAULT 0,
  UNIQUE (channel, account_id, channel_message_id)
);
CREATE INDEX IF NOT EXISTS messages_thread ON messages (account_id, thread_key);
CREATE INDEX IF NOT EXISTS messages_job_sender ON messages (job_id, sender_key);

CREATE TABLE IF NOT EXISTS cursors (
  account_id TEXT PRIMARY KEY,
  cursor TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wake_entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  space TEXT NOT NULL,
  entry TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  at TEXT NOT NULL,
  dead INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS wake_entries_job ON wake_entries (job_id, dead, seq);
CREATE UNIQUE INDEX IF NOT EXISTS wake_entries_live ON wake_entries (job_id, entry_key) WHERE dead = 0;

CREATE TABLE IF NOT EXISTS wake_retries (
  job_id TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  retry_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  account_id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  thread_key TEXT,
  subject TEXT,
  body TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL,
  channel_message_id TEXT,
  failure TEXT,
  reply_to_message_id TEXT,
  UNIQUE (job_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS thread_links (
  account_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  thread_ts TEXT NOT NULL,
  task_id TEXT NOT NULL,
  space TEXT NOT NULL,
  session_id TEXT NOT NULL,
  last_seen_ts TEXT NOT NULL,
  url TEXT,
  linked_at TEXT NOT NULL,
  ended_at TEXT,
  absent_at TEXT,
  PRIMARY KEY (account_id, channel_id, thread_ts)
);
CREATE INDEX IF NOT EXISTS thread_links_task ON thread_links (task_id);

CREATE TABLE IF NOT EXISTS thread_messages (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  thread_ts TEXT NOT NULL,
  ts TEXT NOT NULL,
  task_id TEXT NOT NULL,
  sender_kind TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  body TEXT NOT NULL,
  routing TEXT NOT NULL,
  received_at TEXT NOT NULL,
  space TEXT NOT NULL,
  session_id TEXT NOT NULL,
  wake TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at TEXT,
  shown INTEGER NOT NULL DEFAULT 0,
  confirmed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (account_id, channel_id, ts)
);
CREATE INDEX IF NOT EXISTS thread_messages_task ON thread_messages (task_id, confirmed);
CREATE INDEX IF NOT EXISTS thread_messages_wake ON thread_messages (wake);

CREATE TABLE IF NOT EXISTS thread_message_files (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  bytes INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS thread_message_files_message ON thread_message_files (message_id);

CREATE TABLE IF NOT EXISTS chat_sends (
  account_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  outcome TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (account_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS account_state (
  account_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value BLOB NOT NULL,
  PRIMARY KEY (account_id, key)
);
`

/** Opens the bridge's own database; the bridge is its only reader and writer. */
export function openBridgeDatabase(path: string): Database.Database {
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.exec(SCHEMA)
  return db
}
