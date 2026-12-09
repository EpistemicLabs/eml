import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readAttachments, type Attachments } from '../src/attachments'

// The path guard and file reading of an attachment, on a real temp folder. Nothing here touches the network.

let root: string

beforeAll(async () => { root = await mkdtemp(join(tmpdir(), 'slack-attachments-test-')) })
afterAll(() => rm(root, { recursive: true, force: true }))

const make = async (relative: string, content: string | Buffer = 'data'): Promise<string> => {
  const path = join(root, relative)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
  return path
}

const refusedText = async (paths: string[]): Promise<string> => {
  const result = await readAttachments(paths)
  if (result.ok) {
    await result.close()
    throw new Error('expected a refusal')
  }
  return result.text
}

const accepted = async (paths: string[]): Promise<Attachments> => {
  const result = await readAttachments(paths)
  if (!result.ok) throw new Error(`expected files, got: ${result.text}`)
  return result
}

describe('a file that may go', () => {
  it('is read with the basename of the given path and its exact bytes', async () => {
    const bytes = Buffer.from([0, 1, 2, 255, 254, 10])
    const path = await make('ok/report.bin', bytes)
    const result = await accepted([path])
    expect(result.files.map((f) => [f.name, f.size])).toEqual([['report.bin', 6]])
    expect(await result.files[0].read()).toEqual(bytes)
    await result.close()
  })

  it('may be an example env file', async () => {
    const path = await make('ok/.env.example', 'KEY=')
    const result = await accepted([path])
    expect(result.files[0].name).toBe('.env.example')
    await result.close()
  })

  it('may sit under the cockpit home outside its data folders', async () => {
    const path = await make('home/.eml-cockpit/workspaces/a/notes.txt')
    await (await accepted([path])).close()
  })

  it.skipIf(process.platform === 'win32')('may be a link to a harmless file, and keeps the name of the link', async () => {
    const target = await make('ok/real.txt', 'x')
    const link = join(root, 'ok', 'shown.txt')
    await symlink(target, link)
    const result = await accepted([link])
    expect(result.files[0].name).toBe('shown.txt')
    expect(await result.files[0].read()).toEqual(Buffer.from('x'))
    await result.close()
  })
})

describe('what is refused before anything is sent', () => {
  it('refuses a relative path, and a path with ~', async () => {
    for (const path of ['report.txt', './report.txt', '~/report.txt']) {
      const text = await refusedText([path])
      expect(text).toContain(path)
      expect(text).toMatch(/absolute/)
      expect(text).toMatch(/nothing was sent/)
    }
  })

  it('refuses a missing file, a folder and an empty file', async () => {
    await mkdir(join(root, 'folder'), { recursive: true })
    const empty = await make('empty.txt', '')
    for (const path of [join(root, 'nope.txt'), join(root, 'folder'), empty]) {
      const text = await refusedText([path])
      expect(text).toContain(path)
      expect(text).toMatch(/nothing was sent/)
    }
  })

  it('refuses a file over 100 MB and accepts one of exactly 100 MB', async () => {
    const big = await make('big.bin', '')
    await truncate(big, 100 * 1024 * 1024 + 1)
    const text = await refusedText([big])
    expect(text).toMatch(/100 MB/)
    expect(text).toMatch(/nothing was sent/)
    await truncate(big, 100 * 1024 * 1024)
    const result = await accepted([big])
    expect(result.files[0].size).toBe(100 * 1024 * 1024)
    await result.close()
  })

  it('refuses no paths and more than ten', async () => {
    const path = await make('many.txt')
    expect(await refusedText([])).toMatch(/nothing was sent/)
    const text = await refusedText(Array.from({ length: 11 }, () => path))
    expect(text).toMatch(/10/)
    expect(text).toMatch(/nothing was sent/)
  })

  it('refuses the same file twice, also by another name for it', async () => {
    const path = await make('twice.txt')
    expect(await refusedText([path, path])).toMatch(/twice.*nothing was sent/s)
    if (process.platform !== 'win32') {
      const link = join(root, 'twice-link.txt')
      await symlink(path, link)
      expect(await refusedText([path, link])).toMatch(/nothing was sent/)
    }
  })

  it('refuses all when one of them is refused', async () => {
    const good = await make('good.txt')
    expect(await refusedText([good, join(root, 'absent.txt')])).toMatch(/nothing was sent/)
  })

  it('never puts the content of a file into a refusal', async () => {
    const secret = await make('.ssh/config', 'SECRET-CONTENT')
    expect(await refusedText([secret])).not.toContain('SECRET-CONTENT')
  })
})

describe('files that look like keys or credentials', () => {
  const names = [
    '.env', '.env.local', '.env.production', 'id_ed25519', 'id_rsa', 'id_rsa.pub', 'x.pem', 'server.key', 'a.p12', 'a.pfx', 'a.jks', 'a.keystore', 'vault.kdbx',
    '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.htpasswd', 'credentials.json', '.credentials.json', 'credentials', 'qwen-api-key', 'service-account-prod.json',
    '.ssh/config', '.gnupg/pubring.kbx', '.aws/credentials', '.azure/token', '.kube/config', '.docker/config.json', '.password-store/a.gpg',
    'claude-config/.credentials.json', 'claude-config/notes.txt', 'codex-config/x', 'qwen-config/x',
    '.config/gcloud/creds', '.config/gh/hosts.yml',
    'home/.eml-cockpit/data/brain.db', 'home/.eml-cockpit/backups/b.db', 'home/.eml-cockpit/logins/x', 'home/.eml-cockpit-dev/data/brain.db',
  ]

  it.each(names)('refuses %s', async (name) => {
    const path = await make(`deny/${name}`)
    const text = await refusedText([path])
    expect(text).toContain(path)
    expect(text).toMatch(/nothing was sent/)
  })

  it('refuses regardless of case', async () => {
    for (const name of ['.SSH/config', 'ID_RSA', '.ENV', 'Server.PEM']) {
      expect(await refusedText([await make(`case/${name}`)])).toMatch(/nothing was sent/)
    }
  })

  it('refuses the system folders', async () => {
    for (const path of ['/etc/hosts', '/proc/self/environ', '/sys/kernel/version', '/dev/null']) {
      expect(await refusedText([path])).toMatch(/nothing was sent/)
    }
  })

  it.skipIf(process.platform === 'win32')('refuses a link with a harmless name that points at a key', async () => {
    const key = await make('link/.ssh/id_rsa', 'KEY')
    const link = join(root, 'link', 'ok.txt')
    await symlink(key, link)
    const text = await refusedText([link])
    expect(text).toMatch(/nothing was sent/)
    expect(text).not.toContain('KEY')
  })

  it.skipIf(process.platform === 'win32')('refuses a link whose own name is a key name', async () => {
    const target = await make('link2/harmless.txt')
    const link = join(root, 'link2', 'id_ed25519')
    await symlink(target, link)
    expect(await refusedText([link])).toMatch(/nothing was sent/)
  })
})
