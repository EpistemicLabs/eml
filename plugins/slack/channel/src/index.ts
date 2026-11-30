import { z } from 'zod'
import { defineThreadAdapter } from '@engramprotocol/channel-bridge-sdk'
import { SlackAccount } from './slack-account'

export { SlackAccount } from './slack-account'
export type { SlackAccountOptions } from './slack-account'

const slackConfigSchema = z.object({ type: z.literal('slack'), tokensFile: z.string().min(1) })

/** A Slack workspace, read with the user's own app: a user token without any write scope, and an app token for the connection. */
export const slackChannel = defineThreadAdapter({
  type: 'slack',
  configSchema: slackConfigSchema,
  createThreads: (config, { accountId, spaces }) => new SlackAccount({ accountId, spaces, tokensFile: config.tokensFile }),
})
