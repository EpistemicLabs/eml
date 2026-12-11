import { describe, it, expect } from 'vitest'
import type { IncomingMessage } from 'node:http'
import { verifyCaller, type CallerClaims } from '@engramprotocol/mcp-server'
import { SeenAssertions, checkPluginCallback, type PluginCallbackDeps } from '../src/plugin-callback.js'
import { CallerSigner } from '../src/infrastructure/plugins/caller-assertion.js'
import { PluginKeys } from '../src/infrastructure/plugins/plugin-keys.js'

// Who calls a host route back from a plugin's own process (plugin-callback.ts): the plugin key of a plugin the host
// grants that route, and a caller assertion made for that plugin, taken once. Every id and key is a placeholder.

const signer = new CallerSigner()
const keys = new PluginKeys()
const CALLER: CallerClaims = { sessionId: 's-1', space: 'atlas', taskId: 'task-1' }
const deps = (): PluginCallbackDeps => ({
  pluginOf: (key) => keys.pluginOf(key),
  callerOf: (assertion, pluginId) => verifyCaller(assertion, signer.publicKey, pluginId),
  seen: new SeenAssertions(),
})
const req = (headers: Record<string, string | string[]>) => ({ headers }) as unknown as IncomingMessage
const forbidden = { ok: false, status: 403, code: 'FORBIDDEN', message: 'The plugin key or the caller assertion is missing, wrong or run out' }

describe('a call back from a plugin process', () => {
  it('names the caller of a granted plugin\'s assertion', () => {
    const checked = checkPluginCallback(req({ 'x-eml-plugin-key': keys.keyFor('slack'), 'x-eml-caller': signer.mint(CALLER, 'slack') }), deps(), 'session-files')
    expect(checked).toMatchObject({ ok: true, caller: CALLER })
  })

  it('takes the first of repeated headers', () => {
    const checked = checkPluginCallback(req({ 'x-eml-plugin-key': [keys.keyFor('whatsapp'), 'x'], 'x-eml-caller': [signer.mint(CALLER, 'whatsapp')] }), deps(), 'chats')
    expect(checked.ok).toBe(true)
  })

  it('refuses a missing key or assertion, a plugin without this route, and an assertion for another plugin', () => {
    const all = deps()
    expect(checkPluginCallback(req({ 'x-eml-caller': signer.mint(CALLER, 'slack') }), all, 'session-files')).toEqual(forbidden)
    expect(checkPluginCallback(req({ 'x-eml-plugin-key': keys.keyFor('slack') }), all, 'session-files')).toEqual(forbidden)
    expect(checkPluginCallback(req({ 'x-eml-plugin-key': keys.keyFor('whatsapp'), 'x-eml-caller': signer.mint(CALLER, 'whatsapp') }), all, 'session-files')).toEqual(forbidden)
    expect(checkPluginCallback(req({ 'x-eml-plugin-key': keys.keyFor('slack'), 'x-eml-caller': signer.mint(CALLER, 'whatsapp') }), all, 'session-files')).toEqual(forbidden)
  })

  it('takes each assertion once', () => {
    const all = deps()
    const headers = { 'x-eml-plugin-key': keys.keyFor('slack'), 'x-eml-caller': signer.mint(CALLER, 'slack') }
    expect(checkPluginCallback(req(headers), all, 'session-files').ok).toBe(true)
    expect(checkPluginCallback(req(headers), all, 'session-files')).toEqual({ ok: false, status: 403, code: 'REPLAYED', message: 'This caller assertion was used already: each one serves one call' })
  })
})

describe('the assertions already taken', () => {
  it('are kept until they run out, then forgotten', () => {
    const seen = new SeenAssertions()
    expect(seen.take('jti-1', 1_000, 0)).toBe(true)
    expect(seen.take('jti-1', 1_000, 500)).toBe(false)
    expect(seen.size).toBe(1)
    expect(seen.take('jti-2', 3_000, 2_000)).toBe(true)
    expect(seen.size).toBe(1)
  })
})
