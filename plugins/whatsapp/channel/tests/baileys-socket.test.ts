import { describe, it, expect } from 'vitest'
import { memoryAccountState } from '@engramprotocol/channel-bridge-sdk/testing'
import { BaileysSocket, closeReasonOf, numberOf, refreshedAdvSecret, signalKeys, statusOf, toRaw, withAdvSecret } from '../src/baileys-socket'
import { loadWhatsAppAuth } from '../src/whatsapp-auth-state'

describe('the QR code', () => {
  it('always carries the current secret, in its fourth field', () => {
    expect(withAdvSecret('2@ref,noise,identity,old', 'new')).toBe('2@ref,noise,identity,new')
    expect(withAdvSecret('2@ref,noise,identity,old,extra', 'new')).toBe('2@ref,noise,identity,new,extra')
  })
})

describe('WhatsApp retiring the secret of a device that is being linked', () => {
  it('makes a new secret while the device is not linked', () => {
    const fresh = refreshedAdvSecret({ me: null, advSecretKey: 'old' }, () => Buffer.alloc(32, 7))
    expect(fresh).toBe(Buffer.alloc(32, 7).toString('base64'))
  })

  it('changes nothing of a linked device', () => {
    expect(refreshedAdvSecret({ me: { id: '4917000000:1@s.whatsapp.net' }, advSecretKey: 'old' }, () => Buffer.alloc(32, 7))).toBeNull()
  })
})

describe('why a connection closed', () => {
  it.each([
    [515, false, 'restart_required'], [515, true, 'restart_required'],
    [401, true, 'logged_out'], [440, true, 'replaced'], [428, true, 'lost'], [408, true, 'lost'], [undefined, true, 'lost'],
    [428, false, 'link_expired'], [401, false, 'link_expired'], [408, false, 'link_expired'],
  ] as const)('status %s, linked %s: %s', (status, linked, reason) => {
    expect(closeReasonOf(status, linked)).toBe(reason)
  })
})

/** A fake of the few things the socket uses of WhatsApp's library, and of the library's socket. */
function fakeLibrary() {
  const sockets: Array<{ config: { auth: { keys: { get(type: string, ids: string[]): Promise<Record<string, unknown>> } } }; handlers: Map<string, (value: unknown) => void>; ended: number }> = []
  const library = {
    default: (config: never) => {
      const handlers = new Map<string, (value: unknown) => void>()
      const socket = {
        config, handlers, ended: 0,
        ev: { on: (event: string, handler: (value: unknown) => void) => { handlers.set(event, handler) } },
        ws: { on: (event: string, handler: (value: unknown) => void) => { handlers.set(event, handler) } },
        user: { id: '4917000000:1@s.whatsapp.net', lid: '660:1@lid' },
        end: async () => { socket.ended += 1 },
      }
      sockets.push(socket)
      return socket
    },
    initAuthCreds: () => ({ advSecretKey: 'fresh', me: null }),
    fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
    Browsers: { ubuntu: (name: string) => ['Ubuntu', name, '22'] },
    downloadMediaMessage: async () => Buffer.from([1]),
    proto: { Message: { toObject: (value: unknown) => ({ plain: value }), fromObject: (value: unknown) => value, AppStateSyncKeyData: { fromObject: (value: unknown) => ({ converted: value }) } } },
  }
  return { library, sockets }
}

describe('the socket over WhatsApp\'s library', () => {
  it('reads the status of a close from the library\'s error, and nothing else', () => {
    expect(statusOf({ output: { statusCode: 401 } })).toBe(401)
    expect(statusOf(new Error('no output'))).toBeUndefined()
    expect(statusOf({ output: { statusCode: '401' } })).toBeUndefined()
    expect(statusOf(undefined)).toBeUndefined()
  })

  it('turns the library\'s long numbers into plain ones', () => {
    expect(numberOf({ toNumber: () => 1796558664 })).toBe(1796558664)
    expect(numberOf(7)).toBe(7)
    expect(numberOf('7')).toBeNull()
    expect(numberOf(null)).toBeNull()
  })

  it('maps a message to the fields the channel reads, its content as a plain object', () => {
    const { library } = fakeLibrary()
    const raw = toRaw({ key: { id: 'A1', remoteJid: 'r@lid', remoteJidAlt: 'p@s.whatsapp.net', fromMe: false, participant: undefined }, messageTimestamp: { toNumber: () => 5 }, pushName: 'Kim', message: { conversation: 'hi' } } as never, library as never)
    expect(raw).toEqual({ key: { id: 'A1', remoteJid: 'r@lid', remoteJidAlt: 'p@s.whatsapp.net', fromMe: false, participant: undefined }, messageTimestamp: 5, pushName: 'Kim', message: { plain: { conversation: 'hi' } } })
    expect(toRaw({ key: {}, message: null } as never, library as never).message).toBeNull()
  })

  it('gives app-state sync keys back in the library\'s own shape, other keys as stored', async () => {
    const { library } = fakeLibrary()
    const state = memoryAccountState()
    const auth = await loadWhatsAppAuth(state)
    await auth.keys.set({ 'app-state-sync-key': { k1: { keyData: 'x' } }, session: { s1: { data: 'y' } } })
    const keys = signalKeys(auth, library as never)
    expect(await keys.get('app-state-sync-key', ['k1'])).toEqual({ k1: { converted: { keyData: 'x' } } })
    expect(await keys.get('session', ['s1'])).toEqual({ s1: { data: 'y' } })
  })

  it('passes on nothing of a connection it closed, or of one a newer open replaced', async () => {
    const { library, sockets } = fakeLibrary()
    const socket = new BaileysSocket(async () => library as never)
    const states: string[] = []
    socket.onState((state) => states.push(state.kind === 'open' ? 'open' : state.reason))
    const auth = await loadWhatsAppAuth(memoryAccountState())
    await socket.open(auth)
    await socket.open(auth)
    expect(sockets[0]?.ended).toBe(1)
    sockets[0]?.handlers.get('connection.update')?.({ connection: 'open' })
    sockets[1]?.handlers.get('connection.update')?.({ connection: 'open' })
    expect(states).toEqual(['open'])
    socket.close()
    sockets[1]?.handlers.get('connection.update')?.({ connection: 'close', lastDisconnect: { error: { output: { statusCode: 515 } } } })
    expect(states).toEqual(['open'])
  })
})
