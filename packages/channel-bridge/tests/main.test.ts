import { describe, it, expect } from 'vitest'
import { existsSync, mkdtempSync, rmSync, statSync, mkdirSync, writeFileSync, readFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createServer } from 'net'
import { openBridgeDatabase } from '../src/adapters/sqlite/bridge-database'
import { forgetThreads, main } from '../src/entrypoints/main'

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

describe('main', () => {
  it('starts on loopback with owner-only tokens and refuses requests without them', async () => {
    const root = mkdtempSync(join(tmpdir(), 'channel-bridge-main-'))
    try {
      const tokens = join(root, 'job-tokens')
      mkdirSync(tokens)
      writeFileSync(join(tokens, 'support'), 'space-token\n')
      const port = await freePort()
      writeFileSync(join(root, 'accounts.json'), '[]')
      const bridge = await main({
        CHANNEL_BRIDGE_HOME: join(root, 'home'), CHANNEL_BRIDGE_PORT: String(port),
        COCKPIT_URL: 'http://127.0.0.1:1', COCKPIT_JOB_TOKENS_DIR: tokens, CHANNEL_BRIDGE_ACCOUNTS_FILE: join(root, 'accounts.json'),
      })
      try {
        if (process.platform !== 'win32') expect(statSync(join(root, 'home', 'tool-token')).mode & 0o777).toBe(0o600)
        if (process.platform !== 'win32') expect(statSync(join(root, 'home', 'cockpit-token')).mode & 0o777).toBe(0o600)
        expect(readFileSync(join(root, 'home', 'url'), 'utf8')).toBe(`http://127.0.0.1:${port}`)
        const denied = await fetch(`http://127.0.0.1:${port}/v1/jobs/job-1/messages/read`, { method: 'POST' })
        expect(denied.status).toBe(401)
        const token = readFileSync(join(root, 'home', 'tool-token'), 'utf8')
        const allowed = await fetch(`http://127.0.0.1:${port}/v1/jobs/job-1/messages/read`, {
          method: 'POST', headers: { authorization: `Bearer ${token}` },
        })
        // The cockpit at COCKPIT_URL is away, so the job cannot be looked up: a retryable answer.
        expect(allowed.status).toBe(503)
        expect(await allowed.json()).toMatchObject({ kind: 'unavailable', retryable: true })
      } finally {
        await bridge.stop()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('runs a slack account, keeps the others when one is unusable, and forgets the threads of one that is gone', async () => {
    const root = mkdtempSync(join(tmpdir(), 'channel-bridge-main-'))
    const lines: string[] = []
    const write = process.stdout.write
    process.stdout.write = ((line: string) => { lines.push(String(line)); return true }) as typeof process.stdout.write
    try {
      mkdirSync(join(root, 'job-tokens'))
      writeFileSync(join(root, 'job-tokens', 'atlas'), 'space-token')
      const run = async (accounts: object[], work: (post: (path: string, body: object) => Promise<any>) => Promise<void>) => {
        const port = await freePort()
        writeFileSync(join(root, 'accounts.json'), JSON.stringify(accounts))
        const bridge = await main({ CHANNEL_BRIDGE_HOME: join(root, 'home'), CHANNEL_BRIDGE_PORT: String(port), COCKPIT_URL: 'http://127.0.0.1:1', COCKPIT_JOB_TOKENS_DIR: join(root, 'job-tokens'), CHANNEL_BRIDGE_ACCOUNTS_FILE: join(root, 'accounts.json') })
        const token = readFileSync(join(root, 'home', 'cockpit-token'), 'utf8')
        try { await work(async (path, body) => (await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json()) } finally { await bridge.stop() }
      }
      const link = { space: 'atlas', taskId: 'task-1', sessionId: 's-1', channelId: 'C1', threadTs: '1764480000.000100', ts: '1764480000.000100' }
      const slack = { type: 'slack', accountId: 'slack-1', spaces: ['atlas'], userToken: 'xoxp-1', appToken: 'xapp-1' }
      await run([slack, { ...slack, accountId: 'slack-2', userToken: 'xoxb-SECRET' }], async (post) => {
        expect(await post('/v1/threads/link', link)).toEqual({ kind: 'linked' })
      })
      expect(lines.join()).toContain('account.unusable')
      expect(lines.join()).not.toContain('SECRET')
      const db = () => openBridgeDatabase(join(root, 'home', 'bridge.db'))
      const links = () => { const open = db(); const n = (open.prepare('SELECT COUNT(*) AS n FROM thread_links').get() as { n: number }).n; open.close(); return n }
      expect(links()).toBe(1)
      const absent = () => { const open = db(); const row = open.prepare('SELECT absent_at FROM thread_links').get() as { absent_at: string | null }; open.close(); return row.absent_at }
      // Configured but unusable is still there; gone is gone, and back again is there.
      await run([{ ...slack, userToken: 'xoxb-1' }], async () => undefined)
      expect(absent()).toBeNull()
      await run([], async () => undefined)
      expect(absent()).not.toBeNull()
      await run([slack], async () => undefined)
      expect(absent()).toBeNull()
      await forgetThreads(join(root, 'home'), '2026-01-01T00:00:00.000Z')
      expect(links()).toBe(1)
      await forgetThreads(join(root, 'home'), '2026-03-01T00:00:00.000Z')
      expect(links()).toBe(0)
      await forgetThreads(join(root, 'no-home'))
    } finally {
      process.stdout.write = write
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps the database owner-only, runs an account on in no space, and forgets what gone accounts kept', async () => {
    const root = mkdtempSync(join(tmpdir(), 'channel-bridge-main-'))
    try {
      mkdirSync(join(root, 'job-tokens'))
      writeFileSync(join(root, 'job-tokens', 'atlas'), 'space-token')
      const home = join(root, 'home')
      const slack = { type: 'slack', accountId: 'slack-1', spaces: [], userToken: 'xoxp-1', appToken: 'xapp-1' }
      const start = async (accounts: object[]) => {
        writeFileSync(join(root, 'accounts.json'), JSON.stringify(accounts))
        const bridge = await main({ CHANNEL_BRIDGE_HOME: home, CHANNEL_BRIDGE_PORT: String(await freePort()), COCKPIT_URL: 'http://127.0.0.1:1', COCKPIT_JOB_TOKENS_DIR: join(root, 'job-tokens'), CHANNEL_BRIDGE_ACCOUNTS_FILE: join(root, 'accounts.json') })
        await bridge.stop()
      }
      const keep = (accountId: string) => {
        const db = openBridgeDatabase(join(home, 'bridge.db'))
        db.prepare('INSERT INTO account_state (account_id, key, value) VALUES (?, ?, ?)').run(accountId, 'creds', Buffer.from('k'))
        db.close()
        mkdirSync(join(home, 'media', accountId), { recursive: true })
        writeFileSync(join(home, 'media', accountId, 'a.jpg'), 'x')
      }
      const kept = () => {
        const db = openBridgeDatabase(join(home, 'bridge.db'))
        const ids = (db.prepare('SELECT account_id FROM account_state ORDER BY account_id').all() as { account_id: string }[]).map((row) => row.account_id)
        db.close()
        return ids
      }
      await start([slack])
      if (process.platform !== 'win32') expect(statSync(join(home, 'bridge.db')).mode & 0o777).toBe(0o600)
      keep('slack-1')
      keep('gone')
      await start([slack])
      expect(kept()).toEqual(['slack-1'])
      expect(existsSync(join(home, 'media', 'gone'))).toBe(false)
      expect(existsSync(join(home, 'media', 'slack-1', 'a.jpg'))).toBe(true)
      await forgetThreads(home)
      expect(kept()).toEqual([])
      expect(existsSync(join(home, 'media', 'slack-1'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('runs a whatsapp account that is on in no space yet, unlinked, connecting nothing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'channel-bridge-main-'))
    try {
      mkdirSync(join(root, 'job-tokens'))
      writeFileSync(join(root, 'job-tokens', 'atlas'), 'space-token')
      writeFileSync(join(root, 'accounts.json'), JSON.stringify([{ type: 'whatsapp', accountId: 'whatsapp-1', spaces: [] }]))
      const port = await freePort()
      const bridge = await main({ CHANNEL_BRIDGE_HOME: join(root, 'home'), CHANNEL_BRIDGE_PORT: String(port), COCKPIT_URL: 'http://127.0.0.1:1', COCKPIT_JOB_TOKENS_DIR: join(root, 'job-tokens'), CHANNEL_BRIDGE_ACCOUNTS_FILE: join(root, 'accounts.json') })
      try {
        const token = readFileSync(join(root, 'home', 'cockpit-token'), 'utf8')
        const answer = await fetch(`http://127.0.0.1:${port}/v1/accounts`, { headers: { authorization: `Bearer ${token}` } })
        expect(await answer.json()).toEqual({ kind: 'accounts', accounts: [{ accountId: 'whatsapp-1', channel: 'whatsapp', spaces: [], link: { state: 'unlinked' } }] })
      } finally {
        await bridge.stop()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses an accounts file it cannot read, naming the problem without its contents', async () => {
    const root = mkdtempSync(join(tmpdir(), 'channel-bridge-main-'))
    try {
      mkdirSync(join(root, 'job-tokens'))
      writeFileSync(join(root, 'job-tokens', 'support'), 'space-token')
      const env = {
        CHANNEL_BRIDGE_HOME: join(root, 'home'), CHANNEL_BRIDGE_PORT: '1', COCKPIT_URL: 'http://127.0.0.1:1',
        COCKPIT_JOB_TOKENS_DIR: join(root, 'job-tokens'), CHANNEL_BRIDGE_ACCOUNTS_FILE: join(root, 'accounts.json'),
      }
      writeFileSync(join(root, 'accounts.json'), JSON.stringify([{ type: 'gmail', accountId: 'a', space: 'support' }]))
      await expect(main(env)).rejects.toThrow('CHANNEL_BRIDGE_ACCOUNTS_FILE')
      // A type no plugin's channel part serves.
      writeFileSync(join(root, 'accounts.json'), JSON.stringify([{ type: 'pager', accountId: 'a', space: 'support' }]))
      await expect(main(env)).rejects.toThrow('CHANNEL_BRIDGE_ACCOUNTS_FILE')
      writeFileSync(join(root, 'accounts.json'), JSON.stringify([
        { type: 'gmail', accountId: 'a', space: 'support', address: 'me@home.example', credentialsFile: '/x', tokenFile: '/y' },
        { type: 'gmail', accountId: 'a', space: 'support', address: 'other@home.example', credentialsFile: '/x', tokenFile: '/y' },
      ]))
      await expect(main(env)).rejects.toThrow('accountId')
      writeFileSync(join(root, 'accounts.json'), JSON.stringify([
        { type: 'gmail', accountId: 'a', space: 'elsewhere', address: 'me@home.example', credentialsFile: '/x', tokenFile: '/y' },
      ]))
      await expect(main(env)).rejects.toThrow('space')
      // The spaces its plugin is on in: every one needs a token, and it names spaces or one space, not both.
      writeFileSync(join(root, 'accounts.json'), JSON.stringify([
        { type: 'gmail', accountId: 'a', spaces: ['support', 'elsewhere'], address: 'me@home.example', credentialsFile: '/x', tokenFile: '/y' },
      ]))
      await expect(main(env)).rejects.toThrow('space without a token')
      writeFileSync(join(root, 'accounts.json'), JSON.stringify([
        { type: 'gmail', accountId: 'a', space: 'support', spaces: ['support'], address: 'me@home.example', credentialsFile: '/x', tokenFile: '/y' },
      ]))
      await expect(main(env)).rejects.toThrow('CHANNEL_BRIDGE_ACCOUNTS_FILE')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses to start without its settings', async () => {
    await expect(main({})).rejects.toThrow('CHANNEL_BRIDGE_HOME')
  })

  it('refuses to start without a token for at least one space, or with an empty one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'channel-bridge-main-'))
    try {
      writeFileSync(join(root, 'accounts.json'), '[]')
      const env = {
        CHANNEL_BRIDGE_HOME: join(root, 'home'), CHANNEL_BRIDGE_PORT: '1',
        COCKPIT_URL: 'http://127.0.0.1:1', COCKPIT_JOB_TOKENS_DIR: join(root, 'job-tokens'),
        CHANNEL_BRIDGE_ACCOUNTS_FILE: join(root, 'accounts.json'),
      }
      await expect(main(env)).rejects.toThrow('COCKPIT_JOB_TOKENS_DIR')
      mkdirSync(join(root, 'job-tokens'))
      await expect(main(env)).rejects.toThrow('COCKPIT_JOB_TOKENS_DIR')
      writeFileSync(join(root, 'job-tokens', 'support'), '  \n')
      await expect(main(env)).rejects.toThrow('support')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
