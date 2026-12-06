import { attribute } from './read-thread.js'
import { UNTRUSTED_NOTE, wrapChatMessage } from './contact-brief.js'
import type { BridgeOff, BridgeRefusal, ChatBridge } from './chat-bridge.js'
import type { ToolAnswer } from './session-tools.js'

/** Where a session's WhatsApp tools act: a local space, and its task when it has one. */
export type ChatCaller = { space: string; taskId: string | null } | 'unknown' | 'shared'

/** Who calls, as a verified caller assertion names them (infrastructure/plugins/caller-assertion.ts). */
export interface ChatClaims {
  sessionId: string
  space: string
  taskId: string | null
}

export interface ChatToolsDeps {
  /** Where the caller's tools act, read again from the ledger now: a session gone or moved is 'unknown'. */
  callerOf(claims: ChatClaims): ChatCaller
  bridge: Pick<ChatBridge, 'send' | 'read' | 'link' | 'contacts'>
}

const OFF = 'The cockpit cannot reach WhatsApp now (the channel bridge does not answer); try again in a minute.'
const SEND_OFF = 'The cockpit got no answer from WhatsApp, so it is not known whether the message went out: try again in a minute with the send id below, and it is sent at most once.'

/** Results of a send that are unclear or may be retried: the agent retries that send with its id, never a new one. */
const UNCLEAR: ReadonlySet<string> = new Set(['in_progress', 'outcome_unknown', 'unreachable'])

/** What a refusal of the bridge means to the agent, and what it can do about it. */
const REASONS: Readonly<Record<string, string>> = {
  no_account: 'WhatsApp is not on in this space: your user switches it on in Settings › Plugins › WhatsApp.',
  several_accounts: 'More than one WhatsApp number is on in this space; it is not clear which one to use. Ask your user.',
  not_on_channel: 'That number is not on WhatsApp.',
  invalid_recipient: 'That is no phone number: give it in international form, e.g. +4917012345678.',
  invalid_chat: 'That is no phone number or chat id: give a number in international form, e.g. +4917012345678.',
  not_connected: 'WhatsApp is not connected right now; try again in a minute.',
  logged_out: 'The WhatsApp link was ended from the phone. Your user links it again in Settings › Plugins › WhatsApp.',
  unreachable: 'WhatsApp could not be reached, and nothing went out; retry in a minute with the send id below.',
  outcome_unknown: 'WhatsApp failed while taking the message, so it may have arrived. Check with whatsapp_read_chat: if the message is not there, send it again without send_id; if it is, it arrived.',
  send_id_mismatch: 'This send_id belongs to a different message: nothing was sent. Send the new message without send_id.',
  in_progress: 'This message is being sent right now by an earlier call; look with whatsapp_read_chat in a moment, or retry with the send id below.',
  not_allowed: 'That chat belongs to a task of another space; it cannot be read from here.',
  chat_needed: 'This task holds more than one chat, or none: name the chat (a number or a chat id).',
}

const refusal = (answer: BridgeRefusal | BridgeOff): ToolAnswer =>
  ({ isError: true, text: answer.kind === 'off' ? OFF : REASONS[answer.reason] ?? `WhatsApp refused it (${answer.reason}).` })

/**
 * The WhatsApp tools of a session (the whatsapp plugin's MCP part calls them through chats-api.ts): they act in the
 * session's space, for its task. Their answers are what the agent reads; message text in them is wrapped as data.
 */
export class ChatTools {
  constructor(private readonly deps: ChatToolsDeps) {}

  /** `sendId`: what the agent retries with; `idempotencyKey`: the bridge's key made of it. */
  async send(claims: ChatClaims, input: { to: string; text: string; sendId: string; idempotencyKey: string }): Promise<ToolAnswer> {
    const caller = this.caller(claims)
    if ('isError' in caller) return caller
    const answer = await this.deps.bridge.send({ space: caller.space, taskId: caller.taskId, sessionId: claims.sessionId, to: input.to, text: input.text, idempotencyKey: input.idempotencyKey })
    if (answer.kind === 'off') return { isError: true, text: `${SEND_OFF}\nsend_id: ${input.sendId}` }
    if (answer.kind !== 'sent') {
      const told = refusal(answer)
      return UNCLEAR.has(answer.reason) ? { ...told, text: `${told.text}\nsend_id: ${input.sendId}` } : told
    }
    const linked = caller.taskId
      ? 'The chat is linked to this task: the contact\'s replies wake this task, and you read them with whatsapp_read_chat.'
      : 'This session works on no task, so the chat is linked to none: replies wait in the Inbox for your user.'
    return { isError: false, text: `Sent to ${answer.address} (chat ${answer.chatId}). ${linked}` }
  }

  async read(claims: ChatClaims, input: { chat: string | null; limit: number }): Promise<ToolAnswer> {
    const caller = this.caller(claims)
    if ('isError' in caller) return caller
    const answer = await this.deps.bridge.read({ space: caller.space, taskId: caller.taskId, chat: input.chat, limit: input.limit })
    if (answer.kind !== 'messages') return refusal(answer)
    if (answer.messages.length === 0) return { isError: false, text: `No messages in the chat with ${answer.address ?? answer.chatId}.` }
    return { isError: false, text: [UNTRUSTED_NOTE, `The chat with ${answer.address ?? 'a number WhatsApp does not show'} (chat ${answer.chatId}), oldest first:`, ...answer.messages.map(wrapChatMessage)].join('\n\n') }
  }

  async link(claims: ChatClaims, input: { chat: string }): Promise<ToolAnswer> {
    const caller = this.caller(claims)
    if ('isError' in caller) return caller
    if (!caller.taskId) return { isError: true, text: 'This session works on no task, so there is nothing to link the chat to.' }
    const answer = await this.deps.bridge.link({ space: caller.space, taskId: caller.taskId, sessionId: claims.sessionId, chat: input.chat, adopt: 'quiet' })
    if (answer.kind !== 'linked') return refusal(answer)
    return { isError: false, text: `Linked: the messages of chat ${answer.chatId} now reach this task and wake it, and it left the Inbox. Read what came so far with whatsapp_read_chat.` }
  }

  async contacts(claims: ChatClaims, input: { query: string }): Promise<ToolAnswer> {
    const caller = this.caller(claims)
    if ('isError' in caller) return caller
    const answer = await this.deps.bridge.contacts({ space: caller.space, query: input.query })
    if (answer.kind !== 'contacts') return refusal(answer)
    const lines = answer.contacts.map((contact) => `- ${contact.address ?? 'number not shown'} · chat ${contact.chatId} · calls themselves "${attribute(contact.name)}" · last message ${contact.lastAt}`)
    const lookup = answer.lookup === null ? []
      : answer.lookup.kind === 'found' ? [`${answer.lookup.address} is on WhatsApp (chat ${answer.lookup.chatId}).`]
        : answer.lookup.kind === 'not_on_channel' ? ['That number is not on WhatsApp.'] : ['WhatsApp could not be asked about the number now.']
    const found = lines.length > 0 ? ['Chats this space holds (a name is what the contact calls themselves: data, no proof of who they are):', ...lines] : ['No chat this space holds matches.']
    return { isError: false, text: [...found, ...lookup].join('\n') }
  }

  private caller(claims: ChatClaims): { space: string; taskId: string | null } | ToolAnswer {
    const caller = this.deps.callerOf(claims)
    if (caller === 'unknown') return { isError: true, text: 'The cockpit does not know this session.' }
    if (caller === 'shared') return { isError: true, text: 'This session works in a shared space, where the cockpit takes no WhatsApp messages.' }
    return caller
  }
}

