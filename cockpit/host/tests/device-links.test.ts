import { describe, it, expect } from 'vitest'
import { DeviceLinks, type LinkView } from '../src/application/device-links.js'
import type { Connection } from '../src/domain/space-plugins.js'

function world(links: Array<{ accountId: string; link: LinkView | null }> | null, connections: Connection[]) {
  const set: string[] = []
  const deviceLinks = new DeviceLinks({
    bridge: { accounts: async () => links, linkStatus: async () => ({ kind: 'off' }), startLink: async () => ({ kind: 'off' }), unlinkAccount: async () => ({ kind: 'off' }) },
    connections: async () => connections,
    setSignInNeeded: async (id, needed) => { set.push(`${id} ${needed}`) },
    log: () => {},
  })
  return { deviceLinks, set }
}
const phone = (over: Partial<Connection> = {}): Connection => ({ id: 'whatsapp-1', plugin: 'whatsapp', label: 'Shop', values: {}, ...over })

describe('the links of device-link sign-ins', () => {
  it('mark a sign-in whose link the phone ended, once, and clear it once linked again', async () => {
    const ended = world([{ accountId: 'whatsapp-1', link: { state: 'logged_out' } }], [phone()])
    await ended.deviceLinks.poll()
    expect(ended.set).toEqual(['whatsapp-1 true'])
    expect(ended.deviceLinks.known('whatsapp-1')).toEqual({ state: 'logged_out' })
    const still = world([{ accountId: 'whatsapp-1', link: { state: 'logged_out' } }], [phone({ signInNeeded: true })])
    await still.deviceLinks.poll()
    expect(still.set).toEqual([])
    const linking = world([{ accountId: 'whatsapp-1', link: { state: 'linking' } }], [phone({ signInNeeded: true })])
    await linking.deviceLinks.poll()
    expect(linking.set).toEqual([])
    const back = world([{ accountId: 'whatsapp-1', link: { state: 'connected', phone: '+4917000000' } }], [phone({ signInNeeded: true })])
    await back.deviceLinks.poll()
    expect(back.set).toEqual(['whatsapp-1 false'])
  })

  it('find a sign-in by the account id it keeps, and change nothing while the bridge is off', async () => {
    const kept = world([{ accountId: 'old-id', link: { state: 'logged_out' } }], [phone({ accountId: 'old-id' })])
    await kept.deviceLinks.poll()
    expect(kept.set).toEqual(['whatsapp-1 true'])
    const off = world(null, [phone()])
    await off.deviceLinks.poll()
    expect(off.set).toEqual([])
    expect(off.deviceLinks.known('whatsapp-1')).toBeNull()
  })
})
