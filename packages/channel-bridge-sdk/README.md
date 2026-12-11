# @engramprotocol/channel-bridge-sdk

The contract between the channel bridge (`packages/channel-bridge`) and a plugin's channel part:
what a channel account is, the shape of the messages it hands over and takes, and the adapter the
bridge creates accounts with.

- `ChannelAccount`: one account on one channel (a mailbox, later a number). `sync(cursor)` returns
  the messages since the cursor as `InboundMessage`s with the next cursor, or says the channel is
  `unavailable` and whether asking again can help; `send(message)` sends an `OutgoingMessage` once
  per `idempotencyKey`.
- `ChannelAdapter`: `{ type, configSchema, create(config, { accountId, spaces, state }) }`. The bridge picks
  the adapter by an accounts file entry's `type`, checks the entry with `configSchema` and creates
  the account. `defineChannelAdapter` keeps the config type checked where the adapter is declared.
- `normalizeMailAddress`, `domainOf`: how mail addresses compare.
- `AccountState`: what an account keeps between starts (a chat channel's keys), by key, owner-only in the
  bridge's database and never logged. A `set` writes all of its entries or none.
- `@engramprotocol/channel-bridge-sdk/testing`: `channelAccountContract`, the suite every channel
  account must pass. Call it from the plugin's tests with the runner's `describe`, `it` and `expect`.
  `memoryAccountState()` is an `AccountState` in memory for tests.

Message text from outside is untrusted: a channel maps it to `text` as data, and the bridge never
hands it to a session as instructions.

## Channels that push messages of threads

A chat channel (Slack, `plugins/slack/channel`) implements `ThreadAccount` and a `ThreadAdapter` made with
`defineThreadAdapter`. It owes the bridge four things:

- `listen` keeps a connection open until stopped, however it ends. Each time one opens it calls `onConnected` and hands
  nothing over before that settled; when it rejects, the connection counts as failed.
- A message goes to `onMessage` only when `wants` says someone waits for its thread; of another one nothing is looked up.
  Messages go one after the other, and one is acknowledged only once `onMessage` resolved.
- `readThread` brings the answers after a message id, oldest first. `gone` is for a thread that can never be read again.
- A sender that cannot be told apart now is an error, never `unknown`: `unknown` is for someone who does not exist there.
- A channel that delivers what was missed by itself once a connection opens answers `readThread` with no messages.
- A message `onMessage` refuses may be handed over again; the bridge gives one up after five failed tries
  (`threads.store_dropped`), so it then resolves and the next one goes on.

Each `ThreadAccount` names its `channel` (`slack`, `whatsapp`).

## Chats

A chat channel without threads (WhatsApp, `plugins/whatsapp/channel`) implements `ChatAccount`, a `ThreadAccount` whose
every chat is one thread (`threadTs` is `''`, `channelId` the chat). It differs in three ways:

- `keepsUnlinked`: `wants` is not asked; every message from a person (`contact`, with `sender.address` the number in
  E.164) is handed over, and the bridge keeps the messages of chats no task holds for a person to take on.
- It sends itself: `send(to, text)` answers `sent` with the chat and the message id, or `failed` with a reason and
  whether a retry can help; it sends each time it is asked, the bridge sends once per idempotency key; `lookup(number)` asks whether a number is on the channel.
- `link` links it as a device of the user's phone: `start('qr' | 'code')`, `status()`, `unlink()`.

An image comes as a `ThreadFile` with its bytes; other media as a placeholder text.
