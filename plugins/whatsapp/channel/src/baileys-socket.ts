import { randomBytes } from 'crypto'
import type { AuthenticationCreds, SignalDataTypeMap, SignalKeyStore, SocketConfig, WAMessage, WASocket } from 'baileys' with { 'resolution-mode': 'import' }
import { isLinked } from './whatsapp-auth-state'
import type { WhatsAppAuth, WhatsAppCreds, WhatsAppKeys } from './whatsapp-auth-state'
import type { CloseReason, RawMessage, SocketState, WhatsAppSocket } from './whatsapp-socket'

/** What the channel uses of WhatsApp's library. */
export type Baileys = Pick<typeof import('baileys', { with: { 'resolution-mode': 'import' } }), 'default' | 'initAuthCreds' | 'fetchLatestBaileysVersion' | 'Browsers' | 'downloadMediaMessage' | 'proto'>
type Logger = NonNullable<SocketConfig['logger']>

/** WhatsApp's library is loaded the first time a connection opens: a bridge without a WhatsApp account never loads it. */
let library: Promise<Baileys> | null = null
const loadLibrary = (): Promise<Baileys> => (library ??= import('baileys'))

/** The library logs nothing: what it would log carries numbers and message details. */
const SILENT: Logger = { level: 'silent', child: () => SILENT, trace: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined }

const RESTART_REQUIRED = 515
const LOGGED_OUT = 401
const REPLACED = 440

/** The QR code with the device's current secret in its fourth field: WhatsApp may retire the one the library put there. */
export function withAdvSecret(qr: string, secret: string): string {
  const parts = qr.split(',')
  if (parts.length < 4) return qr
  parts[3] = secret
  return parts.join(',')
}

/**
 * WhatsApp retires the secret of a device that is being linked (`companion_reg_refresh`), and the library does not
 * follow: the QR code would keep the dead one. A new secret while not linked; null for a linked device.
 */
export function refreshedAdvSecret(creds: Pick<WhatsAppCreds, 'me'>, random: (size: number) => Buffer = randomBytes): string | null {
  return isLinked(creds) ? null : random(32).toString('base64')
}

/**
 * Why a connection closed, in the channel's terms. While not linked, every close but a restart ends the attempt: its
 * half-made keys are answered with a logout.
 */
export function closeReasonOf(status: number | undefined, linked: boolean): CloseReason {
  if (status === RESTART_REQUIRED) return 'restart_required'
  if (!linked) return 'link_expired'
  if (status === LOGGED_OUT) return 'logged_out'
  if (status === REPLACED) return 'replaced'
  return 'lost'
}

/**
 * The connection to WhatsApp through its library (Baileys), as a linked device. The only module that loads it. Each
 * `open` makes a new connection; the events of one that was closed are not passed on.
 */
export class BaileysSocket implements WhatsAppSocket {
  private socket: WASocket | null = null

  /** `load`: the library, WhatsApp's own unless a test hands a fake of it. */
  constructor(private readonly load: () => Promise<Baileys> = loadLibrary) {}

  private generation = 0
  private readonly states: ((state: SocketState) => void)[] = []
  private readonly qrs: ((qr: string) => void)[] = []
  private readonly messages: ((raw: RawMessage) => void)[] = []
  private readonly originals = new WeakMap<RawMessage, WAMessage>()

  async open(auth: WhatsAppAuth): Promise<void> {
    const baileys = await this.load()
    this.close()
    const generation = this.generation
    const live = () => generation === this.generation
    if (!auth.creds) await auth.saveCreds(baileys.initAuthCreds())
    // The creds are the ones this module saved: the library's own shape.
    const creds = auth.creds as AuthenticationCreds
    const { version } = await baileys.fetchLatestBaileysVersion().catch(() => ({ version: undefined }))
    const socket = baileys.default({
      auth: { creds, keys: signalKeys(auth, baileys) },
      logger: SILENT,
      browser: baileys.Browsers.ubuntu('Chrome'),
      syncFullHistory: false,
      markOnlineOnConnect: false,
      ...(version ? { version } : {}),
    })
    this.socket = socket
    let qr: string | null = null
    const save = () => { void auth.saveCreds(creds).catch(() => undefined) }
    socket.ev.on('creds.update', save)
    socket.ws.on('CB:notification,type:companion_reg_refresh', () => {
      const secret = refreshedAdvSecret(creds)
      if (!live() || secret === null) return
      creds.advSecretKey = secret
      save()
      if (qr) this.emitQr(withAdvSecret(qr, secret))
    })
    socket.ev.on('connection.update', (update) => {
      if (!live()) return
      if (update.qr) {
        qr = update.qr
        this.emitQr(withAdvSecret(update.qr, creds.advSecretKey))
      }
      if (update.connection === 'open') {
        qr = null
        const self = socket.user
        this.emit({ kind: 'open', self: { id: self?.id ?? '', ...(self?.lid ? { lid: self.lid } : {}) } })
      }
      if (update.connection === 'close') {
        this.socket = null
        this.generation += 1
        this.emit({ kind: 'closed', reason: closeReasonOf(statusOf(update.lastDisconnect?.error), isLinked(creds)) })
      }
    })
    socket.ev.on('messages.upsert', ({ messages }) => {
      if (!live()) return
      for (const message of messages) {
        const raw = toRaw(message, baileys)
        this.originals.set(raw, message)
        for (const listener of this.messages) listener(raw)
      }
    })
  }

