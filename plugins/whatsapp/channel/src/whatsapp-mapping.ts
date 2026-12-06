import { z } from 'zod'
import type { ThreadMessage, ThreadRef } from '@engramprotocol/channel-bridge-sdk'
import type { RawMessage } from './whatsapp-socket'

const PHONE = '@s.whatsapp.net'
const HIDDEN = '@lid'

const text = z.string().nullish()
/** One level of content; a wrapper (vanishing, view once) holds another. */
const contentSchema = z.looseObject({
  conversation: text,
  extendedTextMessage: z.looseObject({ text }).nullish(),
  imageMessage: z.looseObject({ caption: text, mimetype: text, fileLength: z.number().nullish() }).nullish(),
  videoMessage: z.looseObject({ caption: text }).nullish(),
  audioMessage: z.looseObject({ ptt: z.boolean().nullish() }).nullish(),
  documentMessage: z.looseObject({ fileName: text, caption: text }).nullish(),
  stickerMessage: z.unknown().optional(),
  locationMessage: z.unknown().optional(),
  liveLocationMessage: z.unknown().optional(),
  contactMessage: z.unknown().optional(),
  contactsArrayMessage: z.unknown().optional(),
  ephemeralMessage: z.looseObject({ message: z.unknown().optional() }).nullish(),
  viewOnceMessage: z.looseObject({ message: z.unknown().optional() }).nullish(),
  viewOnceMessageV2: z.looseObject({ message: z.unknown().optional() }).nullish(),
  documentWithCaptionMessage: z.looseObject({ message: z.unknown().optional() }).nullish(),
})

/** Parts of a message that are no content of their own: notices, receipts, reactions, edits, the context of another. */
const NO_CONTENT: ReadonlySet<string> = new Set([
  'messageContextInfo', 'protocolMessage', 'reactionMessage', 'senderKeyDistributionMessage', 'editedMessage', 'pollUpdateMessage',
  'keepInChatMessage', 'pinInChatMessage', 'encReactionMessage', 'deviceSentMessage', 'callLogMesssage', 'botInvokeMessage',
])

export interface MappingContext {
  /** When the account was first linked (ms); a message from before is not handed over. */
  linkedAtMs: number | null
  /** The number's chat a hidden id stands for, when known. */
  pnOf(lid: string): string | undefined
}

/** An image of a message, for the account to fetch: its declared size, null when WhatsApp gave none. */
export interface MappedImage {
  mimeType: string
  bytes: number | null
}

export interface Mapped {
  message: ThreadMessage
  image: MappedImage | null
  /** A hidden id and the number it stands for, learnt from this message. */
  pair: { lid: string; pn: string } | null
}

/**
 * A message of a chat with one person, in the bridge's shape; null for a group, a broadcast, a notice, a message that
 * is no content, or one from before the link. The chat is named by the person's number whenever it is known, so a
 * send to a number and a reply from its hidden id are one chat.
 */
export function mapMessage(raw: RawMessage, context: MappingContext): Mapped | null {
  const remote = raw.key.remoteJid
  const id = raw.key.id
  const seconds = raw.messageTimestamp
  if (!remote || !id || typeof seconds !== 'number' || !isPersonalChat(remote)) return null
  if (context.linkedAtMs !== null && seconds * 1000 < context.linkedAtMs) return null
  const content = contentOf(raw.message)
  if (!content) return null
  const alt = raw.key.remoteJidAlt ?? null
  const channelId = canonicalChat(remote, alt, context.pnOf)
  const address = addressOf({ channelId, threadTs: '' })
  const sender: ThreadMessage['sender'] = raw.key.fromMe === true
    ? { kind: 'self', name: 'you' }
    : { kind: 'contact', name: raw.pushName ?? '', ...(address ? { address } : {}) }
  const lid = bare(remote)
  const pair = lid.endsWith(HIDDEN) && alt && bare(alt).endsWith(PHONE) ? { lid, pn: bare(alt) } : null
  return { message: { thread: { channelId, threadTs: '' }, ts: tsOf(seconds, id), sender, text: content.text }, image: content.image, pair }
}

