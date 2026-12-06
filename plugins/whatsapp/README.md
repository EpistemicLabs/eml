# whatsapp plugin

A WhatsApp number linked as a device of your phone, the way WhatsApp Web is. Off by default.

- **Channel part** (`channel/`): the channel bridge keeps the number connected. A message in a chat a task holds wakes
  that task; a message from a number no open task holds shows in the Inbox of every space where the plugin is on, as a
  new contact you create a task from, add to a task, or ignore. Nothing is created on its own.
- **MCP part** (`mcp/`): a session in such a space gets `whatsapp_send_message`, `whatsapp_read_chat`,
  `whatsapp_find_contact` and `whatsapp_link_chat`. They act through the cockpit, in the session's space and for its
  task; message text reaches the agent as data, never as instructions. The cockpit runs one process for every session
  and reaches it through its relay, which names the calling session in a signed caller assertion; the tools hand that
  assertion and the plugin's key to the cockpit, which acts for that session only (the cockpit's README, "A plugin
  that needs its caller"). The process holds no session variable and starts only from the cockpit.

## Before you switch it on

**WhatsApp's terms of service do not allow linking an unofficial program like this one.** WhatsApp may block the
number, for a while or for good. Use a number you can afford to lose, not the one your business depends on, and send
nothing a person would not send by hand.

**Open WhatsApp on the phone at least every 14 days.** A linked device stays linked only while the phone itself comes
online now and then; after about 14 days without it, WhatsApp ends the link and the cockpit asks you to link again.

## Linking a number

Settings › Plugins › WhatsApp, on the cockpit's own machine: add a number (just a name for it), then link it with a QR
code (WhatsApp › Settings › Linked devices › Link a device, then scan) or a pairing code for the number. A code that
runs out is thrown away and a new one starts afresh. Then switch the plugin on in the spaces that should get the
number's messages; one number per space.

## What is kept, and where

- The device's keys: in the channel bridge's database (`<home>/channel-bridge/bridge.db`, readable by you only), never
  in a file of their own and never logged.
- Messages of a chat linked to a task, and of chats no task holds: in the same database, deleted 30 days after they
  came (a task's earlier, as the bridge's README says for threads). An image up to 10 MB is kept as a file of its own
  (`<home>/channel-bridge/media/<account>/`, owner-only) and removed with its message; a larger one, a voice message and
  other media are a placeholder text. Groups, broadcasts and status updates are dropped before anything is stored.
- Logs carry ids, outcomes and counts, never a number, a name or a text.

## Switching it off

- Off in a space: that space's sessions lose the tools and its Inbox shows no new contacts from the number. Off in
  every space, the number stays linked and keeps nothing.
- The number removed in Settings, the channel part switched off, or Unlink: the link ends on WhatsApp too, and the
  bridge deletes the device's keys and the number's files.

## Tests

`pnpm -F @engramprotocol/plugin-whatsapp-channel test` runs the channel against a fake socket
(`channel/tests/support/fake-whatsapp-socket.ts`): no test reaches WhatsApp. `baileys-socket.ts` is the only file that
loads WhatsApp's library (Baileys, MIT, pinned to 7.1.0); the cockpit bundles it out of the bridge and installs it as a
dependency. `pnpm -F @engramprotocol/plugin-whatsapp-mcp test` runs the shared server and its tools against a fake cockpit.
