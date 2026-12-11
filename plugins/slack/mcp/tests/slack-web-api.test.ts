import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { z } from 'zod'
import { DownloadLate, DownloadStalled, DownloadTooLarge, SlackWebApi, isSlackAddress, refusalText } from '../src/slack-web-api'
import { FakeSlackWeb, SENTINEL } from './support/fake-slack-web'

// The Slack Web API client against a local fake. The token is a sentinel: it may appear in one
// header and nowhere else.

const fake = new FakeSlackWeb()
let waits: number[]
const api = (timeoutMs?: number, uploadTimeoutMs?: number, downloadIdleMs?: number) => new SlackWebApi(SENTINEL, fake.base, async (ms) => { waits.push(ms) }, timeoutMs, uploadTimeoutMs, downloadIdleMs)
const anything = z.looseObject({ ok: z.literal(true) })
const refused = (result: Awaited<ReturnType<SlackWebApi['call']>>) => {
  if (result.ok) throw new Error('expected a refusal')
  return refusalText(result)
}

/** Another host than the API's: no Slack host, so it must never see a request or the token. */
const foreign = new FakeSlackWeb()

beforeAll(async () => { await fake.start(); await foreign.start() })
afterAll(async () => { await fake.stop(); await foreign.stop() })
beforeEach(() => { fake.reset(); foreign.reset(); fake.scopes = 'users:read,search:read'; waits = [] })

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

describe('completing an upload', () => {
  const complete = (client = api()) => client.call('files.completeUploadExternal', { files: JSON.stringify([{ id: 'F1', title: 'a.txt' }]), channel_id: 'C1' }, anything)

  it('is tried again after a rate limit, which means it was not posted', async () => {
    fake.on('files.completeUploadExternal', { status: 429, headers: { 'retry-after': '1' }, body: { ok: false, error: 'ratelimited' } }, { ok: true })
    expect((await complete()).ok).toBe(true)
    expect(fake.callsTo('files.completeUploadExternal')).toHaveLength(2)
    expect(waits).toEqual([1000])
  })

  it.each([
    ['a bad gateway', { status: 502, body: 'bad gateway' }],
    ['a closed socket', { destroy: true }],
    ['an answer that is not JSON', { body: 'not json' }],
    ['an internal error of Slack', { body: { ok: false, error: 'internal_error' } }],
    ['a fatal error of Slack', { body: { ok: false, error: 'fatal_error' } }],
    ['an unavailable Slack', { body: { ok: false, error: 'service_unavailable' } }],
  ])('is unclear, and sent once, after %s', async (_name, reply) => {
    fake.on('files.completeUploadExternal', reply)
    expect(await complete()).toEqual({ ok: false, reason: 'unclear' })
    expect(fake.callsTo('files.completeUploadExternal')).toHaveLength(1)
  })

  it('is unclear after a timeout, and sent once', async () => {
    fake.on('files.completeUploadExternal', { delayMs: 300 })
    expect(await complete(api(50))).toEqual({ ok: false, reason: 'unclear' })
    expect(fake.callsTo('files.completeUploadExternal')).toHaveLength(1)
  })

  it('sends the form with the token in the authorization header only', async () => {
    fake.on('files.completeUploadExternal', { ok: true })
    await complete()
    const [call] = fake.calls
    expect(call.authorization).toBe(`Bearer ${SENTINEL}`)
    expect(call.form).toEqual({ files: '[{"id":"F1","title":"a.txt"}]', channel_id: 'C1' })
  })
})

describe('asking for an upload address', () => {
  it('is unreachable, not unclear, after a bad gateway: nothing can have been posted', async () => {
    fake.on('files.getUploadURLExternal', { status: 502, body: 'bad gateway' })
    expect(await api().call('files.getUploadURLExternal', { filename: 'a.txt', length: 4 }, anything)).toEqual({ ok: false, reason: 'unreachable' })
    expect(fake.callsTo('files.getUploadURLExternal')).toHaveLength(1)
  })
})

