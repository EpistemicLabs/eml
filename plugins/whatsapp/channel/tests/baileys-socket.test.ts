import { describe, it, expect } from 'vitest'
import { closeReasonOf, refreshedAdvSecret, withAdvSecret } from '../src/baileys-socket'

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
