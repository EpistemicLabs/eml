import { HOME_LOGIN_ID } from './domain/login.js'
import { HOME_LOGIN_LABEL, readCockpitConfig, updateCockpitConfig, type CockpitConfig } from './config.js'
import type { LoginBook, LoginRepository } from './application/logins.js'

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
