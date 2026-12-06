import type { WhatsAppAuth } from '../../src/whatsapp-auth-state'
import type { CloseReason, RawMessage, SocketState, WhatsAppSelf, WhatsAppSocket } from '../../src/whatsapp-socket'

export const SELF: WhatsAppSelf = { id: '4917000000:1@s.whatsapp.net', lid: '66044601348213:1@lid' }

/** WhatsApp under the test's control: it opens when told, delivers what the test pushes and records what is sent. */
export class FakeWhatsAppSocket implements WhatsAppSocket {
  readonly opened: WhatsAppAuth[] = []
  readonly sent: { jid: string; text: string }[] = []
  readonly pairingFor: string[] = []
  /** Numbers (digits) on WhatsApp. */
  readonly onWhatsApp = new Set<string>(['491701234567'])
  /** Image bytes by message id; an id missing here fails to download. */
  readonly images = new Map<string, Uint8Array>()
  downloads = 0
  closes = 0
  logouts = 0
  sendFails = false
  existsFails = false
  private auth: WhatsAppAuth | null = null
  private next = 1
  private readonly states: ((state: SocketState) => void)[] = []
  private readonly qrs: ((qr: string) => void)[] = []
  private readonly messages: ((raw: RawMessage) => void)[] = []

  async open(auth: WhatsAppAuth): Promise<void> {
    this.auth = auth
    if (!auth.creds) await auth.saveCreds({ advSecretKey: 'fresh', me: null, registered: false })
    this.opened.push(auth)
  }

  close(): void {
    this.closes += 1
  }

  onState(listener: (state: SocketState) => void): void {
    this.states.push(listener)
  }

  onQr(listener: (qr: string) => void): void {
    this.qrs.push(listener)
  }

  onMessage(listener: (raw: RawMessage) => void): void {
    this.messages.push(listener)
  }

  async sendText(jid: string, text: string): Promise<{ id: string; timestamp: number }> {
    if (this.sendFails) throw new Error('connection lost')
    this.sent.push({ jid, text })
    return { id: `SENT${this.next++}`, timestamp: 1796558700 }
  }

  async exists(number: string): Promise<string | null> {
    if (this.existsFails) throw new Error('connection lost')
    return this.onWhatsApp.has(number) ? `${number}@s.whatsapp.net` : null
  }

  async requestPairingCode(phoneNumber: string): Promise<string> {
    this.pairingFor.push(phoneNumber)
    return 'ABCD1234'
  }

  async downloadImage(raw: RawMessage): Promise<Uint8Array> {
    this.downloads += 1
    const image = this.images.get(raw.key.id ?? '')
    if (!image) throw new Error('media gone')
    return image
  }

  async logout(): Promise<void> {
    this.logouts += 1
  }

  /** The phone scanned the code: the keys now name the device, and WhatsApp asks for a new connection. */
  async pair(self: WhatsAppSelf = SELF): Promise<void> {
    if (!this.auth?.creds) throw new Error('nothing to pair')
    await this.auth.saveCreds({ ...this.auth.creds, me: { id: self.id, ...(self.lid ? { lid: self.lid } : {}) } })
    this.close_('restart_required')
  }

  open_(self: WhatsAppSelf = SELF): void {
    for (const listener of this.states) listener({ kind: 'open', self })
  }

  close_(reason: CloseReason): void {
    for (const listener of this.states) listener({ kind: 'closed', reason })
  }

  qr(qr: string): void {
    for (const listener of this.qrs) listener(qr)
  }

  push(raw: RawMessage): void {
    for (const listener of this.messages) listener(raw)
  }
}