describe('uploading bytes', () => {
  const bytes = Buffer.from([0, 255, 1, 254, 10, 13, 0x80])

  it('posts exactly the bytes as octet-stream, with no token', async () => {
    const result = await api().upload(fake.uploadUrl('F1'), bytes)
    expect(result).toEqual({ ok: true })
    expect(fake.calls).toHaveLength(1)
    const [call] = fake.calls
    expect(call.method).toBe('upload')
    expect(call.bytes).toEqual(bytes)
    expect(call.contentType).toBe('application/octet-stream')
    expect(call.authorization).toBeUndefined()
    expect(call.url + call.contentType + call.rawBody).not.toContain(SENTINEL)
  })

  it.each([
    ['another host', 'https://files.example.com/upload/v1/x'],
    ['plain http on a Slack host', 'http://files.slack.com/upload/v1/x'],
    ['a host that only ends like Slack', 'https://evilslack.com/upload/v1/x'],
    ['a Slack name inside another host', 'https://files.slack.com.example.com/upload/v1/x'],
    ['a Slack name as a user name', 'https://files.slack.com@example.com/upload/v1/x'],
    ['the bare Slack host', 'https://slack.com/upload/v1/x'],
    ['an address that is none', 'not a url'],
  ])('refuses %s without any request', async (_name, url) => {
    expect(await api().upload(url, bytes)).toEqual({ ok: false, reason: 'bad_answer' })
    expect(fake.calls).toHaveLength(0)
  })

  it('names which addresses it would send to: https Slack hosts, and the address of the API it talks to', () => {
    const base = 'http://127.0.0.1:1234/api'
    expect(isSlackAddress('https://files.slack.com/upload/v1/x', base)).toBe(true)
    expect(isSlackAddress('https://a.b.slack.com/upload/v1/x?y=1', base)).toBe(true)
    expect(isSlackAddress('http://127.0.0.1:1234/upload/F1', base)).toBe(true)
    expect(isSlackAddress('http://127.0.0.1:4321/upload/F1', base)).toBe(false)
    expect(isSlackAddress('https://files.slack.com.example.com/x', base)).toBe(false)
  })

  it.each([
    ['a server error', { status: 500, body: `down ${SENTINEL}` }],
    ['a refusal', { status: 403, body: 'no' }],
    ['a closed socket', { destroy: true }],
    ['a redirect', { status: 302, headers: { location: 'https://example.com/elsewhere' }, body: '' }],
  ])('is unreachable after %s, and sent once', async (_name, reply) => {
    fake.on('upload', reply)
    expect(await api().upload(fake.uploadUrl('F1'), bytes)).toEqual({ ok: false, reason: 'unreachable' })
    expect(fake.callsTo('upload')).toHaveLength(1)
  })

  it('is unreachable after a timeout, and the API timeout does not apply to it', async () => {
    fake.on('upload', { delayMs: 300 })
    expect(await api(50, 50).upload(fake.uploadUrl('F1'), bytes)).toEqual({ ok: false, reason: 'unreachable' })
    expect((await api(50, 2000).upload(fake.uploadUrl('F1'), bytes)).ok).toBe(true)
  })
})