  close(): void {
    this.generation += 1
    const socket = this.socket
    this.socket = null
    if (socket) void socket.end(undefined).catch(() => undefined)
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
    const sent = await this.connected().sendMessage(jid, { text })
    const id = sent?.key.id
    if (!id) throw new Error('WhatsApp gave the sent message no id')
    return { id, timestamp: numberOf(sent.messageTimestamp) ?? Math.floor(Date.now() / 1000) }
  }

  async exists(number: string): Promise<string | null> {
    const [found] = (await this.connected().onWhatsApp(number)) ?? []
    return found?.exists ? found.jid : null
  }

  async requestPairingCode(phoneNumber: string): Promise<string> {
    return this.connected().requestPairingCode(phoneNumber)
  }

  async downloadImage(raw: RawMessage): Promise<Uint8Array> {
    const original = this.originals.get(raw)
    if (!original) throw new Error('the message is not from this connection')
    const baileys = await this.load()
    return new Uint8Array(await baileys.downloadMediaMessage(original, 'buffer', {}))
  }

  async logout(): Promise<void> {
    await this.connected().logout()
  }

  private connected(): WASocket {
    if (!this.socket) throw new Error('not connected')
    return this.socket
  }

  private emit(state: SocketState): void {
    for (const listener of this.states) listener(state)
  }

  private emitQr(qr: string): void {
    for (const listener of this.qrs) listener(qr)
  }
}

/** The signal keys on the account state, one write per transaction of the library. */
export function signalKeys(auth: WhatsAppAuth, baileys: Pick<Baileys, 'proto'>): SignalKeyStore {
  return {
    get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
      const found = await auth.keys.get(type, ids)
      if (type === 'app-state-sync-key') {
        for (const [id, value] of Object.entries(found)) if (value && typeof value === 'object') found[id] = baileys.proto.Message.AppStateSyncKeyData.fromObject(value)
      }
      return found as { [id: string]: SignalDataTypeMap[T] }
    },
    set: async (data) => {
      const keys: WhatsAppKeys = {}
      for (const [type, values] of Object.entries(data)) if (values) keys[type] = values
      await auth.keys.set(keys)
    },
  }
}

/** The fields the channel reads, the content as a plain object with plain numbers. */
export function toRaw(message: WAMessage, baileys: Pick<Baileys, 'proto'>): RawMessage {
  const { key } = message
  return {
    key: { id: key.id, remoteJid: key.remoteJid, remoteJidAlt: key.remoteJidAlt, fromMe: key.fromMe, participant: key.participant },
    messageTimestamp: numberOf(message.messageTimestamp),
    pushName: message.pushName,
    message: message.message ? baileys.proto.Message.toObject(baileys.proto.Message.fromObject(message.message), { longs: Number }) : null,
  }
}

export function numberOf(value: unknown): number | null {
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && 'toNumber' in value && typeof value.toNumber === 'function') {
    const converted: unknown = value.toNumber()
    return typeof converted === 'number' ? converted : null
  }
  return null
}

/** The status code of a close: the library's error carries it as `output.statusCode`. */
export function statusOf(error: unknown): number | undefined {
  if (!error || typeof error !== 'object' || !('output' in error)) return undefined
  const output: unknown = error.output
  if (!output || typeof output !== 'object' || !('statusCode' in output)) return undefined
  return typeof output.statusCode === 'number' ? output.statusCode : undefined
}
