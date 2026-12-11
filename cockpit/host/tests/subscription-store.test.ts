import { describe, it, expect, beforeEach } from 'vitest'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileSubscriptionStore } from '../src/infrastructure/subscription-store.js'

// The subscriptions agents run on, kept in one owner-only file; the token or key never leaves it except to a launch.

let file: string
beforeEach(() => { file = join(mkdtempSync(join(tmpdir(), 'cockpit-subscriptions-test-')), 'subscriptions.json') })

describe('the subscription store', () => {
  it('keeps a subscription with its secret owner-only, and lists it without the secret', () => {
    const store = fileSubscriptionStore(file)
    const made = store.add({ cli: 'claude', kind: 'token', name: 'Work Max', label: 'Claude Max', who: 'a@example.com' }, { token: 'sk-ant-oat01-secret' })
    expect(made.id).toMatch(/^sub-[a-f0-9]{12}$/)
    expect(store.list()).toEqual([{ id: made.id, cli: 'claude', kind: 'token', name: 'Work Max', label: 'Claude Max', who: 'a@example.com', since: made.since }])
    expect(JSON.stringify(store.list())).not.toContain('secret')
    expect(store.get(made.id)).toEqual(store.list()[0])
    expect(store.secretOf(made.id)).toEqual({ token: 'sk-ant-oat01-secret' })
    expect(store.secretOf('sub-nothere0')).toBeNull()
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('keeps an API\'s endpoint beside its key', () => {
    const store = fileSubscriptionStore(file)
    const made = store.add({ cli: 'qwen', kind: 'api', name: 'qwen3 · maas.example.com', label: 'qwen3', who: 'maas.example.com', endpoint: { baseUrl: 'https://maas.example.com/v1', model: 'qwen3' } }, { apiKey: 'k' })
    expect(store.get(made.id)?.endpoint).toEqual({ baseUrl: 'https://maas.example.com/v1', model: 'qwen3' })
    expect(store.secretOf(made.id)).toEqual({ apiKey: 'k' })
  })

  it('removes one, and reads a missing file as empty, skipping entries it can\'t read', () => {
    const store = fileSubscriptionStore(file)
    expect(store.list()).toEqual([])
    const made = store.add({ cli: 'claude', kind: 'token', name: 'Mine', label: null, who: null }, { token: 't' })
    expect(store.remove(made.id)).toBe(true)
    expect(store.remove(made.id)).toBe(false)
    writeFileSync(file, JSON.stringify({ subscriptions: [{ id: '../x', cli: 'claude', kind: 'token' }, { id: 'sub-abcdef', cli: 'codex', kind: 'api', secret: {} }] }))
    expect(store.list().map((s) => s.id)).toEqual(['sub-abcdef'])
    expect(readFileSync(file, 'utf8')).toContain('sub-abcdef')
  })

  it('refuses to read or write over a file it can\'t read, so no subscription is lost', () => {
    const store = fileSubscriptionStore(file)
    store.add({ cli: 'claude', kind: 'token', name: 'Kept', label: null, who: null }, { token: 't' })
    const broken = readFileSync(file, 'utf8').slice(0, -5)
    writeFileSync(file, broken)
    expect(() => store.list()).toThrow(/subscriptions.json can't be read/)
    expect(() => store.add({ cli: 'claude', kind: 'token', name: 'New', label: null, who: null }, { token: 'u' })).toThrow(/can't be read/)
    expect(() => store.remove('sub-abcdef')).toThrow(/can't be read/)
    expect(readFileSync(file, 'utf8')).toBe(broken)
  })

  it('renames one, keeping its secret', () => {
    const store = fileSubscriptionStore(file)
    const made = store.add({ cli: 'claude', kind: 'token', name: 'Old', label: null, who: null }, { token: 't' })
    expect(store.rename(made.id, 'Team Max')).toBe(true)
    expect(store.get(made.id)?.name).toBe('Team Max')
    expect(store.secretOf(made.id)).toEqual({ token: 't' })
    expect(store.rename('sub-nothere0', 'x')).toBe(false)
  })

  it('describes one by its name, plan and who, keeping its secret', () => {
    const store = fileSubscriptionStore(file)
    const made = store.add({ cli: 'claude', kind: 'signin', name: 'Claude Code subscription', label: null, who: null }, {})
    expect(store.describe(made.id, { name: 'Claude Max · a@example.com', label: 'Claude Max', who: 'a@example.com' })).toBe(true)
    expect(store.get(made.id)).toMatchObject({ kind: 'signin', name: 'Claude Max · a@example.com', label: 'Claude Max', who: 'a@example.com' })
    expect(store.secretOf(made.id)).toEqual({})
    expect(store.describe('sub-nothere0', { name: 'x', label: null, who: null })).toBe(false)
  })

  it('names one kept before names by its plan and who, else by its CLI, never "Signed in"', () => {
    writeFileSync(file, JSON.stringify({ subscriptions: [
      { id: 'sub-aaaaaa', cli: 'claude', kind: 'token', label: 'Claude Max', who: 'a@example.com', secret: { token: 't' } },
      { id: 'sub-bbbbbb', cli: 'claude', kind: 'token', label: null, who: null, secret: { token: 't' } },
      { id: 'sub-cccccc', cli: 'qwen', kind: 'api', label: 'qwen3', who: 'h.example', secret: {} },
    ] }))
    expect(fileSubscriptionStore(file).list().map((s) => s.name)).toEqual(['Claude Max · a@example.com', 'Claude Code subscription', 'qwen3 · h.example'])
  })
})
