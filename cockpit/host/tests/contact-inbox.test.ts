import { describe, it, expect } from 'vitest'
import { ContactInbox } from '../src/application/contact-inbox.js'
import type { ContactEntry } from '../src/domain/inbox.js'
import type { NotificationInput } from '../src/notifications.js'

const entry = (over: Partial<ContactEntry> = {}): ContactEntry => ({
  accountId: 'whatsapp-1', chatId: '491701234567@s.whatsapp.net', address: '+491701234567', count: 1, lastAt: '2026-12-06T10:00:00.000Z', lastTs: '1796558664.A1', spaces: ['atlas'], earlierTaskId: null, ...over,
})

function world() {
  let answer: ContactEntry[] | null = []
  const told: NotificationInput[] = []
  let changes = 0
  const inbox = new ContactInbox({ unlinked: async () => answer, notify: (input) => { told.push(input) }, changed: () => { changes += 1 }, log: () => {} })
  return { inbox, told, set: (next: ContactEntry[] | null) => { answer = next }, changes: () => changes }
}

describe('the new contacts in the Inbox', () => {
  it('tells of a new contact once, and again when a new message came', async () => {
    const { inbox, told, set } = world()
    await inbox.poll()
    set([entry()])
    await inbox.poll()
    await inbox.poll()
    expect(told).toEqual([{ kind: 'contact', title: 'WhatsApp', body: '1 new message from a number no task holds', jobId: null, sessionId: null, spaceId: 'atlas', tag: expect.stringMatching(/^contact:[A-Za-z0-9_-]{16}$/) }])
    set([entry({ count: 2, lastAt: '2026-12-06T10:05:00.000Z' })])
    await inbox.poll()
    expect(told.map((input) => input.body)).toEqual(['1 new message from a number no task holds', '2 new messages from a number no task holds'])
    expect(JSON.stringify(told)).not.toContain('491701234567')
    expect(told[1]?.tag).toBe(told[0]?.tag)
  })

  it('tells nothing of what waited before the cockpit started', async () => {
    const { inbox, told, set } = world()
    set([entry()])
    await inbox.poll()
    expect(told).toEqual([])
    expect(inbox.items(['atlas'])).toHaveLength(1)
  })

  it('shows its items in the spaces asked for, and the board hears when they change', async () => {
    const { inbox, set, changes } = world()
    await inbox.poll()
    set([entry({ spaces: ['atlas', 'borealis'] })])
    await inbox.poll()
    expect(inbox.items(['borealis']).map((item) => item.space)).toEqual(['borealis'])
    expect(inbox.entry('whatsapp-1:491701234567@s.whatsapp.net')).toMatchObject({ count: 1 })
    expect(changes()).toBe(1)
    await inbox.poll()
    expect(changes()).toBe(1)
  })

  it('shows nothing and fails nothing while the bridge is off', async () => {
    const { inbox, set, changes } = world()
    set([entry()])
    await inbox.poll()
    set(null)
    await inbox.poll()
    expect(inbox.items(['atlas'])).toEqual([])
    expect(changes()).toBe(2)
  })
})
