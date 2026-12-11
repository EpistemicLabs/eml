import { describe, it, expect } from 'vitest'
import { decodeText, fileLine, formatMessage, mentionedUserIds, permalinkOf } from '../src/mrkdwn'
import { sentMessage } from '../../../../cockpit/host/src/domain/sent-thread'

// Slack's message text format, decoded for an agent. Every name and id is a placeholder.

const names: Record<string, string> = { U1: 'Anna Example', U2: 'Ben Example' }
const nameOf = (id: string) => names[id]

describe('mentionedUserIds', () => {
  it('lists each mentioned user once, in order, and nothing from escaped text', () => {
    expect(mentionedUserIds('hi <@U1> and <@U2|ben>, again <@U1>')).toEqual(['U1', 'U2'])
    expect(mentionedUserIds('&lt;@U1&gt; is only text')).toEqual([])
    expect(mentionedUserIds('<#C1|general> <!here> <https://x.example>')).toEqual([])
  })
})

describe('decodeText', () => {
  it('names a mentioned user, and leaves an unknown id as the id', () => {
    expect(decodeText('hi <@U1>', nameOf)).toBe('hi @Anna Example (U1)')
    expect(decodeText('hi <@U9>', nameOf)).toBe('hi @U9')
    expect(decodeText('hi <@U1|anna>', nameOf)).toBe('hi @Anna Example (U1)')
  })

  it('decodes channels, special mentions and user groups', () => {
    expect(decodeText('see <#C1|general> and <#C2>', nameOf)).toBe('see #general and #C2')
    expect(decodeText('<!here> <!channel> <!everyone>', nameOf)).toBe('@here @channel @everyone')
    expect(decodeText('ping <!subteam^S1|@designers> and <!subteam^S2>', nameOf)).toBe('ping @designers and @S2')
  })

  it('decodes links to their label and address', () => {
    expect(decodeText('<https://docs.example/a|the docs> and <https://docs.example/b>', nameOf)).toBe('the docs (https://docs.example/a) and https://docs.example/b')
    expect(decodeText('<mailto:anna@example.com|Anna>', nameOf)).toBe('Anna (mailto:anna@example.com)')
  })

  it('decodes the entities last, so escaped text never becomes a mention', () => {
    expect(decodeText('a &amp; b &lt;c&gt;', nameOf)).toBe('a & b <c>')
    expect(decodeText('&lt;@U1&gt;', nameOf)).toBe('<@U1>')
    expect(decodeText('&amp;lt;', nameOf)).toBe('&lt;')
    expect(decodeText('<https://x.example/?a=1&amp;b=2|a &amp; b>', nameOf)).toBe('a & b (https://x.example/?a=1&b=2)')
  })

  it('leaves inline formatting alone', () => {
    expect(decodeText('*bold* _it_ ~gone~ `code`\n> quote', nameOf)).toBe('*bold* _it_ ~gone~ `code`\n> quote')
  })
})

