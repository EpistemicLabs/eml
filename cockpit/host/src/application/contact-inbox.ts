import { createHash } from 'node:crypto'
import { contactItems, contactRef, type ContactEntry, type InboxItem } from '../domain/inbox.js'
import type { NotificationInput } from '../notifications.js'

export interface ContactInboxDeps {
  /** The chats no task holds, as the bridge lists them; null while it does not run or cannot be reached. */
  unlinked(): Promise<ContactEntry[] | null>
  notify(input: NotificationInput): void
  /** The entries changed: the board shows them anew. */
  changed(): void
  log(line: string): void
}

const EVERY_MS = 30_000

/**
 * The new contacts of the Inbox: the bridge's chats that no task holds, read every 30 seconds. Each new message of
 * one is told once, as WhatsApp and a count only; what waited before the cockpit started is shown, not told. While the
 * bridge is off there are none, and nothing fails.
 */
export class ContactInbox {
  private entries: ContactEntry[] = []
  private readonly told = new Map<string, string>()
  private seeded = false

  constructor(private readonly deps: ContactInboxDeps) {}

  async poll(): Promise<void> {
    let read: ContactEntry[] | null
    try {
      read = await this.deps.unlinked()
    } catch {
      read = null
    }
    const next = read ?? []
    const before = JSON.stringify(this.entries)
    this.entries = next
    if (read !== null) {
      for (const entry of next) {
        const ref = contactRef(entry)
        if (this.told.get(ref) === entry.lastAt) continue
        this.told.set(ref, entry.lastAt)
        if (this.seeded) this.deps.notify(notice(entry))
      }
      for (const ref of [...this.told.keys()]) if (!next.some((entry) => contactRef(entry) === ref)) this.told.delete(ref)
      this.seeded = true
    }
    if (JSON.stringify(next) !== before) this.deps.changed()
  }

  items(spaces: string[]): InboxItem[] {
    return contactItems(this.entries, spaces)
  }

  entry(ref: string): ContactEntry | null {
    return this.entries.find((entry) => contactRef(entry) === ref) ?? null
  }

  /** Reads every 30 seconds; `alongside` runs in the same round (the device links). */
  start(alongside: () => Promise<void> = async () => undefined, everyMs: number = EVERY_MS): { stop(): void } {
    const round = () => { void this.poll().then(alongside).catch(() => this.deps.log('[contacts] the bridge\'s chats could not be read')) }
    round()
    const timer = setInterval(round, everyMs)
    timer.unref()
    return { stop: () => clearInterval(timer) }
  }
}

/** No number, name or text: a lock screen shows it. */
function notice(entry: ContactEntry): NotificationInput {
  return {
    kind: 'contact', title: 'WhatsApp', body: `${entry.count} new ${entry.count === 1 ? 'message' : 'messages'} from a number no task holds`,
    jobId: null, sessionId: null, spaceId: entry.spaces[0] ?? null, tag: `contact:${createHash('sha256').update(contactRef(entry)).digest('base64url').slice(0, 16)}`,
  }
}
