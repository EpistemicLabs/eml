/**
 * Slack's message text, made readable for an agent. Pure: no I/O. Slack writes mentions, channels and
 * links as <...> tokens and escapes & < > as entities; formatting marks (*bold*, _italic_, `code`)
 * are left as they are, since an agent reads them as they stand.
 */

/** The parts of a Slack message the tools show. */
export interface SlackMessage {
  user?: string
  bot_id?: string
  username?: string
  text?: string
  ts: string
  thread_ts?: string
  reply_count?: number
  files?: SlackFile[]
}

/** The parts of a file on a message that the tools show; never its private addresses. */
export interface SlackFile {
  id?: string
  name?: string
  title?: string
  mimetype?: string
  size?: number
  permalink?: string
  /** `check_file_info` on a file of another organisation that Slack names only by its id. */
  file_access?: string
}

/** Looks up the display name of a user id; undefined where it is not known. */
export type NameOf = (userId: string) => string | undefined

const MENTION = /<@([UW][A-Z0-9]+)/g

/** The users a text mentions, once each, in order. Escaped text (&lt;@U1&gt;) mentions nobody. */
export function mentionedUserIds(text: string): string[] {
  return [...new Set([...text.matchAll(MENTION)].map((match) => match[1]))]
}

const entities = (text: string): string => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/** One <...> token: what is inside the brackets. */
function decodeToken(inner: string, nameOf: NameOf): string {
  const [head, ...rest] = inner.split('|')
  const label = rest.length > 0 ? rest.join('|') : undefined
  if (head.startsWith('@')) {
    const id = head.slice(1)
    const name = nameOf(id)
    return name ? `@${name} (${id})` : `@${id}`
  }
  if (head.startsWith('#')) return `#${label ? entities(label) : head.slice(1)}`
  if (head.startsWith('!subteam^')) return label ? entities(label) : `@${head.slice('!subteam^'.length)}`
  if (head.startsWith('!')) {
    const kind = head.slice(1)
    if (kind === 'here' || kind === 'channel' || kind === 'everyone') return `@${kind}`
    return label ? entities(label) : `@${kind.split('^')[0]}`
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(head)) return label ? `${entities(label)} (${entities(head)})` : entities(head)
  return `<${entities(inner)}>`
}

/**
 * Message text as plain text: users, channels, groups, special mentions and links decoded, then the
 * entities. The entities come last so that escaped text (&lt;@U1&gt;) stays text and never turns into
 * a mention.
 */
export function decodeText(text: string, nameOf: NameOf): string {
  const out: string[] = []
  let last = 0
  for (const match of text.matchAll(/<([^<>]*)>/g)) {
    out.push(entities(text.slice(last, match.index)), decodeToken(match[1], nameOf))
    last = match.index + match[0].length
  }
  out.push(entities(text.slice(last)))
  return out.join('')
}

/** A Slack timestamp as UTC time to the minute. */
export function utcTime(ts: string): string {
  return `${new Date(Number(ts) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

const authorOf = (message: SlackMessage, nameOf: NameOf): string => {
  if (message.user) {
    const name = nameOf(message.user)
    return name ? `${name} (${message.user})` : message.user
  }
  if (message.bot_id) return `${message.username ?? 'bot'} (bot ${message.bot_id})`
  return message.username ?? 'unknown'
}

/** One message as a block: time, author, ids, the decoded text and its files (named, never fetched here). */
export function formatMessage(message: SlackMessage, nameOf: NameOf): string {
  const head = [`[${utcTime(message.ts)}] ${authorOf(message, nameOf)} ts=${message.ts}`]
  if (message.thread_ts) head.push(`thread_ts=${message.thread_ts}`)
  if (message.reply_count) head.push(`replies=${message.reply_count}`)
  const lines = [head.join(' '), decodeText(message.text ?? '', nameOf)]
  for (const file of message.files ?? []) lines.push(fileLine(file))
  return lines.join('\n')
}

/**
 * One file as a line: its name, the id slack_download_file takes, its type, size and permalink, each left out when
 * Slack did not send it. A file of another organisation that Slack names only by its id is a stub.
 */
export function fileLine(file: SlackFile): string {
  if (file.file_access === 'check_file_info' && file.id) return `[file: id=${file.id} (details on download)]`
  const parts = [
    file.name ?? file.title ?? 'unnamed',
    file.id ? `id=${file.id}` : null,
    file.mimetype ? `type=${file.mimetype}` : null,
    file.size !== undefined ? `size=${file.size}` : null,
    file.permalink ?? null,
  ]
  return `[file: ${parts.filter((part) => part !== null).join(' ')}]`
}

/** Where a person opens a message; a reply names its thread the way Slack's own links do. */
export function permalinkOf(workspaceUrl: string, channelId: string, ts: string, threadTs?: string): string {
  let end = workspaceUrl.length
  while (end > 0 && workspaceUrl[end - 1] === '/') end--
  const link = `${workspaceUrl.slice(0, end)}/archives/${channelId}/p${ts.replace('.', '')}`
  return threadTs ? `${link}?thread_ts=${threadTs}&cid=${channelId}` : link
}
