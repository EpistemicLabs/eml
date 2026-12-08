import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionLogin } from '../src/domain/login.js'
import { withRuntime } from './helpers/space-runtime.js'

// paths.ts reads the home at import time — set it before loading the modules.
const home = mkdtempSync(join(tmpdir(), 'cockpit-login-store-test-'))
process.env.EML_COCKPIT_HOME = home

const configDirs = (id: string) => ({ claude: `/l/${id}/claude`, codex: `/l/${id}/codex`, qwen: `/l/${id}/qwen` })
const loginOf = (id: string, label = id): SessionLogin => ({ id, label, configDirs: configDirs(id) })

const fakeSpace = (id: string, opts: { main?: boolean; runtime?: object; login?: SessionLogin; loginProblem?: string | null } = {}) => withRuntime({
  id, name: id, main: opts.main ?? false, agent: null, upgrade: null, shared: false, color: 'slate', token: `token-${id}`, ledgerKey: opts.main ? null : id,
  login: opts.login ?? loginOf('home', 'My login'), loginProblem: opts.loginProblem ?? null,
}, opts.runtime)

describe('logins in the cockpit config', () => {
  let config: typeof import('../src/config.js')
  let store: typeof import('../src/login-book.js') & typeof import('../src/infrastructure/login-folders.js') & Pick<typeof import('../src/brain-space.js'), 'brainSpaceLogins'>
  let brainSpace: typeof import('../src/brain-space.js')
  let paths: typeof import('../src/paths.js')

  beforeAll(async () => {
    config = await import('../src/config.js')
    store = { ...(await import('../src/login-book.js')), ...(await import('../src/infrastructure/login-folders.js')), brainSpaceLogins: (await import('../src/brain-space.js')).brainSpaceLogins }
    brainSpace = await import('../src/brain-space.js')
    paths = await import('../src/paths.js')
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('reads the logins back as written and drops what no login can be', async () => {
    writeFileSync(paths.CONFIG_FILE, JSON.stringify({
      token: 't',
      logins: [{ id: 'work', label: ' Work ' }, { id: 'home', label: 'Shadow' }, { id: 'work', label: 'Twice' }, { id: 'Bad Id', label: 'X' }, { id: 'empty', label: ' ' }, null],
      homeLoginLabel: ' Private ',
      defaultLogin: 'work',
      mainLogin: 'gone',
      spaces: [{ token: 'a', login: 'work' }, { token: 'b', login: 42 }],
    }))
    expect(await config.readCockpitConfig()).toEqual({
      token: 't',
      logins: [{ id: 'work', label: 'Work' }],
      homeLoginLabel: 'Private',
      defaultLogin: 'work',
      // A login that is gone stays named: its space stops with the reason instead of falling back.
      mainLogin: 'gone',
      spaces: [{ token: 'a', login: 'work' }, { token: 'b' }],
    })
  })

  it('a home from before logins has the home login alone, the default', async () => {
    await config.writeCockpitConfig({ token: 't' })
    expect(await store.configLoginRepository.read()).toEqual({ homeLabel: 'My login', added: [], defaultId: 'home' })
  })

  it('writes the book into the config and leaves out what is as it was before logins', async () => {
    await config.writeCockpitConfig({ token: 't', mainName: 'Work' })
    await store.configLoginRepository.update((book) => ({ ...book, added: [{ id: 'work', label: 'Work' }], defaultId: 'work' }))
    expect(await config.readCockpitConfig()).toEqual({ token: 't', mainName: 'Work', logins: [{ id: 'work', label: 'Work' }], defaultLogin: 'work' })
    await store.configLoginRepository.update(() => ({ homeLabel: 'My login', added: [], defaultId: 'home' }))
    expect(await config.readCockpitConfig()).toEqual({ token: 't', mainName: 'Work' })
  })

  it("makes a login's folders owner-only under logins/<id>, removes them whole, and never touches the home login's", () => {
    store.diskLoginFolders.create('work')
    for (const dir of [join(paths.LOGINS_DIR, 'work'), ...Object.values(paths.loginConfigDirs('work'))]) {
      expect(existsSync(dir)).toBe(true)
      if (process.platform !== 'win32') expect(statSync(dir).mode & 0o777).toBe(0o700)
    }
    store.diskLoginFolders.remove('work')
    expect(existsSync(join(paths.LOGINS_DIR, 'work'))).toBe(false)
    store.diskLoginFolders.create('home')
    store.diskLoginFolders.remove('home')
    expect(existsSync(join(paths.LOGINS_DIR, 'home'))).toBe(false)
  })

  describe('spaces', () => {
    let spaces: InstanceType<typeof brainSpace.BrainSpaces>
    beforeEach(async () => {
      await config.writeCockpitConfig({ token: 'token-main', spaces: [{ token: 'token-shop' }, { token: 'token-agent' }] })
      spaces = new brainSpace.BrainSpaces(fakeSpace('main', { main: true }) as never)
      spaces.add(fakeSpace('shop') as never)
      spaces.add(fakeSpace('agent', { runtime: { configDirs: { claude: '/agent' }, problem: () => null } }) as never)
    })

    it('says which login each space names and whether its agent keeps its own sign-ins', async () => {
      await config.updateCockpitConfig((c) => c && { ...c, mainLogin: 'work' })
      expect(await store.brainSpaceLogins(() => spaces).list()).toEqual([
        { id: 'main', name: 'main', named: 'work', ownRuntime: false },
        { id: 'shop', name: 'shop', named: null, ownRuntime: false },
        { id: 'agent', name: 'agent', named: null, ownRuntime: true },
      ])
    })

    it('stores a space\'s login and gives it to the space in place, clearing a problem it had', async () => {
      const shop = spaces.get('shop')!
      shop.loginProblem = 'gone'
      const logins = store.brainSpaceLogins(() => spaces)
      await logins.assign('shop', loginOf('work', 'Work'))
      await logins.assign('main', loginOf('work', 'Work'))
      expect(shop.login.id).toBe('work')
      expect(shop.loginProblem).toBeNull()
      const stored = await config.readCockpitConfig()
      expect(stored?.mainLogin).toBe('work')
      expect(stored?.spaces).toEqual([{ token: 'token-shop', login: 'work' }, { token: 'token-agent' }])
      logins.relabel(loginOf('work', 'Office'))
      expect(shop.login.label).toBe('Office')
      expect(brainSpace.spaceView(shop).login).toEqual({ id: 'work', label: 'Office' })
    })
  })

  it("resolves a space's login and notes a gone one; without an agent of its own the space starts nothing either way", () => {
    const logins = [loginOf('home'), loginOf('work')]
    expect(brainSpace.spaceLoginOf('work', logins, 'home')).toEqual({ login: logins[1], loginProblem: null })
    expect(brainSpace.spaceLoginOf(undefined, logins, 'work')).toEqual({ login: logins[1], loginProblem: null })
    const gone = brainSpace.spaceLoginOf('gone', logins, 'home')
    expect(gone.login.id).toBe('gone')
    expect(gone.loginProblem).toMatch(/"gone" is gone/)
    const space = fakeSpace('shop', gone)
    // Decided (subscription per space, question 10): no session runs on a login any more.
    expect(brainSpace.launchProblem(space as never, 'claude')).toBe('Bind an agent with its own runtime in Settings › Spaces.')
    expect(brainSpace.launchProblem(fakeSpace('home', { login: logins[0], loginProblem: null }) as never, 'claude')).toBe('Bind an agent with its own runtime in Settings › Spaces.')
    expect(brainSpace.sessionSpaceOf(space as never).login.id).toBe('gone')
  })

  it("a runtime of its own wins: its problem, no login problem, no resume refusal, and no login in the view", () => {
    const runtime = { configDirs: { claude: '/agent' }, problem: () => 'agent folder missing' }
    const space = fakeSpace('agent', { runtime, loginProblem: 'gone' })
    expect(brainSpace.launchProblem(space as never, 'claude')).toBe('agent folder missing')
    expect(brainSpace.resumeRefusal(space as never, { loginId: 'work' })).toBeNull()
    expect(brainSpace.spaceView(space as never).login).toBeNull()
    expect(brainSpace.spaceView(fakeSpace('shop') as never).login).toEqual({ id: 'home', label: 'My login' })
  })

  it('refuses to resume a session on another login than it started on', () => {
    const work = fakeSpace('shop', { login: loginOf('work') })
    expect(brainSpace.resumeRefusal(work as never, undefined)).toBeNull()
    expect(brainSpace.resumeRefusal(work as never, { loginId: 'work' })).toBeNull()
    expect(brainSpace.resumeRefusal(work as never, {})).toMatch(/another login/)
    expect(brainSpace.resumeRefusal(work as never, { loginId: 'home' })).toMatch(/another login/)
    expect(brainSpace.resumeRefusal(fakeSpace('main') as never, {})).toBeNull()
  })
})

describe('the session ledger and logins', () => {
  it('takes from a stored ledger only a login id, never a path or another shape', async () => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const entry = (loginId: unknown) => ({ createdAt: '2026-12-01T00:00:00Z', lastAttached: '2026-12-01T00:00:00Z', projectId: 'p', loginId })
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: {
      home: entry('home'), work: entry('work'), up: entry('../../outside'), upper: entry('Work'), number: entry(7), empty: entry(''),
    } }))
    const ledger = new SessionLedger()
    expect(['home', 'work', 'up', 'upper', 'number', 'empty'].map((id) => ledger.get(id)?.loginId ?? null)).toEqual(['home', 'work', null, null, null, null])
    // One that was refused reads as the home login's, whose folders are the home's own.
    expect(ledger.ref('up', null).login.id).toBe('home')
  })

  it('records the login of the space at the first spawn only, and finds the conversation in its folders', async () => {
    const { SessionLedger } = await import('../src/session-ledger.js')
    const paths = await import('../src/paths.js')
    const ledger = new SessionLedger()
    let current: string | null = 'work'
    ledger.loginAt = (spaceId) => (spaceId === 'agent' ? null : current)
    ledger.recordSpawn('s1', null, 'p', 'claude', false, null, 'shop')
    current = 'home'
    ledger.recordSpawn('s1', null, 'p', 'claude', false, null, 'shop')
    expect(ledger.get('s1')?.loginId).toBe('work')
    expect(ledger.ref('s1', null).login).toEqual({ id: 'work', label: 'work', configDirs: paths.loginConfigDirs('work') })
    ledger.recordSpawn('s2', null, 'p', 'claude', false, null, 'agent')
    expect(ledger.get('s2')?.loginId).toBeUndefined()
    // No login recorded (an agent's own runtime, or an entry from before logins): the home login; a runtime wins over it.
    expect(ledger.ref('s2', null).login).toEqual({ id: 'home', label: 'home', configDirs: paths.loginConfigDirs('home') })
    const stored = JSON.parse(readFileSync(join(home, 'sessions.json'), 'utf8')) as { sessions: Record<string, { loginId?: string }> }
    expect(stored.sessions.s1.loginId).toBe('work')
    expect(new SessionLedger().get('s1')?.loginId).toBe('work')
  })
})
