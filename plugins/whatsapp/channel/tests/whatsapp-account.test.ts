import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { ThreadListener, ThreadMessage } from '@engramprotocol/channel-bridge-sdk'
import { memoryAccountState } from '@engramprotocol/channel-bridge-sdk/testing'
import { WhatsAppAccount } from '../src/whatsapp-account'
import { whatsappChannel } from '../src/index'
import { loadWhatsAppAuth } from '../src/whatsapp-auth-state'
import type { RawMessage } from '../src/whatsapp-socket'
import { FakeWhatsAppSocket, SELF } from './support/fake-whatsapp-socket'

const PN = '491701234567@s.whatsapp.net'
const LID = '93153579270199@lid'
const raw = (id: string, message: unknown, key: Partial<RawMessage['key']> = {}): RawMessage => ({
  key: { id, remoteJid: PN, fromMe: false, ...key }, messageTimestamp: 1796558664, pushName: 'Kim', message,
})

let socket: FakeWhatsAppSocket
let state: ReturnType<typeof memoryAccountState>
let received: ThreadMessage[]
let waits: number[]
let stops: (() => void)[]
let connected: number

const account = () => new WhatsAppAccount({ accountId: 'wa-1', spaces: ['atlas'], state, socket, sleep: async (ms) => { waits.push(ms); await new Promise((resolve) => setTimeout(resolve, 0)) }, now: () => Date.parse('2026-12-06T12:00:00.000Z') })
const listener = (over: Partial<ThreadListener> = {}): ThreadListener => ({
  onConnected: async () => { connected += 1 },
  wants: async () => { throw new Error('a chat account asks nobody whether a chat is wanted') },
  onMessage: async (message) => { received.push(message) },
  ...over,
})
function listen(made = account(), over: Partial<ThreadListener> = {}): WhatsAppAccount {
  const handle = made.listen(listener(over))
  stops.push(() => handle.stop())
  return made
}
/** Keys of a device linked before. */
async function linked(): Promise<void> {
  await (await loadWhatsAppAuth(state)).saveCreds({ advSecretKey: 'secret', registered: false, me: { id: SELF.id, lid: SELF.lid } })
}
async function linkedAndOpen(): Promise<WhatsAppAccount> {
  await linked()
  const made = listen()
  await vi.waitFor(() => expect(socket.opened).toHaveLength(1))
  socket.open_()
  await vi.waitFor(() => expect(made.link.status().state).toBe('connected'))
  return made
}

beforeEach(() => {
  socket = new FakeWhatsAppSocket()
  state = memoryAccountState()
  received = []
  waits = []
  stops = []
  connected = 0
})
afterEach(() => {
  for (const stop of stops) stop()
})

describe('the adapter', () => {
  it('makes a chat account that keeps unlinked chats, connecting nothing before it listens', () => {
    const config = whatsappChannel.configSchema.parse({ type: 'whatsapp', accountId: 'wa-1', spaces: [] })
    const made = whatsappChannel.createThreads(config, { accountId: 'wa-1', spaces: [], state })
    expect(made).toMatchObject({ channel: 'whatsapp', accountId: 'wa-1', spaces: [], keepsUnlinked: true })
    expect(whatsappChannel.configSchema.safeParse({ type: 'slack' }).success).toBe(false)
  })
})

