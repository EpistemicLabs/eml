import * as fs from 'node:fs'
import * as path from 'node:path'
import { HOME_LOGIN_ID } from '../domain/login.js'
import { HOME_LOGIN_LABEL, readCockpitConfig, updateCockpitConfig, type CockpitConfig } from '../config.js'
import { LOGINS_DIR, loginConfigDirs } from '../paths.js'
import type { BrainSpaces } from '../brain-space.js'
import type { LoginBook, LoginFolders, LoginRepository, LoginSpaces } from '../application/logins.js'

/** The logins in the cockpit config (config.ts): `logins`, `homeLoginLabel`, `defaultLogin`. */
export const configLoginRepository: LoginRepository = {
  async read() {
    return bookOf(await readCockpitConfig())
  },
  async update(change) {
    let written: LoginBook | null = null
    await updateCockpitConfig((config) => {
      if (!config) throw new Error('no cockpit config')
      const book = change(bookOf(config))
      written = book
      const next: CockpitConfig = { ...config }
      delete next.logins
      delete next.homeLoginLabel
      delete next.defaultLogin
      return {
        ...next,
        ...(book.added.length ? { logins: book.added } : {}),
        ...(book.homeLabel !== HOME_LOGIN_LABEL ? { homeLoginLabel: book.homeLabel } : {}),
        ...(book.defaultId !== HOME_LOGIN_ID ? { defaultLogin: book.defaultId } : {}),
      }
    })
    if (!written) throw new Error('no cockpit config')
    return written
  },
}

export function bookOf(config: CockpitConfig | null): LoginBook {
  return {
    homeLabel: config?.homeLoginLabel ?? HOME_LOGIN_LABEL,
    added: config?.logins ?? [],
    defaultId: config?.defaultLogin ?? HOME_LOGIN_ID,
  }
}

/** A login's folders under logins/<id>/; the home login's are the home's own and are never made or removed here. */
export const diskLoginFolders: LoginFolders = {
  configDirs: loginConfigDirs,
  create(id) {
    if (id === HOME_LOGIN_ID) return
    fs.mkdirSync(path.join(LOGINS_DIR, id), { recursive: true, mode: 0o700 })
    fs.chmodSync(path.join(LOGINS_DIR, id), 0o700)
    for (const dir of Object.values(loginConfigDirs(id))) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  },
  remove(id) {
    if (id === HOME_LOGIN_ID) return
    fs.rmSync(path.join(LOGINS_DIR, id), { recursive: true, force: true })
  },
}

/** The login each space names, as the cockpit config keeps it (`mainLogin`, `spaces[].login`). */
export function namedLogin(config: CockpitConfig | null, space: { main: boolean; token: string }): string | null {
  if (space.main) return config?.mainLogin ?? null
  return config?.spaces?.find((s) => s.token === space.token)?.login ?? null
}

/** The brain spaces as the logins see them; `spaces` is asked on each call, so the logins can exist before the spaces open. */
export function brainSpaceLogins(spacesNow: () => BrainSpaces): LoginSpaces {
  return {
    async list() {
      const spaces = spacesNow()
      const config = await readCockpitConfig()
      return spaces.list().map((space) => ({ id: space.id, name: space.name, named: namedLogin(config, space), ownRuntime: space.runtime !== null }))
    },
    async assign(spaceId, login) {
      const space = spacesNow().get(spaceId)
      if (!space) throw new Error('no such space')
      await spacesNow().assignLogin(space, login)
    },
    relabel(login) {
      for (const space of spacesNow().list()) if (space.login.id === login.id) space.login = login
    },
  }
}
