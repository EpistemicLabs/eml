import { describe, it, expect } from 'vitest'
import { addressOf, canonicalChat, chatOf, mapMessage, tsOf } from '../src/whatsapp-mapping'
import type { RawMessage } from '../src/whatsapp-socket'

const PN = '491701234567@s.whatsapp.net'
const LID = '93153579270199@lid'
const raw = (message: unknown, key: Partial<RawMessage['key']> = {}, over: Partial<RawMessage> = {}): RawMessage => ({
  key: { id: '3AAD7D30', remoteJid: PN, fromMe: false, ...key }, messageTimestamp: 1796558664, pushName: 'Kim', message, ...over,
})
const context = { linkedAtMs: null, pnOf: () => undefined }

describe('mapMessage', () => {
  it('hands over a text with its chat, id, sender and number', () => {
    expect(mapMessage(raw({ conversation: 'Is the offer still open?' }), context)).toEqual({
      message: { thread: { channelId: PN, threadTs: '' }, ts: '1796558664.3AAD7D30', sender: { kind: 'contact', name: 'Kim', address: '+491701234567' }, text: 'Is the offer still open?' },
      image: null, pair: null,
    })
    expect(mapMessage(raw({ extendedTextMessage: { text: 'with a link' } }), context)?.message.text).toBe('with a link')
  })

  it('maps a reply from a hidden id to the chat of the number, and remembers the pair', () => {
    const mapped = mapMessage(raw({ conversation: 'hi' }, { remoteJid: LID, remoteJidAlt: PN }), context)
    expect(mapped?.message.thread.channelId).toBe(PN)
    expect(mapped?.message.sender.address).toBe('+491701234567')
    expect(mapped?.pair).toEqual({ lid: LID, pn: PN })
    const later = mapMessage(raw({ conversation: 'again' }, { remoteJid: LID }), { ...context, pnOf: (lid: string) => (lid === LID ? PN : undefined) })
    expect(later?.message.thread.channelId).toBe(PN)
    const unknown = mapMessage(raw({ conversation: 'again' }, { remoteJid: LID }), context)
    expect(unknown?.message.thread.channelId).toBe(LID)
    expect(unknown?.message.sender.address).toBeUndefined()
  })

  it('marks the account\'s own message as self', () => {
    expect(mapMessage(raw({ conversation: 'from the phone' }, { fromMe: true }, { pushName: null }), context)?.message.sender).toEqual({ kind: 'self', name: 'you' })
  })

  it.each([['120363@g.us'], ['status@broadcast'], ['123@broadcast'], ['123@newsletter']])('never hands over a message of %s', (remoteJid) => {
    expect(mapMessage(raw({ conversation: 'x' }, { remoteJid, participant: PN }), context)).toBeNull()
  })

  it.each([
    [{ protocolMessage: { type: 0 } }], [{ reactionMessage: { text: '👍' } }], [{ senderKeyDistributionMessage: {} }], [{ messageContextInfo: {} }],
    [{ editedMessage: { message: {} } }], [{ pollUpdateMessage: {} }], [null],
  ])('never hands over a message that is no content: %j', (message) => {
    expect(mapMessage(raw(message), context)).toBeNull()
  })

  it.each([
    [{ audioMessage: { ptt: true } }, '[voice message]'],
    [{ audioMessage: { ptt: false } }, '[audio]'],
    [{ videoMessage: { caption: 'look' } }, '[video]\nlook'],
    [{ documentMessage: { fileName: 'offer.pdf' } }, '[document: offer.pdf]'],
    [{ stickerMessage: {} }, '[sticker]'],
    [{ locationMessage: {} }, '[location]'],
    [{ contactMessage: {} }, '[contact card]'],
    [{ ephemeralMessage: { message: { conversation: 'vanishing' } } }, 'vanishing'],
    [{ someFutureMessage: {} }, '[a kind of message not shown here]'],
  ])('maps %j to %j', (message, text) => {
    expect(mapMessage(raw(message), context)?.message.text).toBe(text)
  })

  it('takes an image with its caption as text, and its declared size', () => {
    expect(mapMessage(raw({ imageMessage: { caption: 'the damage', mimetype: 'image/jpeg', fileLength: 339000 } }), context)).toMatchObject({
      message: { text: 'the damage' }, image: { mimeType: 'image/jpeg', bytes: 339000 },
    })
  })

  it('ignores a message from before the link', () => {
    expect(mapMessage(raw({ conversation: 'old' }), { ...context, linkedAtMs: 1796558665_000 })).toBeNull()
    expect(mapMessage(raw({ conversation: 'new' }), { ...context, linkedAtMs: 1796558664_000 })).not.toBeNull()
  })
})

describe('chat ids', () => {
  it('pads the seconds so ids sort by time', () => {
    expect(tsOf(5, 'X')).toBe('0000000005.X')
  })

  it('names the chat of a number, and the number of a chat', () => {
    expect(chatOf('+49 170 1234567')).toEqual({ channelId: PN, threadTs: '' })
    expect(chatOf('491701234567')).toEqual({ channelId: PN, threadTs: '' })
    expect(chatOf(PN)).toEqual({ channelId: PN, threadTs: '' })
    expect(chatOf(LID)).toEqual({ channelId: LID, threadTs: '' })
    expect(chatOf('120363@g.us')).toBeNull()
    expect(chatOf('Kim')).toBeNull()
    expect(addressOf({ channelId: PN, threadTs: '' })).toBe('+491701234567')
    expect(addressOf({ channelId: LID, threadTs: '' })).toBeNull()
    expect(canonicalChat('491701234567:3@s.whatsapp.net', null, () => undefined)).toBe(PN)
  })
})
