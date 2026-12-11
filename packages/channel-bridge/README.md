# @engramprotocol/channel-bridge

The channel bridge watches mail (later chat) accounts, routes each incoming message to the
cockpit job it belongs to, and holds a job's outgoing messages as drafts until a person approves
them, or sends them directly where the job may. It never runs an agent: it tells the cockpit that a
job has news, and the cockpit wakes the job's session.

The cockpit owns the jobs; the bridge owns messages, cursors, wakes and the outbox.

## Layout

Domain-driven, cut as ports and adapters. Dependencies point inward.

```
src/domain/        rules with no imports from outside: routing, send policy, outbox states, wakes
src/ports/         what the use cases need: channel accounts, stores, the job directory, the cockpit, clock, ids
src/application/   use cases, one per file: sync a channel, dispatch wakes, request a send, approve or skip a draft
src/adapters/      sqlite/ (the bridge's database),
                   cockpit-http/ (the cockpit's /v1 job routes and wakes),
                   bridge-http/ (the job tools' side of the bridge API), memory/ (fakes for tests),
                   fake-channel/ (scripted accounts)
src/entrypoints/   main (the bridge process), channel-adapters (the plugins' channel parts by account type),
                   bridge-api (its loopback /v1 API), bridge-loop (sync and wake rounds),
                   mcp-server and job-tools (msg_read, msg_reply and msg_new for a job's session): wiring only
```

The channels themselves live in plugins. A plugin's channel part implements the contract in
`packages/channel-bridge-sdk` (a `ChannelAccount`, and a `ChannelAdapter` that creates one from
an accounts file entry) and is listed in `src/entrypoints/channel-adapters.ts`. Gmail is the
gmail plugin's channel part, `plugins/gmail/channel`.

## Threads

A chat channel that pushes messages (Slack, `plugins/slack/channel`) implements the SDK's `ThreadAccount`. A thread an
agent wrote in for a task is linked to that task by the cockpit, which reads the send tool's answer. A message of a
thread that is not linked is dropped: nothing of it is stored or logged. Of a linked one, a full member's answer wakes
the task (`POST /v1/tasks/<id>/wake` on the cockpit, which needs no job); the account's own messages and bots are kept
as context and wake nobody; a guest's, another company's or an unknown sender's is counted for a person and its text not
kept, and so is any answer after the task closed. When a connection opens, what was written meanwhile is read per thread before pushed messages
are taken; a thread that cannot be read any more ends its link. An answer is stored once and its wake is part of the
same row. A task that cannot take an answer now is asked again for as long as it is open. A link ends when its task
closes, and its messages are deleted 30 days later; one its task has read, and context, after 30 days in any case.
A link
whose sign-in went, or whose space has the plugin off, counts as gone from the next start and is deleted 30 days later
unless it is back by then. A space needs exactly one chat account to link threads.

## Chats

A chat account (WhatsApp, `plugins/whatsapp/channel`) is a `ChatAccount`: each chat is a thread of its own
(`threadTs` is `''`). It differs from a thread channel in four ways:

- A person's message in a chat no open task holds is kept, not dropped: it waits, once per chat, in the Inbox of every
  space where the account is on (`GET /v1/chats/unlinked`), with how many messages there are and the task that held
  the chat before, never the text. A person creates a task from it, adds it to a task (`POST /v1/chats/link` with
  `adopt: 'wake'`, which wakes that task) or ignores it (`POST /v1/chats/ignore`, until the next message). The
  account's own messages there are dropped. An account on in no space keeps nothing.
- The bridge sends for it (`POST /v1/chats/send`), once per idempotency key (kept 24 hours): the key is taken before
  the send, so a second call with it answers `in_progress` (retryable); a send that failed after the text went out
  is `outcome_unknown` (not retryable, kept under the key), one that failed before is `unreachable` and frees the key
  (where the key cannot be freed, that failure is kept and the next try with the key sends); a key taken for another message
  (recipient or text) is refused as `send_id_mismatch`, nothing sent. Sent for a task, the chat
  is linked to that task quietly and the text kept as the task's own message; without a task nothing is linked.
- A session reads a chat with `POST /v1/chats/read`: allowed when the chat is linked in its space, or held by no open
  task where the account is on; the task's own messages among them count as read. `thread_read` leaves chats out.
- When a task closes before its answers woke it, they go back to the Inbox, naming the task.

An image of a chat is kept as a file of its own (`<CHANNEL_BRIDGE_HOME>/media/<accountId>/`, owner-only) and handed
out by id; a file no message holds is removed. What an account kept (its keys in `account_state`, its files) goes
when the account goes.

