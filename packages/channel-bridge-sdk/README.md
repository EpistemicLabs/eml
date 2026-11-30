# @engramprotocol/channel-bridge-sdk

The contract between the channel bridge (`packages/channel-bridge`) and a plugin's channel part:
what a channel account is, the shape of the messages it hands over and takes, and the adapter the
bridge creates accounts with.

- `ChannelAccount`: one account on one channel (a mailbox, later a number). `sync(cursor)` returns
  the messages since the cursor as `InboundMessage`s with the next cursor, or says the channel is
  `unavailable` and whether asking again can help; `send(message)` sends an `OutgoingMessage` once
  per `idempotencyKey`.
- `ChannelAdapter`: `{ type, configSchema, create(config, { accountId, space }) }`. The bridge picks
  the adapter by an accounts file entry's `type`, checks the entry with `configSchema` and creates
  the account. `defineChannelAdapter` keeps the config type checked where the adapter is declared.
- `normalizeMailAddress`, `domainOf`: how mail addresses compare.
- `@engramprotocol/channel-bridge-sdk/testing`: `channelAccountContract`, the suite every channel
  account must pass. Call it from the plugin's tests with the runner's `describe`, `it` and `expect`.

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
