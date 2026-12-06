import type { ChatAccount, ChatLookup, ChatSendOutcome, LinkStatus, ThreadListener, ThreadRead, ThreadRef } from '@engramprotocol/channel-bridge-sdk'

/**
 * A chat account that lives in memory: a chat of a number is `chat-<digits>`. Sends are recorded and answered with
 * the next message id; the same idempotency key twice is sent once. Numbers in `absent` are not on the channel.
 */
export class ScriptedChat implements ChatAccount {
  readonly channel = 'whatsapp'
  readonly keepsUnlinked = true
  readonly sent: { to: string; text: string; idempotencyKey: string }[] = []
  readonly absent = new Set<string>()
  listener: ThreadListener | null = null
  failWith: Extract<ChatSendOutcome, { kind: 'failed' }> | null = null
  private status: LinkStatus = { state: 'connected', phone: '+4917000000' }
  private readonly outcomes = new Map<string, ChatSendOutcome>()
  private next = 1

  constructor(readonly accountId: string, readonly spaces: readonly string[]) {}

  readonly link = {
    status: (): LinkStatus => this.status,
    start: async (method: 'qr' | 'code'): Promise<LinkStatus> => {
      this.status = method === 'qr' ? { state: 'linking', qr: 'qr-1' } : { state: 'linking', pairingCode: 'ABCD-EFGH' }
      return this.status
    },
    unlink: async (): Promise<void> => {
      this.status = { state: 'unlinked' }
    },
  }

  listen(listener: ThreadListener): { stop(): void } {
    this.listener = listener
    return { stop: () => { this.listener = null } }
  }

  async readThread(): Promise<ThreadRead> {
    return { kind: 'read', messages: [] }
  }

  chatOf(to: string): ThreadRef | null {
    if (/^chat-\d{6,15}$/.test(to)) return { channelId: to, threadTs: '' }
    const digits = to.replace(/[\s()./-]/g, '').replace(/^\+/, '')
    return /^\d{6,15}$/.test(digits) ? { channelId: `chat-${digits}`, threadTs: '' } : null
  }

  addressOf(thread: ThreadRef): string | null {
    const match = /^chat-(\d+)$/.exec(thread.channelId)
    return match ? `+${match[1]}` : null
  }

  async send(to: string, text: string, idempotencyKey: string): Promise<ChatSendOutcome> {
    const known = this.outcomes.get(idempotencyKey)
    if (known) return known
    if (this.failWith) return this.failWith
    const thread = this.chatOf(to)
    if (!thread) return { kind: 'failed', reason: 'invalid_recipient', retryable: false }
    if (this.absent.has(thread.channelId)) return { kind: 'failed', reason: 'not_on_channel', retryable: false }
    this.sent.push({ to, text, idempotencyKey })
    const outcome: ChatSendOutcome = { kind: 'sent', thread, ts: `1764480100.SENT${this.next++}`, address: this.addressOf(thread) ?? to }
    this.outcomes.set(idempotencyKey, outcome)
    return outcome
  }

  async lookup(number: string): Promise<ChatLookup> {
    const thread = this.chatOf(number)
    if (!thread || this.absent.has(thread.channelId)) return { kind: 'not_on_channel' }
    return { kind: 'found', thread, address: this.addressOf(thread) ?? number }
  }
}