describe('formatMessage', () => {
  it('shows a plain message with its time, author and ts', () => {
    const text = formatMessage({ user: 'U1', text: 'hello <@U2>', ts: '1764504000.000100' }, nameOf)
    expect(text).toBe('[2025-11-30 12:00 UTC] Anna Example (U1) ts=1764504000.000100\nhello @Ben Example (U2)')
  })

  it('shows a thread parent with its reply count, and a reply with its thread', () => {
    expect(formatMessage({ user: 'U1', text: 'q', ts: '1764504000.000100', thread_ts: '1764504000.000100', reply_count: 3 }, nameOf))
      .toBe('[2025-11-30 12:00 UTC] Anna Example (U1) ts=1764504000.000100 thread_ts=1764504000.000100 replies=3\nq')
    expect(formatMessage({ user: 'U2', text: 'a', ts: '1764504060.000200', thread_ts: '1764504000.000100' }, nameOf))
      .toBe('[2025-11-30 12:01 UTC] Ben Example (U2) ts=1764504060.000200 thread_ts=1764504000.000100\na')
  })

  it('names a bot message by its bot name, and an unknown author by its id', () => {
    expect(formatMessage({ bot_id: 'B1', username: 'Deploys', text: 'done', ts: '1764504000.000100' }, nameOf)).toContain('Deploys (bot B1)')
    expect(formatMessage({ user: 'U9', text: 'x', ts: '1764504000.000100' }, nameOf)).toContain('] U9 ts=')
  })

  it('lists a shared file by name and permalink, never its content', () => {
    const text = formatMessage({ user: 'U1', text: 'here', ts: '1764504000.000100', files: [{ name: 'plan.pdf', permalink: 'https://team.slack.com/files/U1/F1/plan.pdf', url_private: 'https://files.slack.com/secret' }] }, nameOf)
    expect(text).toContain('[file: plan.pdf https://team.slack.com/files/U1/F1/plan.pdf]')
    expect(text).not.toContain('files.slack.com')
  })

  it('names a file with its id, type and size, so it can be downloaded, and never its private addresses', () => {
    const file = {
      id: 'F0123ABCD', name: 'plan.pdf', mimetype: 'application/pdf', size: 48213, permalink: 'https://team.slack.com/files/U1/F0123ABCD/plan.pdf',
      url_private: 'https://files.slack.com/files-pri/T1-F0123ABCD/plan.pdf', url_private_download: 'https://files.slack.com/files-pri/T1-F0123ABCD/download/plan.pdf',
    }
    const text = formatMessage({ user: 'U1', text: 'here', ts: '1764504000.000100', files: [file] }, nameOf)
    expect(text).toContain('[file: plan.pdf id=F0123ABCD type=application/pdf size=48213 https://team.slack.com/files/U1/F0123ABCD/plan.pdf]')
    expect(text).not.toContain('files-pri')
  })

  it('leaves out the parts Slack did not send', () => {
    expect(fileLine({ id: 'F1', name: 'notes.txt' })).toBe('[file: notes.txt id=F1]')
    expect(fileLine({ title: 'Notes', size: 0 })).toBe('[file: Notes size=0]')
    expect(fileLine({})).toBe('[file: unnamed]')
  })

  it('shows a file of another organisation that Slack only names by its id as a stub', () => {
    expect(fileLine({ id: 'F0123ABCD', file_access: 'check_file_info' })).toBe('[file: id=F0123ABCD (details on download)]')
  })
})

describe('permalinkOf', () => {
  it('drops any run of trailing slashes from the workspace url, also a very long one, without slowing down', () => {
    const started = Date.now()
    expect(permalinkOf(`https://team.slack.com${'/'.repeat(50000)}`, 'C1', '1764480000.000100')).toBe('https://team.slack.com/archives/C1/p1764480000000100')
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('links a message, and a reply in its thread', () => {
    expect(permalinkOf('https://team.slack.com/', 'C1', '1764480000.000100')).toBe('https://team.slack.com/archives/C1/p1764480000000100')
    expect(permalinkOf('https://team.slack.com', 'D1', '1764480009.000100', '1764480000.000100')).toBe('https://team.slack.com/archives/D1/p1764480009000100?thread_ts=1764480000.000100&cid=D1')
  })

  it('makes links the cockpit reads as sent messages', () => {
    const answer = (channel: string, ts: string, link: string) => JSON.stringify({ message_link: link, message_context: { message_ts: ts, channel_id: channel } })
    const message = sentMessage(answer('C1', '1764480000.000100', permalinkOf('https://team.slack.com/', 'C1', '1764480000.000100')))
    expect(message).toEqual({ channelId: 'C1', ts: '1764480000.000100', threadTs: '1764480000.000100', url: 'https://team.slack.com/archives/C1/p1764480000000100' })
    const reply = sentMessage(answer('D1', '1764480009.000100', permalinkOf('https://team.slack.com/', 'D1', '1764480009.000100', '1764480000.000100')))
    expect(reply).toMatchObject({ channelId: 'D1', ts: '1764480009.000100', threadTs: '1764480000.000100' })
    expect(reply?.url).not.toBeNull()
  })
})
