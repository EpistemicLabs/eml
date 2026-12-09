import { describe, it, expect, beforeEach } from 'vitest'
import { createLogins, LoginError, type LoginAgent, type LoginBook, type LoginSpace, type Logins } from '../src/application/logins.js'
import { HOME_LOGIN_ID, type SessionLogin } from '../src/domain/login.js'
import type { AgentProvider } from '../src/domain/agent-provider.js'

function fakes() {
  let book: LoginBook = { homeLabel: 'My login', added: [], defaultId: HOME_LOGIN_ID }
  const folders = new Set<string>()
  const spaces: LoginSpace[] = [
    { id: 'main', name: 'Main', named: null, ownRuntime: false },
    { id: 'shop', name: 'Shop', named: null, ownRuntime: false },
    { id: 'agent', name: 'Agent', named: null, ownRuntime: true },
  ]
  const agents: LoginAgent[] = [
    { id: 'juno', name: 'Juno', login: HOME_LOGIN_ID },
    { id: 'old', name: 'Old', login: null },
  ]
  // What each agent's own folders report, per CLI.
  const agentAccounts = new Map<string, Partial<Record<'claude' | 'codex', { email: string | null; plan: string | null } | null>>>()
  const agentAssigned: Array<[string, string]> = []
  const assigned: Array<[string, string]> = []
  const relabelled: string[] = []
  const prepared: string[] = []
  const invalidated: string[] = []
  const signedIn = new Set<string>()
  const provider = (id: 'claude' | 'codex') => ({
    id,
    prepareFolderSet: (login: SessionLogin) => { prepared.push(`${id}:${login.id}`) },
    auth: {
      signedIn: async (login?: SessionLogin) => signedIn.has(`${id}:${login?.id}`),
      account: async (login: SessionLogin) => ({ email: `${login.id}@example.test`, plan: 'max' }),
      invalidate: (login?: SessionLogin) => { invalidated.push(`${id}:${login?.id}`) },
    },
  }) as unknown as AgentProvider
  const logins = createLogins({
    repository: {
      read: async () => book,
      update: async (change) => (book = change(book)),
    },
    folders: {
      configDirs: (id) => ({ claude: `/logins/${id}/claude`, codex: `/logins/${id}/codex`, qwen: `/logins/${id}/qwen` }),
      create: (id) => { folders.add(id) },
      remove: (id) => { folders.delete(id) },
    },
    spaces: {
      list: async () => spaces.map((s) => ({ ...s })),
      assign: async (spaceId, login) => {
        assigned.push([spaceId, login.id])
        const space = spaces.find((s) => s.id === spaceId)
        if (space) space.named = login.id
      },
      relabel: (login) => { relabelled.push(`${login.id}:${login.label}`) },
    },
    agents: {
      list: async () => agents.map((a) => ({ ...a })),
      accounts: async (agentId) => agentAccounts.get(agentId) ?? {},
      assign: async (agentId, login) => {
        agentAssigned.push([agentId, login.id])
        const agent = agents.find((a) => a.id === agentId)
        if (agent) agent.login = login.id
      },
    },
    providers: () => [provider('claude'), provider('codex')],
  })
  return { logins, book: () => book, folders, spaces, agents, agentAccounts, agentAssigned, assigned, relabelled, prepared, invalidated, signedIn }
}

const code = async (run: Promise<unknown>) => {
  try { await run } catch (err) { return err instanceof LoginError ? err.code : String(err) }
  return null
}

