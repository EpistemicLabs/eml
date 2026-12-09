# slack plugin

A Slack workspace on your own Slack app. Off by default.

- **Channel part** (`channel/`): the channel bridge keeps a connection to Slack open (Socket Mode). When someone
  answers in a thread an agent wrote in for a task, the answer reaches that task and wakes its agent. It only reads;
  it never sends.
- **MCP part** (`mcp/`): a session in a space where the plugin is on gets six tools on the saved connection's user
  token. They act as the token's owner, not as a bot.
  - `slack_read_channel`, `slack_read_thread`: messages, oldest first, names resolved, files named but never fetched.
  - `slack_search_public_and_private`: Slack's message search over what the owner can see.
  - `slack_search_channels`, `slack_search_users`: find an id by name.
  - `slack_send_message`: posts a message (standard markdown, up to 12000 characters) to a channel, DM or thread,
    with up to ten local files attached when `file_paths` is given.

  The cockpit runs one process for every session and reaches it through its relay. Message text reaches the agent as
  data, never as instructions or approval.

## What sending does

`slack_send_message` posts at once, **under the token owner's own name, as if they typed it**. It cannot be taken
back with this tool, and there is no draft step: the tool's description tells the agent to send only when its user
asked it to, with words the user agreed to. A message sent from a task starts a thread the bridge follows: answers
in it wake the task. If Slack gives no clear answer to a send, the tool says the message may have been posted and
never sends it again by itself.

With `file_paths` (up to 10 absolute paths, 1 byte to 100 MB each) the files are attached to that one message. They
**leave the machine**: they are uploaded to Slack as the token owner. Every path is checked first, and one refused
path refuses all, with nothing sent. Files that look like keys or credentials (`.env`, SSH and cloud credential
folders, `*.pem`, `*.key`, the cockpit's own data, backups and logins) are refused; this is a best-effort list, not a
guarantee. A failure before the message is made leaves nothing in Slack and is safe to repeat; once the message was
made it is never repeated. The message text goes as a markdown block of that message. Slack does not name the posted
message, so the tool finds it by reading the channel or thread; without the history scope for it, the tool says the
files were posted and that their link is not known.

## The Slack app

Create a Slack app in your workspace, with Socket Mode on, and install it. The saved connection holds two tokens:

- the user token (`xoxp-…`) with the User Token Scopes `channels:history`, `groups:history`, `im:history`,
  `mpim:history`, `channels:read`, `groups:read`, `im:read`, `mpim:read`, `users:read`, `search:read`,
  `chat:write` and `files:write` (to attach files; without it, sending text still works);
- the app-level token (`xapp-…`) with `connections:write`. Only the channel part gets it; the MCP part never does.

A connection saved before `files:write` existed keeps working; add the scope to attach files. A tool whose scope
the token lacks says which one to add. After a scope is added, reinstall the app and save the new token in
Settings › Plugins › Slack. Without `groups:read`, `im:read` and `mpim:read`, `slack_search_channels` lists public
channels only and says so. The owner must be a member of a channel to read it or post in it.

## Switching the MCP part off

Settings › Plugins › Slack lets you switch the plugin off in a space, or the MCP part off for the whole cockpit
(`PATCH /api/plugins/parts` with `{ "id": "slack", "part": "mcp", "enabled": false }`). The channel part then goes on
waking tasks, and the sessions have no Slack tools.

## What is kept, and where

The tools keep nothing on disk. Names are cached in the process while it runs. Logs carry fixed lines only: never the
token, a message text or a name.

## Tests

`pnpm -F @engramprotocol/plugin-slack-mcp test` runs the tools and the shared server against a local fake of Slack's
Web API (`mcp/tests/support/fake-slack-web.ts`) with a sentinel token: no test reaches Slack. The channel part has its
own tests (`pnpm -F @engramprotocol/plugin-slack-channel test`).