describe('linking', () => {
  it('stays unlinked while it has no keys, and opens nothing', async () => {
    const made = listen()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(socket.opened).toEqual([])
    expect(made.link.status()).toEqual({ state: 'unlinked' })
  })

  it('shows each QR code, then connects once the phone scanned one', async () => {
    const made = listen()
    expect(await made.link.start('qr')).toEqual({ state: 'linking' })
    socket.qr('2@ref,noise,identity,secret')
    expect(made.link.status()).toEqual({ state: 'linking', qr: '2@ref,noise,identity,secret' })
    socket.qr('2@ref2,noise,identity,secret')
    expect(made.link.status().qr).toBe('2@ref2,noise,identity,secret')
    await socket.pair()
    // WhatsApp asks for a new connection with the same keys: at once, no wait.
    await vi.waitFor(() => expect(socket.opened).toHaveLength(2))
    expect(waits).toEqual([])
    socket.open_()
    await vi.waitFor(() => expect(made.link.status()).toEqual({ state: 'connected', phone: '+4917000000' }))
    await vi.waitFor(() => expect(connected).toBe(1))
  })

  it('gives a pairing code for the number once WhatsApp is ready for one', async () => {
    const made = listen()
    const started = made.link.start('code', '+49 1700 0000')
    await vi.waitFor(() => expect(socket.opened).toHaveLength(1))
    socket.qr('2@ref,noise,identity,secret')
    expect(await started).toEqual({ state: 'linking', pairingCode: 'ABCD1234' })
    expect(socket.pairingFor).toEqual(['4917000000'])
    expect(made.link.status()).toEqual({ state: 'linking', pairingCode: 'ABCD1234' })
  })

  it('throws an expired attempt away with its keys and does not reconnect; the next one starts fresh', async () => {
    const made = listen()
    await made.link.start('qr')
    const first = socket.opened[0]
    await first?.saveCreds({ ...first.creds, advSecretKey: 'used' })
    socket.close_('link_expired')
    await vi.waitFor(() => expect(made.link.status()).toEqual({ state: 'unlinked' }))
    expect((await loadWhatsAppAuth(state)).creds).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(socket.opened).toHaveLength(1)
    await made.link.start('qr')
    expect(socket.opened).toHaveLength(2)
    expect(socket.opened[1]?.creds).toMatchObject({ advSecretKey: 'fresh' })
  })

  it('does nothing when asked to link a linked account', async () => {
    const made = await linkedAndOpen()
    expect(await made.link.start('qr')).toEqual({ state: 'connected', phone: '+4917000000' })
    expect(socket.opened).toHaveLength(1)
  })

  it('unlinks: logs out on WhatsApp, deletes the keys, connects no more', async () => {
    const made = await linkedAndOpen()
    await made.link.unlink()
    expect(socket.logouts).toBe(1)
    expect(made.link.status()).toEqual({ state: 'unlinked' })
    expect((await loadWhatsAppAuth(state)).creds).toBeNull()
    socket.close_('lost')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(socket.opened).toHaveLength(1)
  })
})

