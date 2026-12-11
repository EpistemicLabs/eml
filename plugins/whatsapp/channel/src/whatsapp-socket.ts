import type { WhatsAppAuth } from './whatsapp-auth-state'

/**
 * A message as WhatsApp delivered it, in the few fields the channel reads. `message` is the content as it came, read
 * through a schema by the mapping; the numbers in it are plain numbers.
 */
export interface RawMessage {
  key: {
    id?: string | null
    /** The chat: a number (`…@s.whatsapp.net`), a hidden id (`…@lid`), a group or a broadcast. */
    remoteJid?: string | null
    /** The chat's number when `remoteJid` is a hidden id. */
    remoteJidAlt?: string | null
    fromMe?: boolean | null
    participant?: string | null
  }
  /** Seconds since 1970. */
  messageTimestamp?: number | null
  /** The name the sender gave themselves. */
  pushName?: string | null
  message?: unknown
}

/** Who the linked account is: its number with a device (`…:1@s.whatsapp.net`) and its hidden id. */
export interface WhatsAppSelf {
  id: string
  lid?: string
}

/**
 * Why a connection closed.
 * restart_required  WhatsApp asks for a new connection with the same keys (after a link): reconnect at once
 * logged_out        the phone ended the link: the keys are worthless
 * replaced          another program connected with the same keys
 * link_expired      a link attempt was not completed in time: its half-made keys are worthless
 * lost              anything else: reconnect after a wait
 */
export type CloseReason = 'restart_required' | 'logged_out' | 'replaced' | 'link_expired' | 'lost'

export type SocketState = { kind: 'open'; self: WhatsAppSelf } | { kind: 'closed'; reason: CloseReason }

/**
 * A connection to WhatsApp as a linked device, in the channel's terms. `open` connects with the keys in `auth` (fresh
 * ones when it has none), and the listeners hear what happens until `close`. One connection at a time.
 */
export interface WhatsAppSocket {
  open(auth: WhatsAppAuth): Promise<void>
  close(): void
  onState(listener: (state: SocketState) => void): void
  /** A QR code to link with, already carrying the current secret; a new one replaces the one before. */
  onQr(listener: (qr: string) => void): void
  /** A live message, one that came while no connection was open, and the echo of an own send alike. */
  onMessage(listener: (raw: RawMessage) => void): void
  sendText(jid: string, text: string): Promise<{ id: string; timestamp: number }>
  /** The chat of the number when it is on WhatsApp, else null. */
  exists(number: string): Promise<string | null>
  /** A code to enter on the phone instead of scanning the QR code. */
  requestPairingCode(phoneNumber: string): Promise<string>
  downloadImage(raw: RawMessage): Promise<Uint8Array>
  /** Ends the link on WhatsApp's side too. */
  logout(): Promise<void>
}
