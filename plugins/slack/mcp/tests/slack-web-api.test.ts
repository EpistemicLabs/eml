import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { z } from 'zod'
import { SlackWebApi, refusalText } from '../src/slack-web-api'
import { FakeSlackWeb, SENTINEL } from './support/fake-slack-web'

// The Slack Web API client against a local fake. The token is a sentinel: it may appear in one
// header and nowhere else.

const fake = new FakeSlackWeb()
let waits: number[]
const api = (timeoutMs?: number) => new SlackWebApi(SENTINEL, fake.base, async (ms) => { waits.push(ms) }, timeoutMs)
const anything = z.looseObject({ ok: z.literal(true) })
const refused = (result: Awaited<ReturnType<SlackWebApi['call']>>) => {
  if (result.ok) throw new Error('expected a refusal')
  return refusalText(result)
}

beforeAll(() => fake.start())
afterAll(() => fake.stop())
beforeEach(() => { fake.reset(); fake.scopes = 'users:read,search:read'; waits = [] })

describe('a call', () => {
  it('posts a form with the token in the authorization header only', async () => {
    fake.on('users.info', { ok: true, user: { id: 'U1' } })
    const result = await api().call('users.info', { user: 'U1', include_locale: undefined }, anything)
    expect(result).toMatchObject({ ok: true })
    const [call] = fake.calls
    expect(call.authorization).toBe(`Bearer ${SENTINEL}`)
    expect(call.contentType).toMatch(/^application\/x-www-form-urlencoded/)
    expect(call.form).toEqual({ user: 'U1' })
    expect(call.url + call.rawBody).not.toContain(SENTINEL)
  })

  it('reads the token\'s scopes from the response header, and knows none when it is absent', async () => {
    fake.on('auth.test', { ok: true })
    const client = api()
    expect(client.scopes).toBeNull()
    await client.call('auth.test', {}, anything)
    expect(client.scopes).toEqual(['users:read', 'search:read'])
    fake.scopes = null
    const other = api()
    await other.call('auth.test', {}, anything)
    expect(other.scopes).toBeNull()
  })
})

describe('what Slack answers instead', () => {
  const answerWith = async (body: unknown, method: 'users.info' | 'chat.postMessage' = 'users.info') => {
    fake.on(method, { body })
    const result = await api().call(method, {}, anything)
    expect(result.ok).toBe(false)
    return result as Exclude<typeof result, { ok: true }>
  }

  it.each(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired'])('treats %s as a token that no longer works', async (error) => {
    const refusal = await answerWith({ ok: false, error })
    expect(refusal.reason).toBe('access_revoked')
    expect(refusalText(refusal)).toContain('Settings')
    expect(refusalText(refusal)).toContain('Slack')
    expect(fake.calls).toHaveLength(1)
  })

  it('names the missing scope from Slack\'s own answer', async () => {
    const refusal = await answerWith({ ok: false, error: 'missing_scope', needed: 'groups:history', provided: 'channels:history' })
    expect(refusal).toEqual({ ok: false, reason: 'missing_scope', scope: 'groups:history' })
    expect(refusalText(refusal)).toContain('groups:history')
  })

  it('tells the owner to join a channel first', async () => {
    const refusal = await answerWith({ ok: false, error: 'not_in_channel' })
    expect(refusal.reason).toBe('not_in_channel')
    expect(refusalText(refusal)).toMatch(/join/i)
  })

  it.each(['channel_not_found', 'thread_not_found', 'message_not_found', 'user_not_found', 'users_not_found', 'is_archived'])('treats %s as not found', async (error) => {
    expect((await answerWith({ ok: false, error })).reason).toBe('not_found')
  })

  it.each(['internal_error', 'fatal_error', 'service_unavailable', 'request_timeout'])('treats %s as unreachable', async (error) => {
    expect((await answerWith({ ok: false, error })).reason).toBe('unreachable')
  })

  it('treats the ratelimited error of the body as a rate limit', async () => {
    expect((await answerWith({ ok: false, error: 'ratelimited' })).reason).toBe('rate_limited')
  })

  it('passes on only Slack\'s error code for any other error, never the body', async () => {
    const refusal = await answerWith({ ok: false, error: 'no_permission', detail: `secret ${SENTINEL}`, warning: 'x' })
    expect(refusal).toEqual({ ok: false, reason: 'refused', error: 'no_permission' })
    expect(refusalText(refusal)).toBe('Slack refused: no_permission. Do not retry: this will not change.')
    expect(JSON.stringify(refusal)).not.toContain(SENTINEL)
    const odd = await answerWith({ ok: false, error: `Bad ${SENTINEL} <script>` })
    expect(odd).toEqual({ ok: false, reason: 'refused', error: 'unknown_error' })
  })

  it('answers bad_answer for text that is not JSON and for a shape the schema does not accept', async () => {
    fake.on('users.info', { body: `<html>${SENTINEL}</html>` })
    expect(await api().call('users.info', {}, anything)).toEqual({ ok: false, reason: 'bad_answer' })
    expect(refusalText({ ok: false, reason: 'bad_answer' })).toContain('Retrying once may help')
    fake.on('users.info', { ok: true, user: 'not an object' })
    expect(await api().call('users.info', {}, z.looseObject({ ok: z.literal(true), user: z.object({ id: z.string() }) }))).toEqual({ ok: false, reason: 'bad_answer' })
  })

  it('reads unknown fields tolerantly', async () => {
    fake.on('users.info', { ok: true, new_field: [1, 2], user: { id: 'U1', extra: SENTINEL } })
    const result = await api().call('users.info', {}, z.looseObject({ ok: z.literal(true), user: z.looseObject({ id: z.string() }) }))
    expect(result.ok).toBe(true)
  })

  it('answers unreachable for a server error and for a closed socket', async () => {
    fake.on('users.info', { status: 500, body: `down ${SENTINEL}` })
    expect(await api().call('users.info', {}, anything)).toEqual({ ok: false, reason: 'unreachable' })
    fake.on('users.info', { destroy: true })
    expect(await api().call('users.info', {}, anything)).toEqual({ ok: false, reason: 'unreachable' })
    fake.on('users.info', { delayMs: 300 })
    expect(await api(50).call('users.info', {}, anything)).toEqual({ ok: false, reason: 'unreachable' })
  })
})