describe('the connection', () => {
  it('connects from stored keys without a new link', async () => {
    const made = await linkedAndOpen()
    expect(made.link.status()).toEqual({ state: 'connected', phone: '+4917000000' })
    expect(connected).toBe(1)
  })

  it('reconnects with a doubling wait, and from the start once one opened', async () => {
    const made = await linkedAndOpen()
    for (let n = 2; n <= 4; n++) {
      socket.close_('lost')
      await vi.waitFor(() => expect(socket.opened).toHaveLength(n))
      expect(made.link.status().state).toBe('connecting')
    }
    expect(waits).toEqual([1000, 2000, 4000])
    socket.open_()
    socket.close_('lost')
    await vi.waitFor(() => expect(socket.opened).toHaveLength(5))
    expect(waits).toEqual([1000, 2000, 4000, 1000])
  })

  it('logged out from the phone: deletes the keys, stops and says so', async () => {
    const made = await linkedAndOpen()
    socket.close_('logged_out')
    await vi.waitFor(() => expect(made.link.status()).toEqual({ state: 'logged_out' }))
    expect((await loadWhatsAppAuth(state)).creds).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(socket.opened).toHaveLength(1)
    expect(await made.send('+491701234567', 'hi')).toEqual({ kind: 'failed', reason: 'logged_out', retryable: false })
  })

  it('replaced by another program: stops, keeps the keys', async () => {
    const made = await linkedAndOpen()
    socket.close_('replaced')
    await vi.waitFor(() => expect(made.link.status()).toEqual({ state: 'replaced' }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(socket.opened).toHaveLength(1)
    expect((await loadWhatsAppAuth(state)).creds).not.toBeNull()
  })

  it('connects no more once stopped, also when WhatsApp asks for a new connection', async () => {
    await linked()
    const made = account()
    const handle = made.listen(listener())
    await vi.waitFor(() => expect(socket.opened).toHaveLength(1))
    socket.open_()
    await vi.waitFor(() => expect(made.link.status().state).toBe('connected'))
    handle.stop()
    socket.close_('restart_required')
    socket.close_('lost')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(socket.opened).toHaveLength(1)
  })

  it('counts a connection that cannot be caught up as failed', async () => {
    await linked()
    listen(account(), { onConnected: async () => { throw new Error('store down') } })
    await vi.waitFor(() => expect(socket.opened).toHaveLength(1))
    socket.open_()
    await vi.waitFor(() => expect(socket.opened).toHaveLength(2))
    expect(socket.closes).toBeGreaterThan(0)
    expect(waits).toEqual([1000])
  })
})

describe('messages', () => {
  it('hands over a text after the connection settled, never asking whether it is wanted', async () => {
    await linked()
    listen()
    await vi.waitFor(() => expect(socket.opened).toHaveLength(1))
    socket.push(raw('A1', { conversation: 'came while away' }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(received).toEqual([])
    socket.open_()
    await vi.waitFor(() => expect(received).toHaveLength(1))
    expect(received[0]).toEqual({ thread: { channelId: PN, threadTs: '' }, ts: '1796558664.A1', sender: { kind: 'contact', name: 'Kim', address: '+491701234567' }, text: 'came while away' })
  })

  it('never hands over a group, a broadcast or a notice', async () => {
    await linkedAndOpen()
    socket.push(raw('G1', { conversation: 'group' }, { remoteJid: '120363@g.us', participant: PN }))
    socket.push(raw('S1', { conversation: 'status' }, { remoteJid: 'status@broadcast' }))
    socket.push(raw('P1', { protocolMessage: { type: 3 } }, { remoteJid: SELF.lid, fromMe: true }))
    socket.push(raw('T1', { conversation: 'last' }))
    await vi.waitFor(() => expect(received.map((m) => m.text)).toEqual(['last']))
  })

  it('hands over the echo of an own send as the account\'s own', async () => {
    await linkedAndOpen()
    socket.push(raw('E1', { extendedTextMessage: { text: 'sent by the bridge' } }, { fromMe: true }))
    await vi.waitFor(() => expect(received).toHaveLength(1))
    expect(received[0]?.sender).toEqual({ kind: 'self', name: 'you' })
  })

  it('puts a reply from a hidden id in the chat of the number it was sent to, also after a restart', async () => {
    const made = await linkedAndOpen()
    const sent = await made.send('+491701234567', 'Hello')
    socket.push(raw('R1', { conversation: 'reply' }, { remoteJid: LID, remoteJidAlt: PN }))
    await vi.waitFor(() => expect(received).toHaveLength(1))
    expect(sent).toMatchObject({ kind: 'sent', thread: { channelId: PN, threadTs: '' } })
    expect(received[0]?.thread.channelId).toBe(PN)
    stops.shift()?.()
    socket = new FakeWhatsAppSocket()
    const again = listen()
    await vi.waitFor(() => expect(socket.opened).toHaveLength(1))
    socket.open_()
    await vi.waitFor(() => expect(again.link.status().state).toBe('connected'))
    socket.push(raw('R2', { conversation: 'no number given' }, { remoteJid: LID }))
    await vi.waitFor(() => expect(received).toHaveLength(2))
    expect(received[1]?.thread.channelId).toBe(PN)
  })

  it('ignores a message from before the link', async () => {
    const made = listen()
    await made.link.start('qr')
    await socket.pair()
    await vi.waitFor(() => expect(socket.opened).toHaveLength(2))
    socket.open_()
    socket.push({ ...raw('OLD', { conversation: 'history' }), messageTimestamp: Date.parse('2026-12-06T11:00:00.000Z') / 1000 })
    socket.push({ ...raw('NEW', { conversation: 'live' }), messageTimestamp: Date.parse('2026-12-06T12:00:05.000Z') / 1000 })
    await vi.waitFor(() => expect(received.map((m) => m.text)).toEqual(['live']))
  })

  it('maps voice and other media to placeholders, a caption to text', async () => {
    await linkedAndOpen()
    socket.push(raw('V1', { audioMessage: { ptt: true, seconds: 4 } }))
    socket.push(raw('D1', { documentMessage: { fileName: 'offer.pdf', caption: 'see' } }))
    await vi.waitFor(() => expect(received.map((m) => m.text)).toEqual(['[voice message]', '[document: offer.pdf]\nsee']))
  })

  it('passes an image under the cap on as a file, a larger one without fetching it, a lost one as a placeholder', async () => {
    await linkedAndOpen()
    socket.images.set('I1', new Uint8Array([1, 2, 3]))
    socket.push(raw('I1', { imageMessage: { caption: 'the damage', mimetype: 'image/jpeg', fileLength: 3 } }))
    socket.push(raw('I2', { imageMessage: { mimetype: 'image/jpeg', fileLength: 10 * 1024 * 1024 + 1 } }))
    socket.push(raw('I3', { imageMessage: { caption: 'gone', mimetype: 'image/png', fileLength: 100 } }))
    await vi.waitFor(() => expect(received).toHaveLength(3))
    expect(received[0]).toMatchObject({ text: 'the damage', files: [{ kind: 'image', mimeType: 'image/jpeg', data: new Uint8Array([1, 2, 3]) }] })
    expect(received[1]).toMatchObject({ text: '[image, too large to pass on]' })
    expect(received[1]?.files).toBeUndefined()
    expect(received[2]).toMatchObject({ text: '[image, could not be loaded]\ngone' })
    expect(socket.downloads).toBe(2)
  })

  it('keeps a message that could not be stored and tries it again, before the next, with a doubling wait', async () => {
    await linked()
    let failures = 2
    listen(account(), { onMessage: async (message) => { if (message.text === 'one' && failures-- > 0) throw new Error('db busy'); received.push(message) } })
    await vi.waitFor(() => expect(socket.opened).toHaveLength(1))
    socket.open_()
    socket.push(raw('A1', { conversation: 'one' }))
    socket.push(raw('A2', { conversation: 'two' }))
    await vi.waitFor(() => expect(received.map((m) => m.text)).toEqual(['one', 'two']))
    expect(waits).toEqual([1000, 2000])
  })

  it('stops trying a message once it is stopped', async () => {
    await linked()
    const made = account()
    const handle = made.listen(listener({ onMessage: async () => { throw new Error('db down') } }))
    await vi.waitFor(() => expect(socket.opened).toHaveLength(1))
    socket.open_()
    socket.push(raw('A1', { conversation: 'one' }))
    await vi.waitFor(() => expect(waits.length).toBeGreaterThan(0))
    handle.stop()
    const tried = waits.length
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(waits.length).toBeLessThanOrEqual(tried + 1)
  })

  it('reads no thread back: WhatsApp brings what was missed by itself', async () => {
    expect(await account().readThread({ channelId: PN, threadTs: '' }, '0')).toEqual({ kind: 'read', messages: [] })
  })
})

describe('sending', () => {
  it('sends to the chat of the number, each time it is asked: the bridge keeps the key', async () => {
    const made = await linkedAndOpen()
    const first = await made.send('+491701234567', 'Hello')
    expect(first).toEqual({ kind: 'sent', thread: { channelId: PN, threadTs: '' }, ts: '1796558700.SENT1', address: '+491701234567' })
    await made.send('+491701234567', 'Hello')
    expect(socket.sent).toEqual([{ jid: PN, text: 'Hello' }, { jid: PN, text: 'Hello' }])
  })

  it('says why it cannot send', async () => {
    const made = account()
    expect(await made.send('+491701234567', 'x')).toEqual({ kind: 'failed', reason: 'not_connected', retryable: true })
    const open = await linkedAndOpen()
    expect(await open.send('+4930999999', 'x')).toEqual({ kind: 'failed', reason: 'not_on_channel', retryable: false })
    expect(await open.send('Kim', 'x')).toEqual({ kind: 'failed', reason: 'invalid_recipient', retryable: false })
    socket.sendFails = true
    // WhatsApp may have taken it before the error: it is not sent again on its own.
    expect(await open.send('+491701234567', 'x')).toEqual({ kind: 'failed', reason: 'outcome_unknown', retryable: false })
    socket.sendFails = false
    socket.existsFails = true
    expect(await open.send('+491701234567', 'x')).toEqual({ kind: 'failed', reason: 'unreachable', retryable: true })
    socket.existsFails = false
    expect(await open.send('+491701234567', 'x')).toMatchObject({ kind: 'sent' })
  })

  it('looks a number up', async () => {
    const made = await linkedAndOpen()
    expect(await made.lookup('+491701234567')).toEqual({ kind: 'found', thread: { channelId: PN, threadTs: '' }, address: '+491701234567' })
    expect(await made.lookup('+4930999999')).toEqual({ kind: 'not_on_channel' })
    expect(await account().lookup('+491701234567')).toEqual({ kind: 'unavailable', reason: 'unreachable', retryable: true })
  })

  it('names chats and numbers', () => {
    const made = account()
    expect(made.chatOf('+491701234567')).toEqual({ channelId: PN, threadTs: '' })
    expect(made.addressOf({ channelId: PN, threadTs: '' })).toBe('+491701234567')
  })
})