A slack entry of the accounts file has `userToken` (the bridge itself only reads; the plugin's MCP part sends with the same token) and `appToken` (`connections:write`). Each cockpit
needs a Slack app of its own: of several connections of one app, Slack sends each message to any one.

## Running

The cockpit host starts and supervises the bridge (the bundled `dist/channel-bridge.cjs`) and sets the variables
below; `node dist/entrypoints/main.js` runs it by hand and `node dist/entrypoints/mcp-server.js` serves one task's
tools. Both refuse to start without their
settings; the bridge also needs a non-empty token for at least one space.

| Variable | Used by | Meaning |
| --- | --- | --- |
| `CHANNEL_BRIDGE_HOME` | bridge | folder for `bridge.db`, `tool-token` and `cockpit-token` (owner-only, made on first start) and `url`, the bridge's current address |
| `CHANNEL_BRIDGE_PORT` | bridge | loopback port of the bridge API |
| `COCKPIT_URL` | bridge | the cockpit's address |
| `COCKPIT_JOB_TOKENS_DIR` | bridge | one file per space, named after it, holding that space's job token |
| `CHANNEL_BRIDGE_ACCOUNTS_FILE` | bridge | the mailboxes to watch, a JSON list (below) |
| `CHANNEL_BRIDGE_URL_FILE` | job tools | the bridge's `url` file, read at every call |
| `CHANNEL_BRIDGE_JOB_ID` | job tools | the job the session works for, set by the cockpit |
| `CHANNEL_BRIDGE_TOOL_TOKEN_FILE` | job tools | path of the bridge's `tool-token` |

### Accounts

```json
[
  {
    "type": "gmail",
    "accountId": "home-mail",
    "spaces": ["<a space's id>", "<another space's id>"],
    "address": "me@home.example",
    "credentialsFile": "<path to the OAuth Desktop app client file>",
    "tokenFile": "<path to the token file of an existing sign-in>"
  }
]
```

Every entry has `type`, `accountId` and `spaces`; the adapter its `type` names checks the rest, and
a type no plugin serves refuses the start. The cockpit writes this file from the channel plugins'
switches: one account per connection, listing every space where the plugin is on with it, each a
space the bridge has a token for (a file of before naming one `space` still reads). There is no
home space: an account's messages are routed among the jobs of all its spaces (job ids are unique),
each wake goes to the job's own space, and a message no job takes is stored once and shows in the
inbox of each of them (`GET /v1/inbox?space=`). A Gmail account (`plugins/gmail/channel`) uses an existing
sign-in: the bridge only reads its two files and keeps the access token in memory, so another
program can keep renewing the token file. It needs the Gmail scopes to read, modify and send. On
its first sync it starts from now; when Gmail's history no longer reaches back to the cursor, it
starts again from now and logs a gap. A sign-in Google has withdrawn is logged on every round
until it is renewed.

## The bridge API (/v1, loopback)

| Route | Token | Answer |
| --- | --- | --- |
| `POST /v1/jobs/<jobId>/messages/read` `{ ack }` | tool | the job's messages it has not confirmed; `ack` lists the ids of the last read to confirm them |
| `POST /v1/jobs/<jobId>/messages/<messageId>/reply` `{ text }` | tool | `drafted`, `sent`, `failed` or `refused` |
| `POST /v1/jobs/<jobId>/messages/new` `{ to, subject, text }` | tool | a new mail from the space's mail account to a contact of the job; `drafted`, `sent`, `failed` or `refused` (`no_account`, `several_accounts` too) |
| `POST /v1/threads/link` `{ space, taskId, sessionId, channelId, threadTs, ts, url }` | cockpit | an agent wrote in a thread; `linked` or `refused` (`no_account`, `several_accounts`) |
| `GET /v1/tasks/<taskId>/threads` | cockpit | the task's linked threads, each with how many answers are `waiting` for a person |
| `POST /v1/tasks/<taskId>/threads/unlink` `{ accountId, channelId, threadTs }` | cockpit | takes the thread and its messages off the task |
| `POST /v1/tasks/<taskId>/answers/read` | cockpit | the answers not confirmed yet |
| `POST /v1/tasks/<taskId>/answers/confirm` `{ ids }` | cockpit | the task has read these |
| `GET /v1/chats/unlinked` | cockpit | one entry per chat no task holds: account, chat, number, count, last message, the spaces it shows in, the earlier task |
| `POST /v1/chats/link` `{ space, taskId, sessionId, channel, chat, adopt, accountId? }` | cockpit | links a chat to a task; `linked` or `refused` (`no_account`, `several_accounts`, `invalid_chat`, `unknown_chat` for an account that is not the space's) |
| `POST /v1/chats/ignore` `{ space, accountId, chatId, messageIds }` | cockpit | a person ignored the chat's waiting messages they were shown; `ignored` with how many; one that came after brings the entry back |
| `GET /v1/chats/files/<fileId>` | cockpit | the file's bytes |
| `POST /v1/chats/send` `{ space, taskId, sessionId, channel, to, text, idempotencyKey }` | cockpit | `sent`, `failed` (`not_on_channel`, `invalid_recipient`, `not_connected`, `logged_out`, `unreachable`, `outcome_unknown`, `in_progress`) or `refused` |
| `POST /v1/chats/read` `{ space, taskId, channel, chat, limit, waiting? }` | cockpit | the chat's last messages with their files, or with `waiting` those no task holds that wait for a person, oldest first; `refused` (`not_allowed`, `chat_needed`, `invalid_chat`) |
| `POST /v1/chats/contacts` `{ space, channel, query }` | cockpit | the stored chats whose name or number matches, and for a number whether it is on the channel |
| `GET /v1/accounts` | cockpit | the thread and chat accounts, with a chat account's link state |
| `POST /v1/accounts/<id>/link` `{ method, phoneNumber? }`, `GET /v1/accounts/<id>/link` | cockpit | starts linking a chat account (QR code or pairing code) and tells how far it is |
| `POST /v1/accounts/<id>/unlink` | cockpit | ends the account's link and deletes its keys |
| `GET /health` | none | `{ ok: true }` once the bridge listens |
| `GET /v1/jobs/<jobId>/drafts` | cockpit | the job's drafts waiting for a person, each with the message it answers |
| `GET /v1/inbox?space=<space>` | cockpit | what no job took of the accounts on in that space, newest first: sender, subject, date and why, never the text |
| `POST /v1/outbox/<id>/edit` `{ text }` | cockpit | changes a draft's text; `edited` or `refused` |
| `POST /v1/outbox/<id>/approve` | cockpit | sends a draft; `sent`, `failed` or `refused` |
| `POST /v1/outbox/<id>/skip` | cockpit | drops a draft; `skipped` or `refused` |
| `POST /v1/jobs/<jobId>/rename` `{ to }` | cockpit | the cockpit gave the job a new id: its messages, its open wake and its outbox go to `to` in one transaction. `renamed` with the rows moved per store and `clashes` (a row `to` already held under the same key is kept, the old one stays where it was; of two retry states the one due earlier is kept under `to` and the other is deleted); asking again moves nothing |

A refusal carries `reason` and `retryable`; 4xx means a retry cannot help, 5xx that it may
(`unavailable` when the cockpit cannot answer, `failed` with `retryable` for a channel that may take
it later). Approving or skipping again answers with the outcome and does nothing twice.

## The cockpit routes the bridge calls (contract v1)

The cockpit owns this contract (`cockpit/host/src/domain/job-contract.ts`); both sides test
against the same examples in `tests/fixtures/job-contract.v1.json`. Every request carries
`Authorization: Bearer <token>` with the token of one space, and reaches only that space's jobs.

| Route | Answer |
| --- | --- |
| `GET /v1/jobs?space=<space>&channel=mail` | the space's open jobs with a mail trigger: `[{ jobId, space, matches, reply }]` |
| `POST /v1/jobs/<jobId>/wake` `{ text, idempotencyKey }` | `{ outcome: 'delivered' \| 'retry' \| 'refused' }` |
| `POST /v1/tasks/<taskId>/wake` `{ text, idempotencyKey, sessionId?, channel? }` | `{ outcome: 'delivered' \| 'retry' \| 'closed' \| 'refused' }`; `sessionId` is left out when no session wrote for the task (a person added a chat to it), `channel` is `slack` (the default) or `whatsapp` |
| `POST /v1/tasks/closed` `{ taskIds }` (at most 500) | `{ closed }`: those that are closed or do not exist |

The bridge reads routes tolerantly: a match kind or reply mode it does not know is left out or
counts as draft, a route it cannot read is skipped. A wake's text names counts only. The same
`idempotencyKey` twice is one wake. A 4xx other than 408 and 429 refuses a wake; 408, 429, 5xx, an
unreadable answer or an unreachable cockpit retry it. For a task's wake every status but 200 retries.

## Data kept

The bridge's database holds incoming messages (sender, subject, text), outgoing drafts and sends,
sync cursors and open wakes. Nothing of mail is deleted yet; how long messages and drafts are kept is
still to be decided. Of threads it holds links and answers, deleted as *Threads* says; of someone an
agent may not read, neither text nor name. Of chats the same, and the messages no task holds, deleted 30 days after they
came; the outcomes of sends for 24 hours; a chat account's keys until it is unlinked or gone. `bridge.db` is readable by
its owner only.

## Rules the code holds

- A message is stored once per channel, account and channel message id; a sync moves the cursor
  only after everything is stored.
- Routing: the job that owns the thread, then an exact address, then the sender's domain, and a
  domain only for a verified sender. A tie, no match or an unverified sender goes to the inbox;
  automated mail is ignored.
- A job writes only to its own contacts, even where it may send freely. Its reply setting per
  channel decides between sending and a draft.
- Wakes collect messages for a window after the first; a draft decision wakes at once. A wake the
  cockpit cannot take is retried with a doubling wait, one it refuses is kept as dead.
- Message text comes from outside: a wake names counts only, and the session reads the content
  through its tools as data.
- Logs carry ids, outcomes and sizes, never message content or addresses.

## Tests

`pnpm -F @engramprotocol/channel-bridge test`. Use cases run against the in-memory fakes; each
store port has a contract suite (`tests/contracts/`) that runs against the fake and the SQLite
adapter alike; the channel account contract (`@engramprotocol/channel-bridge-sdk/testing`) runs
against the scripted channel here and against each plugin's channel in its own tests; `tests/scripted-conversation.test.ts` runs a customer job end to end over SQLite.
