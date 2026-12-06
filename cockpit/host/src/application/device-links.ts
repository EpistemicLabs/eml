import type { Connection } from '../domain/space-plugins.js'
import type { BridgeOff, BridgeRefusal } from './chat-bridge.js'

/** How far a chat account's link to the user's phone is (the bridge's LinkStatus). */
export type LinkState = 'unlinked' | 'linking' | 'connecting' | 'connected' | 'logged_out' | 'replaced'

/** `qr` and `pairingCode` only while linking; `phone` once linked. */
export interface LinkStatus {
  state: LinkState
  qr?: string
  pairingCode?: string
  phone?: string
}

/** A link as the sign-in list shows it: never a code to link with. */
export type LinkView = Pick<LinkStatus, 'state' | 'phone'>

export interface LinkAnswer { kind: 'link'; status: LinkStatus }

/** The bridge's side of linking (POST|GET /v1/accounts/<id>/link, /unlink, GET /v1/accounts). */
export interface DeviceLinkBridge {
  /** Each account's link; null while the bridge does not run or cannot be read. */
  accounts(): Promise<Array<{ accountId: string; link: LinkView | null }> | null>
  linkStatus(accountId: string): Promise<LinkAnswer | BridgeRefusal | BridgeOff>
  startLink(accountId: string, method: 'qr' | 'code', phoneNumber?: string): Promise<LinkAnswer | BridgeRefusal | BridgeOff>
  unlinkAccount(accountId: string): Promise<{ kind: 'unlinked' } | BridgeRefusal | BridgeOff>
}

export interface DeviceLinksDeps {
  bridge: DeviceLinkBridge
  /** The device-link sign-ins (their account id is theirs, or the id they keep from before). */
  connections(): Promise<Connection[]>
  /** The phone ended the link: the user links it again (Settings shows Link again); linked again, it is fine. */
  setSignInNeeded(connectionId: string, needed: boolean): Promise<void>
  log(line: string): void
}

/**
 * The links of the device-link sign-ins as the bridge last told them, read with the 30-second round of the new
 * contacts. A link the phone ended marks its sign-in as one to sign in again; a link that is back clears that.
 */
export class DeviceLinks {
  private readonly links = new Map<string, LinkView>()

  constructor(private readonly deps: DeviceLinksDeps) {}

  async poll(): Promise<void> {
    const accounts = await this.deps.bridge.accounts().catch(() => null)
    if (accounts === null) return
    this.links.clear()
    for (const account of accounts) if (account.link) this.links.set(account.accountId, account.link)
    for (const connection of await this.deps.connections()) {
      const link = this.links.get(connection.accountId ?? connection.id)
      if (!link) continue
      const needed = link.state === 'logged_out'
      if (needed === (connection.signInNeeded ?? false) || (!needed && link.state !== 'connected')) continue
      await this.deps.setSignInNeeded(connection.id, needed)
      this.deps.log(`[plugins] ${connection.id}: ${needed ? 'the phone ended the WhatsApp link' : 'linked again'}`)
    }
  }

  known(accountId: string): LinkView | null {
    return this.links.get(accountId) ?? null
  }

  status(accountId: string) {
    return this.deps.bridge.linkStatus(accountId)
  }

  start(accountId: string, method: 'qr' | 'code', phoneNumber?: string) {
    return this.deps.bridge.startLink(accountId, method, phoneNumber)
  }

  unlink(accountId: string) {
    return this.deps.bridge.unlinkAccount(accountId)
  }
}
