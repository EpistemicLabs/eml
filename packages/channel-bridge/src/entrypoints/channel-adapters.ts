import type { ChannelAdapter, ThreadAdapter } from '@engramprotocol/channel-bridge-sdk'
import { gmailChannel } from '@engramprotocol/plugin-gmail-channel'
import { slackChannel } from '@engramprotocol/plugin-slack-channel'
import { whatsappChannel } from '@engramprotocol/plugin-whatsapp-channel'

/** The channel parts of the official plugins, one per account type the accounts file may name. */
export const channelAdapters: readonly ChannelAdapter[] = [gmailChannel]

/** The channel parts whose channel pushes messages of threads. */
export const threadAdapters: readonly ThreadAdapter[] = [slackChannel, whatsappChannel]

/** The adapter for an accounts file `type`, or null for a type no plugin serves. */
export function adapterFor(type: string): ChannelAdapter | null {
  return channelAdapters.find((adapter) => adapter.type === type) ?? null
}

export function threadAdapterFor(type: string): ThreadAdapter | null {
  return threadAdapters.find((adapter) => adapter.type === type) ?? null
}
