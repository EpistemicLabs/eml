import * as fs from 'node:fs'
import * as path from 'node:path'
import { HOME_LOGIN_ID } from '../domain/login.js'
import { LOGINS_DIR, loginConfigDirs } from '../paths.js'
import type { LoginFolders } from '../application/logins.js'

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

/** Whether a login is there: the home login always, another while its folders are (removing a login removes them). */
export function isLoginPresent(id: string): boolean {
  return id === HOME_LOGIN_ID || fs.existsSync(path.join(LOGINS_DIR, id))
}
