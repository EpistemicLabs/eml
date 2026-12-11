import { describe, expect, it } from 'vitest'
import { cockpitKindOf } from '../src/domain/message-origin.js'
import { promptOrigin, type SpawnRequest } from '../src/domain/spawn-request.js'

describe('who wrote a session\'s first prompt', () => {
  it.each<[Pick<SpawnRequest, 'promptBy' | 'fromSessionId' | 'origin'>, string]>([
    [{ promptBy: 'user', fromSessionId: null }, 'user'],
    [{ promptBy: 'slack', fromSessionId: null, origin: 'job' }, 'slack'],
    [{ fromSessionId: 's1' }, 'session'],
    [{ fromSessionId: 's1', origin: 'job' }, 'schedule'],
    [{ fromSessionId: 's1', origin: 'split' }, 'brief'],
    [{ fromSessionId: null, origin: 'runner' }, 'brief'],
    [{ fromSessionId: null }, 'brief'],
  ])('%j: %s', (request, origin) => {
    expect(promptOrigin(request)).toBe(origin)
  })

  it('a stored kind this version does not know is still not the user\'s', () => {
    expect([cockpitKindOf('slack'), cockpitKindOf('whatsapp'), cockpitKindOf('user'), cockpitKindOf(7)]).toEqual(['slack', 'whatsapp', 'notice', 'notice'])
  })
})
