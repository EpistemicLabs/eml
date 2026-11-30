/** A message an agent sent into a thread, as the send tool's answer names it. */
export interface SentMessage {
  channelId: string
  /** The message it sent. */
  ts: string
  /** The thread it is in; the message itself when it starts one. */
  threadTs: string
  /** Where a person opens it. */
  url: string | null
}

const SLACK_SEND = /^mcp__.+__slack_send_message$/
const CHANNEL = /^[A-Z0-9]{2,40}$/
const TS = /^\d{10}\.\d{6}$/

/** The tools whose answer names a message sent to a chat channel: Slack's MCP server, under whatever name it runs. */
export const isThreadSend = (toolName: string): boolean => SLACK_SEND.test(toolName)

/**
 * What the send tool answered: `{ message_link, message_context: { message_ts, channel_id } }`. The link carries the
 * thread for a reply. Anything else is no sent message: nothing is guessed.
 */
export function sentMessage(output: string): SentMessage | null {
  let answer: { message_link?: unknown; message_context?: { message_ts?: unknown; channel_id?: unknown } } | null
  try {
    answer = JSON.parse(output) as typeof answer
  } catch {
    return null
  }
  const ts = answer?.message_context?.message_ts
  const channelId = answer?.message_context?.channel_id
  if (typeof ts !== 'string' || !TS.test(ts) || typeof channelId !== 'string' || !CHANNEL.test(channelId)) return null
  const link = answer?.message_link
  const url = typeof link === 'string' && URL.canParse(link) ? new URL(link) : null
  const inThread = url?.searchParams.get('thread_ts') ?? null
  const slack = url?.protocol === 'https:' && url.hostname.endsWith('.slack.com')
  return { channelId, ts, threadTs: inThread !== null && TS.test(inThread) ? inThread : ts, url: slack ? url.href : null }
}

/** An answer in one of a task's threads, as the bridge keeps it. `shown`: a read showed it before. */
export interface ThreadAnswer {
  id: string
  sender: { kind: string; name: string }
  text: string
  receivedAt: string
  shown: boolean
}

/** A thread linked to a task. */
export interface LinkedThread {
  accountId: string
  channelId: string
  threadTs: string
  url: string | null
  linkedAt: string
  endedAt: string | null
}