/** The chat id: the number's chat when known, else the chat as WhatsApp named it, without a device. */
export function canonicalChat(remote: string, alt: string | null, pnOf: (lid: string) => string | undefined): string {
  const chat = bare(remote)
  if (!chat.endsWith(HIDDEN)) return chat
  if (alt && bare(alt).endsWith(PHONE)) return bare(alt)
  return pnOf(chat) ?? chat
}

/** The hidden id a message came from when it names no number: the account may know the number from before. */
export function hiddenIdOf(raw: RawMessage): string | null {
  const remote = raw.key.remoteJid
  if (!remote || !bare(remote).endsWith(HIDDEN)) return null
  return raw.key.remoteJidAlt && bare(raw.key.remoteJidAlt).endsWith(PHONE) ? null : bare(remote)
}

/** A message id that sorts by time: seconds with ten digits, then WhatsApp's own id. */
export function tsOf(seconds: number, id: string): string {
  return `${String(Math.floor(seconds)).padStart(10, '0')}.${id}`
}

/** The chat of a number (E.164 or digits) or a chat id; null for anything else, a group too. */
export function chatOf(to: string): ThreadRef | null {
  const trimmed = to.trim()
  if (/^\d{6,15}@(s\.whatsapp\.net|lid)$/.test(trimmed)) return { channelId: trimmed, threadTs: '' }
  const digits = trimmed.replace(/[\s()./-]/g, '').replace(/^\+/, '')
  return /^\d{6,15}$/.test(digits) ? { channelId: `${digits}${PHONE}`, threadTs: '' } : null
}

/** The number (E.164) of a chat named by its number; null for a hidden id. */
export function addressOf(thread: ThreadRef): string | null {
  const match = /^(\d{6,15})@s\.whatsapp\.net$/.exec(thread.channelId)
  return match ? `+${match[1]}` : null
}

/** The number (E.164) of the linked account, from its own id. */
export function phoneOf(selfId: string): string | null {
  return addressOf({ channelId: bare(selfId), threadTs: '' })
}

function isPersonalChat(jid: string): boolean {
  return jid.endsWith(PHONE) || jid.endsWith(HIDDEN)
}

/** A jid without its device: `4917…:3@s.whatsapp.net` is `4917…@s.whatsapp.net`. */
function bare(jid: string): string {
  return jid.replace(/:\d+@/, '@')
}

/** The text and image of a message's content; null when it carries none. */
function contentOf(message: unknown, depth = 0): { text: string; image: MappedImage | null } | null {
  const parsed = contentSchema.safeParse(message)
  if (!parsed.success || depth > 2) return null
  const c = parsed.data
  const inner = c.ephemeralMessage?.message ?? c.viewOnceMessage?.message ?? c.viewOnceMessageV2?.message ?? c.documentWithCaptionMessage?.message
  if (inner !== undefined && inner !== null) return contentOf(inner, depth + 1)
  if (c.conversation) return { text: c.conversation, image: null }
  if (c.extendedTextMessage) return { text: c.extendedTextMessage.text ?? '', image: null }
  if (c.imageMessage) return { text: c.imageMessage.caption ?? '', image: { mimeType: c.imageMessage.mimetype ?? 'image/jpeg', bytes: c.imageMessage.fileLength ?? null } }
  if (c.audioMessage) return { text: c.audioMessage.ptt ? '[voice message]' : '[audio]', image: null }
  if (c.videoMessage) return { text: withCaption('[video]', c.videoMessage.caption), image: null }
  if (c.documentMessage) return { text: withCaption(`[document${c.documentMessage.fileName ? `: ${c.documentMessage.fileName}` : ''}]`, c.documentMessage.caption), image: null }
  if (c.stickerMessage) return { text: '[sticker]', image: null }
  if (c.locationMessage || c.liveLocationMessage) return { text: '[location]', image: null }
  if (c.contactMessage || c.contactsArrayMessage) return { text: '[contact card]', image: null }
  const parts = Object.entries(c).filter(([key, value]) => value !== null && value !== undefined && !NO_CONTENT.has(key))
  return parts.length > 0 ? { text: '[a kind of message not shown here]', image: null } : null
}

function withCaption(placeholder: string, caption: string | null | undefined): string {
  return caption ? `${placeholder}\n${caption}` : placeholder
}