describe('downloading a file', () => {
  const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 255, 1, 254, 10, 13])
  const read = async (body: ReadableStream<Uint8Array>) => Buffer.from(await new Response(body).arrayBuffer())

  it('gets the bytes from a Slack address with the token in the authorization header', async () => {
    fake.on('download', { headers: { 'content-type': 'application/pdf' }, body: bytes })
    const result = await api().download(fake.downloadUrl('F1'), 1024)
    if (!result.ok) throw new Error(`expected the bytes, got ${result.reason}`)
    expect(result.contentType).toBe('application/pdf')
    expect(await read(result.body)).toEqual(bytes)
    const [call] = fake.callsTo('download')
    expect(call.authorization).toBe(`Bearer ${SENTINEL}`)
    expect(call.url).toBe('/files/F1')
  })

  it.each([
    ['another host', () => foreign.downloadUrl('F1')],
    ['plain http on a Slack host', () => 'http://files.slack.com/files-pri/T1-F1/download/a.pdf'],
    ['a host that only ends like Slack', () => 'https://evilslack.com/files-pri/T1-F1/download/a.pdf'],
    ['an address that is none', () => 'not a url'],
  ])('sends no request and no token to %s', async (_name, address) => {
    expect(await api().download(address(), 1024)).toEqual({ ok: false, reason: 'foreign' })
    expect(fake.calls).toHaveLength(0)
    expect(foreign.calls).toHaveLength(0)
  })

  it('never follows a redirect, so a host it points to sees nothing', async () => {
    fake.on('download', { status: 302, headers: { location: foreign.downloadUrl('F1') }, body: '' })
    expect(await api().download(fake.downloadUrl('F1'), 1024)).toEqual({ ok: false, reason: 'redirected' })
    expect(fake.callsTo('download')).toHaveLength(1)
    expect(foreign.calls).toHaveLength(0)
  })

  it('cuts the stream off once it passes the cap', async () => {
    fake.on('download', { headers: { 'content-type': 'application/octet-stream' }, body: Buffer.alloc(4096, 7) })
    const result = await api().download(fake.downloadUrl('F1'), 100)
    if (!result.ok) throw new Error(`expected a stream, got ${result.reason}`)
    await expect(read(result.body)).rejects.toBeInstanceOf(DownloadTooLarge)
  })

  it('takes exactly the cap', async () => {
    fake.on('download', { body: Buffer.alloc(100, 7) })
    const result = await api().download(fake.downloadUrl('F1'), 100)
    if (!result.ok) throw new Error(`expected a stream, got ${result.reason}`)
    expect((await read(result.body)).length).toBe(100)
  })

  it.each([
    [401, 'denied'],
    [403, 'denied'],
    [404, 'denied'],
    [500, 'unreachable'],
  ] as const)('answers a status %i as %s', async (status, reason) => {
    fake.on('download', { status, body: `no ${SENTINEL}` })
    expect(await api().download(fake.downloadUrl('F1'), 1024)).toEqual({ ok: false, reason })
  })

  it('is unreachable after a closed socket', async () => {
    fake.on('download', { destroy: true })
    expect(await api().download(fake.downloadUrl('F1'), 1024)).toEqual({ ok: false, reason: 'unreachable' })
  })

  it('times out when Slack sends nothing for its idle time, not the API\'s timeout', async () => {
    fake.on('download', { delayMs: 300, body: bytes })
    expect(await api(50, 50, 50).download(fake.downloadUrl('F1'), 1024)).toEqual({ ok: false, reason: 'timeout' })
    expect((await api(50, 50, 2000).download(fake.downloadUrl('F1'), 1024)).ok).toBe(true)
  })

  it('ends the stream with DownloadStalled when Slack stops sending in the middle', async () => {
    fake.on('download', { chunks: [Buffer.alloc(1000, 1), Buffer.alloc(1000, 2)], chunkDelayMs: 400 })
    const result = await api(5000, 5000, 100).download(fake.downloadUrl('F1'), 1_000_000)
    if (!result.ok) throw new Error(`expected a stream, got ${result.reason}`)
    await expect(read(result.body)).rejects.toBeInstanceOf(DownloadStalled)
  })

  it('takes a slow file whose pieces each come within the idle time, however long it takes in all', async () => {
    fake.on('download', { chunks: Array.from({ length: 8 }, () => Buffer.alloc(1000, 3)), chunkDelayMs: 40 })
    const result = await api(5000, 5000, 150).download(fake.downloadUrl('F1'), 1_000_000)
    if (!result.ok) throw new Error(`expected a stream, got ${result.reason}`)
    expect((await read(result.body)).length).toBe(8000)
  })

  it('waits for its first bytes no longer than it is told to, and says so apart from Slack going quiet', async () => {
    fake.on('download', { delayMs: 300, body: bytes })
    expect(await api(5000, 5000, 5000).download(fake.downloadUrl('F1'), 1024, 50)).toEqual({ ok: false, reason: 'late' })
    expect(await api(5000, 5000, 50).download(fake.downloadUrl('F1'), 1024, 5000)).toEqual({ ok: false, reason: 'timeout' })
    fake.on('download', { chunks: [Buffer.from('a'), Buffer.from('b')], chunkDelayMs: 300, delayMs: 0 })
    const lateBody = await api(5000, 5000, 5000).download(fake.downloadUrl('F1'), 1024, 5000)
    if (!lateBody.ok) throw new Error(`expected a stream, got ${lateBody.reason}`)
    expect((await read(lateBody.body)).toString()).toBe('ab')
    fake.on('download', { chunks: [Buffer.from('a'), Buffer.from('b')], chunkDelayMs: 300 })
    const slowSecond = await api(5000, 5000, 5000).download(fake.downloadUrl('F1'), 1024, 100)
    if (!slowSecond.ok) throw new Error(`expected a stream, got ${slowSecond.reason}`)
    expect((await read(slowSecond.body)).toString()).toBe('ab')
  })

  it('ends the stream with DownloadLate when the first bytes after the answer do not come in time', async () => {
    fake.on('download', { headers: { 'content-type': 'application/pdf' }, chunks: [Buffer.alloc(0), Buffer.from('late')], chunkDelayMs: 400 })
    const result = await api(5000, 5000, 5000).download(fake.downloadUrl('F1'), 1024, 100)
    if (!result.ok) throw new Error(`expected a stream, got ${result.reason}`)
    await expect(read(result.body)).rejects.toBeInstanceOf(DownloadLate)
  })

  it('closes the connection to Slack when the stream is cancelled', async () => {
    fake.on('download', { chunks: Array.from({ length: 50 }, () => Buffer.alloc(16_384, 4)), chunkDelayMs: 10 })
    const result = await api().download(fake.downloadUrl('F1'), 10_000_000)
    if (!result.ok) throw new Error(`expected a stream, got ${result.reason}`)
    const reader = result.body.getReader()
    await reader.read()
    await reader.cancel()
    const [call] = fake.callsTo('download')
    for (let i = 0; i < 100 && !call.closedEarly; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    expect(call.closedEarly).toBe(true)
    expect(call.chunksWritten).toBeLessThan(50)
  })
})