describe('the rate limit', () => {
  const limited = (seconds: string) => ({ status: 429, headers: { 'retry-after': seconds }, body: { ok: false, error: 'ratelimited' } })

  it('waits as long as Slack says and tries again', async () => {
    fake.on('users.info', limited('2'), { ok: true })
    expect((await api().call('users.info', {}, anything)).ok).toBe(true)
    expect(waits).toEqual([2000])
    expect(fake.calls).toHaveLength(2)
  })

  it('gives up after two waits', async () => {
    fake.on('users.info', limited('1'))
    const result = await api().call('users.info', {}, anything)
    expect(result).toEqual({ ok: false, reason: 'rate_limited', seconds: 1 })
    expect(waits).toEqual([1000, 1000])
    expect(fake.calls).toHaveLength(3)
  })

  it.each(['', '   '])('counts a Retry-After of %j as absent: answers at once and does not retry', async (header) => {
    fake.on('users.info', { status: 429, headers: { 'retry-after': header }, body: { ok: false, error: 'ratelimited' } })
    expect(await api().call('users.info', {}, anything)).toEqual({ ok: false, reason: 'rate_limited', seconds: 30 })
    expect(waits).toEqual([])
    expect(fake.calls).toHaveLength(1)
  })

  it('knows no seconds for the ratelimited error of the body when the header is empty', async () => {
    fake.on('users.info', { headers: { 'retry-after': ' ' }, body: { ok: false, error: 'ratelimited' } })
    expect(await api().call('users.info', {}, anything)).toEqual({ ok: false, reason: 'rate_limited', seconds: null })
  })

  it('answers at once, with the seconds, when Slack asks for more than ten', async () => {
    fake.on('users.info', limited('120'))
    const result = await api().call('users.info', {}, anything)
    expect(result).toEqual({ ok: false, reason: 'rate_limited', seconds: 120 })
    expect(refused(result)).toContain('120')
    expect(waits).toEqual([])
    expect(fake.calls).toHaveLength(1)
  })
})

describe('posting a message', () => {
  it('is tried again after a rate limit, which means it was not posted', async () => {
    fake.on('chat.postMessage', { status: 429, headers: { 'retry-after': '1' }, body: { ok: false, error: 'ratelimited' } }, { ok: true })
    expect((await api().call('chat.postMessage', { channel: 'C1' }, anything)).ok).toBe(true)
    expect(fake.callsTo('chat.postMessage')).toHaveLength(2)
  })

  it.each([
    ['a server error', { status: 500, body: {} }],
    ['a closed socket', { destroy: true }],
    ['an error of Slack\'s side', { body: { ok: false, error: 'internal_error' } }],
  ])('is unclear, and sent once, after %s', async (_name, reply) => {
    fake.on('chat.postMessage', reply)
    const result = await api().call('chat.postMessage', { channel: 'C1' }, anything)
    expect(result).toEqual({ ok: false, reason: 'unclear' })
    expect(refused(result)).toMatch(/may have been posted/)
    expect(fake.callsTo('chat.postMessage')).toHaveLength(1)
  })

  it('is unclear after a timeout, and sent once', async () => {
    fake.on('chat.postMessage', { delayMs: 300 })
    expect(await api(50).call('chat.postMessage', { channel: 'C1' }, anything)).toEqual({ ok: false, reason: 'unclear' })
    expect(fake.callsTo('chat.postMessage')).toHaveLength(1)
  })

  it('is unclear when the answer cannot be read, since it may have gone out', async () => {
    fake.on('chat.postMessage', { body: 'not json' })
    expect(await api().call('chat.postMessage', {}, anything)).toEqual({ ok: false, reason: 'unclear' })
  })
})
