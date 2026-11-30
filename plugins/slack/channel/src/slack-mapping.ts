import { z } from 'zod'
import type { SenderKind } from '@engramprotocol/channel-bridge-sdk'

export const slackMessageSchema = z.looseObject({
  ts: z.string(),
  thread_ts: z.string().optional(),
  user: z.string().optional(),
  bot_id: z.string().optional(),
  subtype: z.string().optional(),
  text: z.string().nullish().transform((text) => text ?? ''),
  files: z.array(z.looseObject({ name: z.string().nullish(), permalink: z.string().optional() })).nullish().transform((files) => files ?? []),
})
export type SlackMessage = z.infer<typeof slackMessageSchema>

export const slackUserSchema = z.looseObject({
  id: z.string(),
  team_id: z.string().optional(),
  name: z.string().optional(),
  is_bot: z.boolean().optional(),
  is_restricted: z.boolean().optional(),
  is_ultra_restricted: z.boolean().optional(),
  is_stranger: z.boolean().optional(),
  profile: z.looseObject({ real_name: z.string().optional() }).optional(),
})
export type SlackUser = z.infer<typeof slackUserSchema>

/** Subtypes that are a new message someone wrote. An edit or a deletion names its author elsewhere and is none. */
const NEW_MESSAGE_SUBTYPES: ReadonlySet<string> = new Set(['file_share', 'thread_broadcast', 'me_message', 'bot_message'])

/** The message is a new answer in a thread: not the thread's first message, an edit, a deletion or a notice. */
export function isAnswer(message: SlackMessage): message is SlackMessage & { thread_ts: string } {
  if (message.thread_ts === undefined || message.thread_ts === message.ts) return false
  return message.subtype === undefined || NEW_MESSAGE_SUBTYPES.has(message.subtype)
}

/** Who the user is to this workspace. Another company's is told by its team, whatever else its profile says. */
export function senderKind(user: SlackUser, self: { userId: string; teamId: string }): SenderKind {
  if (user.id === self.userId) return 'self'
  if (user.is_stranger === true || (user.team_id !== undefined && user.team_id !== self.teamId)) return 'external'
  if (user.is_bot === true) return 'bot'
  if (user.is_restricted === true || user.is_ultra_restricted === true) return 'guest'
  return user.team_id === self.teamId ? 'member' : 'unknown'
}

/** The text, and the name and link of each file. A file's content is not fetched. */
export function textOf(message: SlackMessage): string {
  return [message.text, ...message.files.map((file) => `[file: ${file.name ?? 'without a name'}${file.permalink ? ` ${file.permalink}` : ''}]`)].filter((part) => part !== '').join('\n')
}
