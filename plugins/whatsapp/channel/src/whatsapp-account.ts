import type {
  AccountState, ChatAccount, ChatLookup, ChatSendOutcome, LinkMethod, LinkStatus, ThreadListener, ThreadMessage, ThreadRead, ThreadRef,
} from '@engramprotocol/channel-bridge-sdk'
import { isLinked, loadWhatsAppAuth } from './whatsapp-auth-state'
import type { WhatsAppAuth } from './whatsapp-auth-state'
import { addressOf, canonicalChat, chatOf, hiddenIdOf, mapMessage, phoneOf, tsOf } from './whatsapp-mapping'
import type { Mapped } from './whatsapp-mapping'
import type { CloseReason, RawMessage, SocketState, WhatsAppSocket } from './whatsapp-socket'

const FIRST_RECONNECT_MS = 1_000
const MAX_RECONNECT_MS = 60_000
/** A larger image is not fetched: its declared size says so. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
/** When the device was first linked (ms): what came before is no message for the bridge. */
const LINKED_AT = 'linked-at'
const numberOf = (lid: string) => `pn-of:${lid}`

export interface WhatsAppAccountOptions {
  accountId: string
  spaces: readonly string[]
  state: AccountState
  socket: WhatsAppSocket
  reconnectMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

/** A promise with its resolve, for a gate that opens later. */
interface Gate {
  promise: Promise<void>
  open(): void
}

function gate(): Gate {
  let open = () => undefined as void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

/**
 * A WhatsApp number as a linked device of the user's phone. It connects only while linked, hands over every message
 * of a chat with one person (none of a group), and reconnects after a wait that doubles. A link attempt that expires
 * is thrown away with its keys, a logout from the phone deletes them, and a connection taken over by another program
 * stops it. Messages go one after the other, once the bridge settled the connection.
 */
export class WhatsAppAccount implements ChatAccount {
  readonly channel = 'whatsapp'
  readonly keepsUnlinked = true
  readonly accountId: string
  readonly spaces: readonly string[]
  readonly link: ChatAccount['link']
  private readonly socket: WhatsAppSocket
  private readonly state: AccountState
  private readonly first: number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private status: LinkStatus = { state: 'unlinked' }
  private auth: Promise<WhatsAppAuth> | null = null
  private listener: ThreadListener | null = null
  private method: LinkMethod | null = null
  private qrSeen: Gate = gate()
  private ready: Gate = gate()
  private settled = false
  private wait: number
  private stopped = false
  private linkedAtMs: number | null = null
  private inbox: Promise<void> = Promise.resolve()

  constructor(options: WhatsAppAccountOptions) {
    this.accountId = options.accountId
    this.spaces = options.spaces
    this.socket = options.socket
    this.state = options.state
    this.first = options.reconnectMs ?? FIRST_RECONNECT_MS
    this.wait = this.first
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.now = options.now ?? Date.now
    this.socket.onState((state) => { void this.changed(state) })
    this.socket.onQr((qr) => this.showQr(qr))
    this.socket.onMessage((raw) => this.queue(raw))
    this.link = {
      status: () => ({ ...this.status }),
      start: (method, phoneNumber) => this.startLink(method, phoneNumber),
      unlink: () => this.unlink(),
    }
  }

  listen(listener: ThreadListener): { stop(): void } {
    this.listener = listener
    this.stopped = false
    // A connection opened by a link before anyone listened is settled now.
    if (this.status.state === 'connected' && !this.settled) void this.settle(listener)
    void this.keys().then(async (auth) => {
      if (this.stopped || !isLinked(auth.creds) || this.status.state !== 'unlinked') return
      this.status = { state: 'connecting' }
      await this.socket.open(auth)
    })
    return {
      stop: () => {
        this.stopped = true
        this.listener = null
        this.socket.close()
      },
    }
  }

  /** WhatsApp brings what was missed by itself once a connection opens. */
  async readThread(): Promise<ThreadRead> {
    return { kind: 'read', messages: [] }
  }

  chatOf(to: string): ThreadRef | null {
    return chatOf(to)
  }

  addressOf(thread: ThreadRef): string | null {
    return addressOf(thread)
  }

  async send(to: string, text: string): Promise<ChatSendOutcome> {
    return this.sendOnce(to, text)
  }

  async lookup(number: string): Promise<ChatLookup> {
    if (this.status.state !== 'connected') return { kind: 'unavailable', reason: 'unreachable', retryable: true }
    const thread = chatOf(number)
    const address = thread ? addressOf(thread) : null
    if (!address) return { kind: 'not_on_channel' }
    try {
      const jid = await this.socket.exists(address.slice(1))
      return jid ? { kind: 'found', thread: { channelId: canonicalChat(jid, null, () => undefined), threadTs: '' }, address } : { kind: 'not_on_channel' }
    } catch {
      return { kind: 'unavailable', reason: 'unreachable', retryable: true }
    }
  }

  private async sendOnce(to: string, text: string): Promise<ChatSendOutcome> {
    if (this.status.state === 'logged_out') return { kind: 'failed', reason: 'logged_out', retryable: false }
    const thread = chatOf(to)
    if (!thread) return { kind: 'failed', reason: 'invalid_recipient', retryable: false }
    if (this.status.state !== 'connected') return { kind: 'failed', reason: 'not_connected', retryable: true }
    const address = addressOf(thread)
    let jid: string | null
    try {
      jid = address ? await this.socket.exists(address.slice(1)) : thread.channelId
    } catch {
      return { kind: 'failed', reason: 'unreachable', retryable: true }
    }
    if (!jid) return { kind: 'failed', reason: 'not_on_channel', retryable: false }
    let sent: { id: string; timestamp: number }
    try {
      sent = await this.socket.sendText(jid, text)
    } catch {
      // WhatsApp may have taken the text before the error: sent again, it could arrive twice.
      return { kind: 'failed', reason: 'outcome_unknown', retryable: false }
    }
    const chat = { channelId: canonicalChat(jid, null, () => undefined), threadTs: '' }
    return { kind: 'sent', thread: chat, ts: tsOf(sent.timestamp, sent.id), address: addressOf(chat) ?? address ?? '' }
  }

  private async startLink(method: LinkMethod, phoneNumber?: string): Promise<LinkStatus> {
    const auth = await this.keys()
    if (isLinked(auth.creds) && (this.status.state === 'connected' || this.status.state === 'connecting')) return this.link.status()
    const digits = phoneNumber ? (addressOf(chatOf(phoneNumber) ?? { channelId: '', threadTs: '' }) ?? '').slice(1) : ''
    if (method === 'code' && !digits) throw new Error('a pairing code needs the phone number')
    if (this.status.state === 'linking') this.socket.close()
    // Every attempt starts from fresh keys: those of an attempt before are worthless.
    await auth.clear()
    this.method = method
    this.qrSeen = gate()
    this.status = { state: 'linking' }
    await this.socket.open(auth)
    if (method === 'qr') return this.link.status()
    await this.qrSeen.promise
    if (this.status.state !== 'linking') return this.link.status()
    try {
      this.status = { state: 'linking', pairingCode: await this.socket.requestPairingCode(digits) }
    } catch {
      // WhatsApp refused the number: the attempt ends, and a new one may use the QR code.
      this.socket.close()
      await auth.clear()
      this.method = null
      this.status = { state: 'unlinked' }
    }
    return this.link.status()
  }

  private async unlink(): Promise<void> {
    const auth = await this.keys()
    const wasConnected = this.status.state === 'connected'
    this.status = { state: 'unlinked' }
    this.method = null
    if (wasConnected) await this.socket.logout().catch(() => undefined)
    this.socket.close()
    await auth.clear()
  }

  private showQr(qr: string): void {
    if (this.status.state !== 'linking') return
    this.qrSeen.open()
    if (this.method === 'qr') this.status = { state: 'linking', qr }
  }

  private async changed(state: SocketState): Promise<void> {
    if (state.kind === 'open') return this.opened(state.self.id)
    this.closeGate()
    await this.closed(state.reason)
  }

  private async opened(selfId: string): Promise<void> {
    const phone = phoneOf(selfId)
    this.status = { state: 'connected', ...(phone ? { phone } : {}) }
    this.method = null
    this.wait = this.first
    const stored = (await this.state.get([LINKED_AT]))[LINKED_AT]
    this.linkedAtMs = stored ? Number(new TextDecoder().decode(stored)) : this.now()
    if (!stored) await this.state.set({ [LINKED_AT]: new TextEncoder().encode(String(this.linkedAtMs)) })
    if (this.listener) await this.settle(this.listener)
  }

  private async settle(listener: ThreadListener): Promise<void> {
    try {
      await listener.onConnected()
      this.settled = true
      this.ready.open()
    } catch {
      // A connection that cannot be settled counts as failed: the next one waits longer.
      this.socket.close()
      await this.closed('lost')
    }
  }

  private async closed(reason: CloseReason): Promise<void> {
    // A pairing code waits for the first QR code; an attempt that ended has none to wait for.
    this.qrSeen.open()
    const linked = isLinked((await this.keys()).creds)
    if (this.status.state === 'unlinked' && this.method === null) return
    if (reason === 'restart_required') {
      // Stopped, nothing connects again: neither WhatsApp's request for a new connection nor a lost one (below).
      if (this.stopped) return
      this.status = linked ? { state: 'connecting' } : this.status
      await this.socket.open(await this.keys())
      return
    }
    if (reason === 'replaced') {
      this.status = { state: 'replaced' }
      return
    }
    if (reason === 'logged_out' || reason === 'link_expired' || !linked) {
      await (await this.keys()).clear()
      this.method = null
      this.status = { state: reason === 'logged_out' && linked ? 'logged_out' : 'unlinked' }
      return
    }
    if (this.stopped) return
    this.status = { state: 'connecting' }
    const wait = this.wait
    this.wait = Math.min(this.wait * 2, MAX_RECONNECT_MS)
    await this.sleep(wait)
    if (this.stopped || this.status.state !== 'connecting') return
    await this.socket.open(await this.keys())
  }

  private closeGate(): void {
    if (!this.settled) return
    this.settled = false
    this.ready = gate()
  }

  /** Messages wait until the bridge settled the connection, and go one after the other. */
  private queue(raw: RawMessage): void {
    this.inbox = this.inbox.then(async () => {
      await this.ready.promise
      const listener = this.listener
      if (!listener) return
      const message = await this.toMessage(raw)
      if (message) await this.handOver(listener, message)
    })
  }

  /**
   * WhatsApp has acknowledged a message already and brings it no second time: one that could not be stored is tried
   * again, with a doubling wait, before the next, until it is stored or the account stops.
   */
  private async handOver(listener: ThreadListener, message: ThreadMessage): Promise<void> {
    let wait = this.first
    for (;;) {
      try {
        await listener.onMessage(message)
        return
      } catch {
        if (this.stopped) return
        await this.sleep(wait)
        wait = Math.min(wait * 2, MAX_RECONNECT_MS)
        if (this.stopped) return
      }
    }
  }

  private async toMessage(raw: RawMessage): Promise<ThreadMessage | null> {
    const lid = hiddenIdOf(raw)
    const known = lid ? (await this.state.get([numberOf(lid)]))[numberOf(lid)] : undefined
    const pn = known ? new TextDecoder().decode(known) : undefined
    const mapped = mapMessage(raw, { linkedAtMs: this.linkedAtMs, pnOf: () => pn })
    if (!mapped) return null
    if (mapped.pair && mapped.pair.pn !== pn) await this.state.set({ [numberOf(mapped.pair.lid)]: new TextEncoder().encode(mapped.pair.pn) })
    return mapped.image ? this.withImage(raw, mapped) : mapped.message
  }

  private async withImage(raw: RawMessage, mapped: Mapped): Promise<ThreadMessage> {
    const { message, image } = mapped
    const caption = (placeholder: string) => (message.text ? `${placeholder}\n${message.text}` : placeholder)
    if (!image || (image.bytes ?? 0) > MAX_IMAGE_BYTES) return { ...message, text: caption('[image, too large to pass on]') }
    try {
      const data = await this.socket.downloadImage(raw)
      if (data.byteLength > MAX_IMAGE_BYTES) return { ...message, text: caption('[image, too large to pass on]') }
      return { ...message, files: [{ kind: 'image', mimeType: image.mimeType, data }] }
    } catch {
      return { ...message, text: caption('[image, could not be loaded]') }
    }
  }

  private keys(): Promise<WhatsAppAuth> {
    this.auth ??= loadWhatsAppAuth(this.state)
    return this.auth
  }
}
