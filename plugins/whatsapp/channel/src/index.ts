import { z } from 'zod'
import { defineThreadAdapter } from '@engramprotocol/channel-bridge-sdk'
import { BaileysSocket } from './baileys-socket'
import { WhatsAppAccount } from './whatsapp-account'

export { WhatsAppAccount } from './whatsapp-account'
export type { WhatsAppSocket } from './whatsapp-socket'

/** An account entry names no secret: the device's keys are linked in Settings and kept in the bridge's database. */
const whatsappConfigSchema = z.looseObject({ type: z.literal('whatsapp') })

/** A WhatsApp number, linked as a device of the user's phone. */
export const whatsappChannel = defineThreadAdapter({
  type: 'whatsapp',
  configSchema: whatsappConfigSchema,
  createThreads: (_config, { accountId, spaces, state }) => new WhatsAppAccount({ accountId, spaces, state, socket: new BaileysSocket() }),
})