describe('the file errors of Slack', () => {
  it.each(['file_not_found', 'file_deleted'])('treats %s as not found', async (error) => {
    fake.on('files.info', { ok: false, error })
    expect(await api().call('files.info', { file: 'F1' }, anything)).toEqual({ ok: false, reason: 'not_found' })
  })
})

describe('a call within a time budget', () => {
  it('does not wait out a rate limit that would outlast the budget', async () => {
    fake.on('users.info', { status: 429, headers: { 'retry-after': '2' }, body: { ok: false, error: 'ratelimited' } }, { ok: true })
    expect(await api().call('users.info', {}, anything, { remainingMs: () => 1500 })).toEqual({ ok: false, reason: 'rate_limited', seconds: 2 })
    expect(waits).toEqual([])
    expect(fake.calls).toHaveLength(1)
  })

  it('waits out one that fits', async () => {
    fake.on('users.info', { status: 429, headers: { 'retry-after': '1' }, body: { ok: false, error: 'ratelimited' } }, { ok: true })
    expect((await api().call('users.info', {}, anything, { remainingMs: () => 5000 })).ok).toBe(true)
    expect(waits).toEqual([1000])
  })

  it('asks nothing once the budget is spent, and gives a request no longer than what is left', async () => {
    fake.on('users.info', { ok: true })
    expect(await api().call('users.info', {}, anything, { remainingMs: () => 0 })).toEqual({ ok: false, reason: 'unreachable' })
    expect(fake.calls).toHaveLength(0)
    fake.on('users.info', { delayMs: 300, body: { ok: true } })
    expect(await api(5000).call('users.info', {}, anything, { remainingMs: () => 50 })).toEqual({ ok: false, reason: 'unreachable' })
  })
})
