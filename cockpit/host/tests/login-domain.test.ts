import { describe, it, expect } from 'vitest'
import { HOME_LOGIN_ID, LOGIN_ID, LOGIN_LABEL_MAX, accountsAgree, agentsOn, isLoginId, loginIdFor, offeredOn, removalProblem, resolveSpaceLogin, resumeProblem, spacesOn, spacesToPin, startedOn, validLoginLabel, type SessionLogin } from '../src/domain/login.js'
import { folderFor, folderSetOf } from '../src/domain/folder-set.js'

const login = (id: string): SessionLogin => ({ id, label: id, configDirs: { claude: `/${id}/claude`, codex: `/${id}/codex`, qwen: `/${id}/qwen` } })
const home = login(HOME_LOGIN_ID)
const work = login('work')

describe('logins', () => {
  it('a runtime of its own wins over the login, and names no folder for a CLI it does not run with', () => {
    expect(folderFor({ login: home }, 'claude')).toBe('/home/claude')
    expect(folderFor({ login: work }, 'codex')).toBe('/work/codex')
    expect(folderFor({ login: work, runtime: null }, 'claude')).toBe('/work/claude')
    expect(folderFor({ login: work, runtime: { configDirs: { claude: '/agent/claude' } } }, 'claude')).toBe('/agent/claude')
    expect(folderFor({ login: work, runtime: { configDirs: { claude: '/agent/claude' } } }, 'qwen')).toBeNull()
    const runtime = { configDirs: { claude: '/agent/claude' } }
    expect(folderSetOf({ login: work, runtime })).toBe(runtime)
    expect(folderSetOf({ login: work, runtime: null })).toBe(work)
  })

  it('takes a trimmed label that is there, short enough and not taken in any case', () => {
    expect(validLoginLabel('  Work ', [])).toEqual({ label: 'Work' })
    expect(validLoginLabel('', [])).toHaveProperty('error')
    expect(validLoginLabel('   ', [])).toHaveProperty('error')
    expect(validLoginLabel(42, [])).toHaveProperty('error')
    expect(validLoginLabel('x'.repeat(LOGIN_LABEL_MAX + 1), [])).toHaveProperty('error')
    expect(validLoginLabel('x'.repeat(LOGIN_LABEL_MAX), [])).toEqual({ label: 'x'.repeat(LOGIN_LABEL_MAX) })
    expect(validLoginLabel('work', ['Work'])).toEqual({ error: 'There is already a login named "Work".' })
  })

  it('makes an id from the label that fits the id rule, is unique and is never the home login', () => {
    expect(loginIdFor('Private Mail', [])).toBe('private-mail')
    expect(loginIdFor('Café Ünïcode', [])).toBe('cafe-unicode')
    expect(loginIdFor('Work', ['work', 'work-2'])).toBe('work-3')
    expect(loginIdFor('Home', [HOME_LOGIN_ID])).toBe('home-2')
    expect(loginIdFor('!!!', [])).toBe('login')
    for (const id of [loginIdFor('x'.repeat(60), []), loginIdFor('—', [])]) expect(id).toMatch(LOGIN_ID)
  })

  it("resolves a space's login: the one it names, else the default, and never another when it is gone", () => {
    expect(resolveSpaceLogin('work', [home, work], HOME_LOGIN_ID)).toEqual({ login: work })
    expect(resolveSpaceLogin(undefined, [home, work], 'work')).toEqual({ login: work })
    expect(resolveSpaceLogin('gone', [home, work], HOME_LOGIN_ID)).toEqual({ problem: expect.stringContaining('"gone" is gone') })
    expect(resolveSpaceLogin(undefined, [home], 'gone')).toHaveProperty('problem')
  })

  it("refuses to remove the home login, the default and a login spaces use, each with its code", () => {
    expect(removalProblem(HOME_LOGIN_ID, 'work', [])).toEqual({ code: 'HOME_LOGIN', message: "The home login can't be removed." })
    expect(removalProblem('work', 'work', [])).toEqual({ code: 'LOGIN_IS_DEFAULT', message: expect.stringMatching(/default/) })
    expect(removalProblem('work', HOME_LOGIN_ID, ['Shop', 'Team'])).toEqual({ code: 'LOGIN_IN_USE', message: expect.stringMatching(/Shop, Team/) })
    expect(removalProblem('work', HOME_LOGIN_ID, [])).toBeNull()
  })

  it('refuses to remove a login an agent runs on; the agents are named beside it already ("Used by …"), not again', () => {
    expect(removalProblem('work', HOME_LOGIN_ID, [], ['Juno', 'Kira'])).toEqual({ code: 'LOGIN_IN_USE', message: 'To remove it, give its agents another login first.' })
    expect(removalProblem('work', HOME_LOGIN_ID, [], ['Juno'])).toEqual({ code: 'LOGIN_IN_USE', message: 'To remove it, give its agents another login first.' })
    expect(removalProblem('work', HOME_LOGIN_ID, ['Shop'], ['Juno'])).toEqual({ code: 'LOGIN_IN_USE', message: expect.stringMatching(/Shop.*Juno/) })
    expect(removalProblem('work', HOME_LOGIN_ID, [], [])).toBeNull()
  })

  it('counts on a login the agents whose record names it; an agent without a runtime of its own names none', () => {
    const agents = [{ id: 'juno', login: 'work' }, { id: 'kira', login: HOME_LOGIN_ID }, { id: 'old', login: null }]
    expect(agentsOn('work', agents).map((a) => a.id)).toEqual(['juno'])
    expect(agentsOn(HOME_LOGIN_ID, agents).map((a) => a.id)).toEqual(['kira'])
    expect(agentsOn('spare', agents)).toEqual([])
  })

  const space = (id: string, named: string | null, ownRuntime = false) => ({ id, name: id, named, ownRuntime })
  const spaces = [space('a', 'work'), space('b', null), space('c', null, true), space('d', HOME_LOGIN_ID)]

  it('counts on a login the spaces naming it, and those naming none while it is the default, never an own runtime', () => {
    expect(spacesOn('work', HOME_LOGIN_ID, [...spaces, space('e', 'work', true)]).map((s) => s.id)).toEqual(['a'])
    expect(spacesOn('work', HOME_LOGIN_ID, spaces).map((s) => s.id)).toEqual(['a'])
    expect(spacesOn(HOME_LOGIN_ID, HOME_LOGIN_ID, spaces).map((s) => s.id)).toEqual(['b', 'd'])
    expect(spacesOn('work', 'work', spaces).map((s) => s.id)).toEqual(['a', 'b'])
    expect(spacesOn('spare', HOME_LOGIN_ID, spaces)).toEqual([])
  })

  it('pins the spaces that name no login on the current default before the default changes, and none when it stays', () => {
    expect(spacesToPin(HOME_LOGIN_ID, 'work', spaces).map((s) => s.id)).toEqual(['b'])
    expect(spacesToPin('work', 'work', spaces)).toEqual([])
  })

  it('offers an agent in a space only when it is signed in on its login, or the space has its own runtime', () => {
    expect(offeredOn({ runtime: null }, true)).toBe(true)
    expect(offeredOn({ runtime: null }, false)).toBe(false)
    expect(offeredOn({}, false)).toBe(false)
    expect(offeredOn({ runtime: { id: 'own', configDirs: {}, tempDir: '/t', chrome: false, problem: () => null, setProblem: () => {} } }, false)).toBe(true)
  })

  it('knows a login id from a path or another value', () => {
    for (const id of [HOME_LOGIN_ID, 'work', 'work-2']) expect(isLoginId(id)).toBe(true)
    for (const value of ['', '../x', 'Work', 'a/b', 7, null, undefined]) expect(isLoginId(value)).toBe(false)
  })

  it('takes a session without a recorded login as started on the home login', () => {
    expect(startedOn(undefined)).toBe(HOME_LOGIN_ID)
    expect(startedOn(null)).toBe(HOME_LOGIN_ID)
    expect(startedOn('work')).toBe('work')
  })

  it('resumes a session on the login it started on only; one from before logins started on the home login', () => {
    expect(resumeProblem('work', 'work')).toBeNull()
    expect(resumeProblem(null, HOME_LOGIN_ID)).toBeNull()
    expect(resumeProblem(null, 'work')).toMatch(/another login/)
    expect(resumeProblem('work', HOME_LOGIN_ID)).toMatch(/another login/)
  })

  it('says whether the accounts the agents on one login report are one account (one subscription per login)', () => {
    expect(accountsAgree([])).toBe(true)
    expect(accountsAgree([{ email: 'a@example.test', plan: 'max' }])).toBe(true)
    expect(accountsAgree([{ email: 'a@example.test', plan: 'max' }, { email: 'A@example.test', plan: 'pro' }])).toBe(true)
    expect(accountsAgree([{ email: 'a@example.test', plan: 'max' }, { email: 'b@example.test', plan: 'max' }])).toBe(false)
    // An endpoint has no email: its host tells it apart.
    expect(accountsAgree([{ email: null, plan: '127.0.0.1:11434' }, { email: null, plan: '127.0.0.1:11434' }])).toBe(true)
    expect(accountsAgree([{ email: null, plan: 'openrouter.ai' }, { email: null, plan: '127.0.0.1:11434' }])).toBe(false)
    // An account that says nothing about itself contradicts none.
    expect(accountsAgree([{ email: 'a@example.test', plan: 'max' }, { email: null, plan: null }])).toBe(true)
  })
})