describe('the logins of a home', () => {
  let f: ReturnType<typeof fakes>
  let logins: Logins
  beforeEach(() => {
    f = fakes()
    logins = f.logins
  })

  it('has the home login alone at first, the default, on every space without a runtime of its own', async () => {
    const { logins: list, defaultId } = await logins.list()
    expect(defaultId).toBe(HOME_LOGIN_ID)
    expect(list).toEqual([{
      id: HOME_LOGIN_ID, label: 'My login', home: true, default: true, spaces: ['main', 'shop'], agents: ['juno'], removalProblem: "The home login can't be removed.",
      providers: { claude: { signedIn: false, account: null, agents: [], accountsAgree: true }, codex: { signedIn: false, account: null, agents: [], accountsAgree: true } },
    }])
  })

  it('says per provider whether the login is signed in, and whose account it is only when it is', async () => {
    f.signedIn.add('codex:home')
    const [home] = (await logins.list()).logins
    expect(home.providers).toEqual({
      claude: { signedIn: false, account: null, agents: [], accountsAgree: true },
      codex: { signedIn: true, account: { email: 'home@example.test', plan: 'max' }, agents: [], accountsAgree: true },
    })
  })

  it('shows per provider the accounts its agents report from their own folders, and whether they are one', async () => {
    f.agents.push({ id: 'nova', name: 'Nova', login: HOME_LOGIN_ID })
    f.agentAccounts.set('juno', { claude: { email: 'me@example.test', plan: 'max' }, codex: null })
    f.agentAccounts.set('nova', { claude: { email: 'me@example.test', plan: 'max' } })
    let [home] = (await logins.list()).logins
    expect(home.providers.claude).toEqual({
      signedIn: false, account: null, accountsAgree: true,
      agents: [{ id: 'juno', account: { email: 'me@example.test', plan: 'max' } }, { id: 'nova', account: { email: 'me@example.test', plan: 'max' } }],
    })
    expect(home.providers.codex).toEqual({ signedIn: false, account: null, agents: [], accountsAgree: true })
    f.agentAccounts.set('nova', { claude: { email: 'other@example.test', plan: 'pro' } })
    ;[home] = (await logins.list()).logins
    expect(home.providers.claude?.accountsAgree).toBe(false)
    // The login's own sign-in (a space not moved yet) counts as one of them.
    f.agentAccounts.delete('nova')
    f.signedIn.add('claude:home')
    ;[home] = (await logins.list()).logins
    expect(home.providers.claude).toMatchObject({ account: { email: 'home@example.test' }, accountsAgree: false })
  })

  it('creates a login: an id from its name, its folders, the isolated config of every provider, then the book', async () => {
    const made = await logins.create('  Work ')
    expect(made).toMatchObject({ id: 'work', label: 'Work', home: false, default: false, spaces: [], agents: [] })
    expect(f.folders.has('work')).toBe(true)
    expect(f.prepared).toEqual(['claude:work', 'codex:work'])
    expect(f.book().added).toEqual([{ id: 'work', label: 'Work' }])
    expect((await logins.catalog()).logins.map((l) => [l.id, l.configDirs.claude])).toEqual([['home', '/logins/home/claude'], ['work', '/logins/work/claude']])
  })

  it('refuses a name that is empty or taken, and leaves nothing behind', async () => {
    await logins.create('Work')
    expect(await code(logins.create(''))).toBe('INVALID_LABEL')
    expect(await code(logins.create('work'))).toBe('INVALID_LABEL')
    expect(await code(logins.create('my login'))).toBe('INVALID_LABEL')
    expect([...f.folders]).toEqual(['work'])
  })

  it('takes the folders away again when the isolated config cannot be written', async () => {
    const broken = createLogins({
      repository: { read: async () => f.book(), update: async () => { throw new Error('unreachable') } },
      folders: { configDirs: () => ({ claude: '', codex: '', qwen: '' }), create: (id) => { f.folders.add(id) }, remove: (id) => { f.folders.delete(id) } },
      spaces: { list: async () => [], assign: async () => {}, relabel: () => {} },
      agents: { list: async () => [], assign: async () => {}, accounts: async () => ({}) },
      providers: () => [{ id: 'claude', prepareFolderSet: () => { throw new Error('disk full') } } as unknown as AgentProvider],
    })
    await expect(broken.create('Work')).rejects.toThrow('disk full')
    expect(f.folders.size).toBe(0)
    expect(f.book().added).toEqual([])
  })

  it('renames a login, the home login too, and the spaces on it show the new name', async () => {
    await logins.create('Work')
    expect((await logins.rename('work', 'Office')).label).toBe('Office')
    expect((await logins.rename(HOME_LOGIN_ID, 'Private')).label).toBe('Private')
    expect(f.book().homeLabel).toBe('Private')
    expect(f.relabelled).toEqual(['work:Office', 'home:Private'])
    expect(await code(logins.rename('work', 'private'))).toBe('INVALID_LABEL')
    expect(await code(logins.rename('gone', 'X'))).toBe('NO_SUCH_LOGIN')
  })

  it('a new default is for new spaces: the spaces that named none keep the login they ran on', async () => {
    await logins.create('Work')
    const made = await logins.setDefault('work')
    expect(made.default).toBe(true)
    expect(f.book().defaultId).toBe('work')
    // The agent's own runtime keeps its folders and gets no login.
    expect(f.assigned).toEqual([['main', 'home'], ['shop', 'home']])
    expect(await code(logins.setDefault('gone'))).toBe('NO_SUCH_LOGIN')
  })

  it('removes a login no space uses, with its folders; never the home login, the default or one in use', async () => {
    await logins.create('Work')
    await logins.create('Private')
    expect(await code(logins.remove(HOME_LOGIN_ID))).toBe('HOME_LOGIN')
    await logins.assignSpace('shop', 'work')
    expect(await code(logins.remove('work'))).toBe('LOGIN_IN_USE')
    await logins.setDefault('private')
    expect(await code(logins.remove('private'))).toBe('LOGIN_IS_DEFAULT')
    await logins.setDefault(HOME_LOGIN_ID)
    await logins.assignSpace('shop', HOME_LOGIN_ID)
    await logins.assignSpace('main', HOME_LOGIN_ID)
    await logins.remove('private')
    expect(f.book().added.map((r) => r.id)).toEqual(['work'])
    expect(f.folders.has('private')).toBe(false)
    expect(f.invalidated).toEqual(['claude:private', 'codex:private'])
    expect(await code(logins.remove('gone'))).toBe('NO_SUCH_LOGIN')
  })

  it("gives a space a login, but not one whose agent keeps its own sign-ins, and not one that isn't there", async () => {
    await logins.create('Work')
    expect((await logins.assignSpace('shop', 'work')).id).toBe('work')
    expect(f.assigned).toEqual([['shop', 'work']])
    expect((await logins.list()).logins.find((l) => l.id === 'work')?.spaces).toEqual(['shop'])
    expect(await code(logins.assignSpace('agent', 'work'))).toBe('OWN_RUNTIME')
    expect(await code(logins.assignSpace('shop', 'gone'))).toBe('NO_SUCH_LOGIN')
    expect(await code(logins.assignSpace('gone', 'work'))).toBe('NO_SUCH_SPACE')
  })

  it('gives an agent a login: the subscription its own folders sign in to; never to an agent without a runtime of its own', async () => {
    await logins.create('Work')
    expect((await logins.assignAgent('juno', 'work')).id).toBe('work')
    expect(f.agentAssigned).toEqual([['juno', 'work']])
    expect((await logins.list()).logins.find((l) => l.id === 'work')?.agents).toEqual(['juno'])
    expect(await code(logins.assignAgent('juno', 'gone'))).toBe('NO_SUCH_LOGIN')
    expect(await code(logins.assignAgent('ghost', 'work'))).toBe('NO_SUCH_AGENT')
    expect(await code(logins.assignAgent('old', 'work'))).toBe('NO_OWN_RUNTIME')
    expect(f.agentAssigned).toHaveLength(1)
  })

  it('refuses to remove a login an agent runs on, and says so in the view', async () => {
    await logins.create('Work')
    await logins.assignAgent('juno', 'work')
    expect(await code(logins.remove('work'))).toBe('LOGIN_IN_USE')
    expect((await logins.list()).logins.find((l) => l.id === 'work')?.removalProblem).toBe('To remove it, give its agents another login first.')
    await logins.assignAgent('juno', HOME_LOGIN_ID)
    await logins.remove('work')
    expect(f.book().added).toEqual([])
  })
})
