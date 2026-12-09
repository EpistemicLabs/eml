import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brainMemoryNotes } from '../src/infrastructure/brain-memory-notes.js'

// A Claude memory file as a note in its space's brain (infrastructure/brain-memory-notes.ts): once by title, with
// the space's token, no origin of its own (core's origins are fixed), and a request that hangs runs out of time.

const seen: Array<{ method: string; url: string; auth?: string; body?: Record<string, unknown> }> = []
let hang = false
let server: http.Server
let url: string
const dir = mkdtempSync(join(tmpdir(), 'brain-memory-notes-'))
const file = join(dir, 'MEMORY.md')
writeFileSync(file, '# kept\n- the build runs with pnpm\n')

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, ...(body ? { body: JSON.parse(body) as Record<string, unknown> } : {}) })
    if (hang) return
    res.writeHead(req.method === 'POST' ? 201 : 200, { 'Content-Type': 'application/json' })
    const title = new URL(req.url ?? '/', 'http://x').searchParams.get('title')
    res.end(JSON.stringify(req.method === 'POST' ? { id: 'n1' } : { engrams: title === 'Claude memory: there' ? [{ id: 'old' }] : [] }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.closeAllConnections(); server.close() })

describe('memory notes in a space\'s brain', () => {
  const write = () => brainMemoryNotes({ brainUrl: url, tokenOf: async (space) => (space === 'm' ? 'space-token' : null), timeoutMs: 300 })

  it('writes a note the brain has no note of that title for', async () => {
    seen.length = 0
    expect(await write()({ space: 'm', scope: 'mission.p1', title: 'Claude memory: new', file })).toBe(true)
    expect(seen.map((r) => r.method)).toEqual(['GET', 'POST'])
    expect(seen[0].url).toBe('/list?type=note&title=Claude+memory%3A+new&limit=1')
    expect(seen[1]).toMatchObject({ url: '/engram/note', auth: 'Bearer space-token', body: { scope: 'mission.p1', title: 'Claude memory: new', content: '# kept\n- the build runs with pnpm' } })
    expect(seen[1].body).not.toHaveProperty('origin')
  })

  it('writes nothing when one of that title is there, whatever its origin', async () => {
    seen.length = 0
    expect(await write()({ space: 'm', scope: 'global', title: 'Claude memory: there', file })).toBe(false)
    expect(seen.map((r) => r.method)).toEqual(['GET'])
  })

  it('refuses a space without a token, and a brain that does not answer in time', async () => {
    await expect(write()({ space: 'gone', scope: 'global', title: 'x', file })).rejects.toThrow(/no token/)
    hang = true
    await expect(write()({ space: 'm', scope: 'global', title: 'x', file })).rejects.toThrow()
    hang = false
  })
})
