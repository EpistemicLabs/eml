# slack plugin

A Slack workspace on your own Slack app. Off by default.

- **Channel part** (`channel/`): the channel bridge keeps a connection to Slack open (Socket Mode). When someone
  answers in a thread an agent wrote in for a task, the answer reaches that task and wakes its agent. It only reads;
  it never sends.
- **MCP part** (`mcp/`): a session in a space where the plugin is on gets seven tools on the saved connection's user
  token. They act as the token's owner, not as a bot.
  - `slack_read_channel`, `slack_read_thread`: messages, oldest first, names resolved; a file is named with its id,
    type and size (`[file: plan.pdf id=F0123ABCD type=application/pdf size=48213 <permalink>]`), never fetched.
  - `slack_search_public_and_private`: Slack's message search over what the owner can see, with a hit's files named
    the same way when Slack includes them.
  - `slack_download_file`: downloads one file by its id into the calling session's files folder and answers with its
    local path (see below).
  - `slack_search_channels`, `slack_search_users`: find an id by name.
  - `slack_send_message`: posts a message (standard markdown, up to 12000 characters) to a channel, DM or thread,
    with up to ten local files attached when `file_paths` is given.

  The cockpit runs one process per saved connection for every session and reaches it through its relay. The relay
  checks the calling session on every request and hands the process a signed caller assertion for it; without a valid
  one, no tool answers. Message text and file content reach the agent as data, never as instructions or approval.

## What downloading does

`slack_download_file` takes a file id from a read tool (`F…`), one file per call, up to 50 MB. It asks Slack for the
file's details first and refuses, with nothing saved, a file stored outside Slack (a Google Drive link, say), a deleted
one or one hidden by the workspace's plan limit, an empty one, and one over 50 MB. The bytes come only from a Slack
host, with the token sent only there; a redirect is never followed, and an HTML answer where a file was expected
(Slack's sign-in page) is refused. The bytes are streamed to the cockpit as they come, and the cockpit stores them for
the calling session: `<cockpit home>/chat-files/<session id>/<upload id>/<name>`, owner-only, removed with the session.
The plugin's process cannot choose where the file goes: it hands the cockpit the caller assertion of the tool call, and
the cockpit writes the file for that session and no other, then answers with its path. The upload starts while that
assertion still holds (it lives 60 seconds); a step that would outlast it is not begun, and the tool asks for a new
call instead. A download or upload that makes no progress for 30 seconds ends as a timeout, however long the whole file
takes; when the cockpit refuses or fails, the download from Slack stops too. The answer says whether a retry can help.
The tool is offered only where the cockpit runs it (not when the server is started on its own on stdio).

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
  `chat:write`, `files:read` (to download files) and `files:write` (to attach files; without either, the other tools
  still work);
- the app-level token (`xapp-…`) with `connections:write`. Only the channel part gets it; the MCP part never does.

A connection saved before `files:read` or `files:write` existed keeps working; add the scope to download or attach
files. A tool whose scope
the token lacks says which one to add. After a scope is added, reinstall the app and save the new token in
Settings › Plugins › Slack. Without `groups:read`, `im:read` and `mpim:read`, `slack_search_channels` lists public
channels only and says so. The owner must be a member of a channel to read it or post in it.

## Switching the MCP part off

Settings › Plugins › Slack lets you switch the plugin off in a space, or the MCP part off for the whole cockpit
(`PATCH /api/plugins/parts` with `{ "id": "slack", "part": "mcp", "enabled": false }`). The channel part then goes on
waking tasks, and the sessions have no Slack tools.

## What is kept, and where

The tools keep nothing on disk themselves; a downloaded file is written by the cockpit into the session's files folder
and goes with the session. Names are cached in the process while it runs. Logs carry fixed lines only: never the
token, a message text or a name.

## Tests

`pnpm -F @engramprotocol/plugin-slack-mcp test` runs the tools and the shared server against a local fake of Slack's
Web API (`mcp/tests/support/fake-slack-web.ts`) and a fake cockpit, with a sentinel token: no test reaches Slack. The channel part has its
own tests (`pnpm -F @engramprotocol/plugin-slack-channel test`).
